// The packaged resources/backend folder holds either the whole chemistry engine ("bundled") or only
// engine.json, which tells the app what to download on first launch ("download").
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import path from 'node:path';

export const engineBinary=process.platform==='win32'?'chemez-backend.exe':'chemez-backend';
const TARGETS={'darwin-arm64':'mac-arm64','darwin-x64':'mac-x64','win32-x64':'windows-x64'};
export function engineTarget(){
  const target=TARGETS[`${process.platform}-${process.arch}`];
  if(!target)throw new Error(`There is no engine download target for ${process.platform}-${process.arch}.`);
  return target;
}

// Hugging Face "owner/name": letters, digits, single separators, no leading or trailing separator.
export function checkRepo(repo){
  const part='[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?';
  if(!new RegExp(`^${part}/${part}$`).test(repo)||/--|\.\./.test(repo)||/\.git$/i.test(repo)||repo.split('/').some(name=>name.length>96))
    throw new Error('CHEMEZ_ENGINE_REPO must be a Hugging Face model repo written as owner/name.');
  return repo;
}
export const engineURL=(repo,target,sha256)=>`https://huggingface.co/${repo}/resolve/main/engine/${target}/${sha256}.tar.gz`;

export function checkDescriptor(engine,target=engineTarget()){
  const fail=reason=>{throw new Error('Invalid engine.json: '+reason);};
  if(engine?.version!==1)fail('version must be 1.');
  if(engine.target!==target)fail(`target is ${engine.target}, expected ${target}.`);
  if(typeof engine.sha256!=='string'||!/^[a-f0-9]{64}$/.test(engine.sha256))fail('sha256 must be 64 lowercase hex digits.');
  for(const key of ['size','unpacked'])if(!Number.isSafeInteger(engine[key])||engine[key]<=0)fail(key+' must be a positive byte count.');
  const repo=/^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/main\//.exec(engine.url)?.[1];
  if(!repo||engine.url!==engineURL(checkRepo(repo),target,engine.sha256))fail('url does not match the target and sha256.');
  return engine;
}

// Reads a backend folder (build/engine or resources/backend). Anything but exactly one mode is an error.
export function readEngine(folder){
  const bundled=existsSync(path.join(folder,engineBinary)),file=path.join(folder,'engine.json');
  if(!existsSync(file)){
    if(!bundled)throw new Error('No chemistry engine or engine.json in '+folder);
    return {mode:'bundled'};
  }
  if(readdirSync(folder).length!==1)throw new Error('engine.json must be the only file in '+folder);
  return {mode:'download',descriptor:checkDescriptor(JSON.parse(readFileSync(file,'utf8')))};
}

// True when this packaged app downloads its engine on first launch. No executable means development mode.
export function downloadsEngine(executable){
  if(!executable)return false;
  const folder=path.dirname(executable);
  const resources=process.platform==='darwin'?path.join(folder,'..','Resources'):path.join(folder,'resources');
  return readEngine(path.join(resources,'backend')).mode==='download';
}
export const FIRST_LAUNCH_TIMEOUT=600000;
export const launchTimeout=executable=>downloadsEngine(executable)?180000:60000;

// Smokes use a fresh profile, so a download-mode app fetches its engine before it can answer anything.
export async function waitForEngine(page,executable){
  if(!downloadsEngine(executable))return;
  const started=Date.now();let last='no reply yet';
  while(Date.now()-started<FIRST_LAUNCH_TIMEOUT){
    let timer;
    const limit=new Promise(resolve=>{timer=setTimeout(()=>resolve('no reply yet'),Math.max(0,started+FIRST_LAUNCH_TIMEOUT-Date.now()));});
    // The page can reload while waiting, which ends the evaluation early; just ask again.
    const ask=page.evaluate(async()=>{
      const engine=await window.chemez.engine?.();
      if(engine&&engine.state!=='ready')return engine;
      await window.chemez.request('getConfig');return true;
    }).catch(error=>error.message);
    const reply=await Promise.race([ask,limit]);clearTimeout(timer);
    if(reply===true){console.log(`First-launch engine setup finished in ${Math.round((Date.now()-started)/1000)} s.`);return;}
    // The app has already retried by itself when it shows an error.
    if(reply?.state==='error')throw new Error('First-launch engine setup failed: '+reply.message);
    last=reply?.state||reply;await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw new Error('The engine was not ready after the first launch: '+last);
}

// Removing a test profile that an app downloaded its engine into. Closing the window does not
// mean the engine process it spawned has exited yet, and Windows refuses to unlink a running
// executable: the packaged smoke passed its checks and then died tidying up after itself. Node
// retries exactly these errors (EBUSY, EPERM and friends) with a linear backoff when asked to.
export const removeProfile=directory=>rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:300});
