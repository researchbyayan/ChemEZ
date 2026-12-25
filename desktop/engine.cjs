'use strict';
// The chemistry engine (Python and RDKit) is either bundled in resources/backend, or fetched on first launch when
// that folder holds an engine.json instead. This file knows nothing about Electron.
// whisper.cjs uses the same steps for the optional dictation files, in <userData>/dictation.
//   <userData>/engine/<sha256>/        : an installed engine; .chemez-engine.json inside marks it complete
//   <userData>/engine/<sha256>.part    : a download that can be resumed
//   <userData>/engine/.unpack-<8 hex>/ : being unpacked; renamed into place when complete
const fs=require('node:fs/promises');
const {readFileSync,statSync,existsSync,createReadStream}=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createHash,randomBytes}=require('node:crypto');
const MARKER='.chemez-engine.json';
const TARGETS=['mac-arm64','mac-x64','windows-x64','linux-x64'];
const SHA=/^[0-9a-f]{64}$/,PART=/^[0-9a-f]{64}\.part$/,UNPACK=/^\.unpack-[0-9a-f]{8}$/;
const MARGIN=64*1024*1024;
const mb=bytes=>Math.max(1,Math.ceil(bytes/1e6));
const MESSAGES={
  offline:'ChemEZ could not download its chemistry engine. Check your internet connection and try again.',
  interrupted:'The download stopped before it finished. Check your internet connection and try again; it continues from where it stopped.',
  server:'The download service is busy or not responding. Wait a few minutes, then try again.',
  notfound:'The chemistry engine for this version of ChemEZ could not be found. Try again later, or install the latest version of ChemEZ.',
  damaged:'The downloaded chemistry engine was damaged, so it was not installed. Try again to download a new copy.',
  insecure:'The download was stopped because the connection was not secure. Try again on a different network.',
  disk:'There is not enough free space on this computer to install the chemistry engine. Free some space, then try again.',
  permission:'ChemEZ could not save the chemistry engine on this computer. Check that your user folder can be written to and that no security program is blocking ChemEZ, then try again.',
  unpack:'The chemistry engine could not be unpacked. Restart your computer and try again. If this continues, reinstall ChemEZ.',
  start:'The chemistry engine could not start. Try again. If this continues, restart your computer.',
  manifest:'This copy of ChemEZ is incomplete. Install ChemEZ again to fix it.',
  unknown:'The chemistry engine could not be set up. Try again.',
};
class EngineError extends Error{
  constructor(code,message=MESSAGES[code]){super(message);this.name='EngineError';this.code=code;}
}
function plain(error){
  if(error instanceof EngineError)return error;
  if(['ENOSPC','EDQUOT'].includes(error?.code))return new EngineError('disk');
  if(['EACCES','EPERM','EROFS','EBUSY'].includes(error?.code))return new EngineError('permission');
  return new EngineError('unknown');
}
function parseManifest(text){
  let value;try{value=JSON.parse(text);}catch{return null;}
  const count=n=>Number.isSafeInteger(n)&&n>0;
  if(value?.version!==1||!TARGETS.includes(value.target)||typeof value.sha256!=='string'||!SHA.test(value.sha256)||!count(value.size)||!count(value.unpacked)||typeof value.url!=='string'||!URL.canParse(value.url))return null;
  return value;
}
function systemTar(platform,env=process.env){
  if(platform==='win32')return path.win32.join(env.SystemRoot||env.SYSTEMROOT||'C:\\Windows','System32','tar.exe');
  return existsSync('/usr/bin/tar')?'/usr/bin/tar':'/bin/tar';
}
/**
 * @param resources folder holding the bundled engine or engine.json
 * @param userData  the app's data folder
 * @param packaged  false in development, where nothing is ever downloaded
 * @param send      receives each state change
 * @param pack      another download with the same steps: {manifest, folder, exe, name}. Its ensure() rejects on a
 *                  problem instead of waiting for retry().
 * @param options   test hooks: allowHttp, stallMs, throttleMs, retryDelays, freeSpace, tar
 */
function createEngine({resources,userData,packaged=true,platform=process.platform,archive,fetchImpl=(...args)=>fetch(...args),send=()=>{},pack,options={}}){
  const {allowHttp=false,stallMs=30000,throttleMs=200,retryDelays=[2000,5000],tar=systemTar(platform),
    freeSpace=async folder=>{const s=await fs.statfs(folder);return s.bavail*s.bsize;}}=options;
  const exeName=(pack?.exe??'chemez-backend')+(platform==='win32'?'.exe':'');
  const say=error=>{const {message}=plain(error);return pack?message.replaceAll('chemistry engine',pack.name):message;};
  let raw=pack?JSON.stringify(pack.manifest):null;
  if(packaged&&!pack)try{raw=readFileSync(path.join(resources,'engine.json'),'utf8');}catch(error){if(error.code!=='ENOENT')raw='';}
  const managed=raw!==null;
  const manifest=managed?parseManifest(raw):null;
  const base=path.join(userData,pack?.folder??'engine');
  const home=manifest&&path.join(base,manifest.sha256);
  const part=manifest&&home+'.part';
  const quit=new AbortController();
  let current,lastSent=0,running=null,wake=null,startFailures=0;

  const executable=()=>path.join(managed?home:resources,exeName);
  function installed(){
    if(!manifest)return false;
    try{return JSON.parse(readFileSync(path.join(home,MARKER),'utf8')).sha256===manifest.sha256&&statSync(executable()).isFile();}catch{return false;}
  }
  current={state:!managed||installed()?'ready':'checking'};

  function set(next){
    if(quit.signal.aborted)return;
    const changed=next.state!==current.state||next.message!==current.message;
    if(!changed&&next.percent===current.percent&&next.received===current.received)return;
    current=next;
    if(changed||next.percent===100||Date.now()-lastSent>=throttleMs){lastSent=Date.now();send({...next});}
  }
  const progress=(state,received)=>set({state,percent:Math.min(100,Math.floor(received*100/manifest.size)),received,total:manifest.size});
  const pause=ms=>new Promise((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);reject(quit.signal.reason);};
    const timer=setTimeout(()=>{quit.signal.removeEventListener('abort',stop);resolve();},ms);
    quit.signal.addEventListener('abort',stop,{once:true});
  });
  const sizeOf=async file=>{try{return (await fs.stat(file)).size;}catch(error){if(error.code==='ENOENT')return 0;throw error;}};

  // Redirects are followed here so every address is checked, not only the first.
  async function request(from,signal){
    let url=new URL(manifest.url);
    for(let hop=0;hop<6;hop++){
      if(url.protocol!=='https:'&&!(allowHttp&&url.protocol==='http:'))throw new EngineError('insecure');
      const response=await fetchImpl(url.href,{redirect:'manual',signal,headers:{'Accept-Encoding':'identity',...(from?{Range:`bytes=${from}-`}:{})}});
      if(![301,302,303,307,308].includes(response.status))return response;
      await response.body?.cancel().catch(()=>{});
      const location=response.headers.get('location');
      if(!location||!URL.canParse(location,url.href))throw new EngineError('server');
      url=new URL(location,url);
    }
    throw new EngineError('server');
  }
  // One request. Whatever arrives stays in the .part file, so the next request can continue it.
  async function fetchOnce(){
    let from=await sizeOf(part);
    if(from>manifest.size){await fs.rm(part,{force:true});from=0;}
    if(from===manifest.size)return;
    const attempt=new AbortController(),signal=AbortSignal.any([quit.signal,attempt.signal]);
    let stall;
    const alive=()=>{clearTimeout(stall);stall=setTimeout(()=>attempt.abort(),stallMs);};
    let file,started=false;
    try{
      progress('downloading',from);
      alive();
      let response=await request(from,signal);
      const resumes=()=>{
        const range=/^bytes (\d+)-\d+\/(\d+|\*)$/.exec(response.headers.get('content-range')||'');
        return !!range&&Number(range[1])===from&&(range[2]==='*'||Number(range[2])===manifest.size);
      };
      if(from&&(response.status===416||(response.status===206&&!resumes()))){
        // The saved piece does not fit what the server has: start over.
        await response.body?.cancel().catch(()=>{});
        await fs.rm(part,{force:true});
        from=0;alive();response=await request(0,signal);
      }
      if([401,403,404,410].includes(response.status))throw new EngineError('notfound');
      if(response.status!==200&&!(from&&response.status===206))throw new EngineError('server');
      if(response.status===200){
        from=0; // also when the server ignored Range
        const length=response.headers.get('content-length');
        if(length!==null&&!response.headers.get('content-encoding')&&Number(length)!==manifest.size)throw new EngineError('damaged');
      }
      if(!response.body)throw new EngineError('server');
      started=true;
      file=await fs.open(part,from?'r+':'w');
      let received=from;
      progress('downloading',received);
      for await(const chunk of response.body){
        clearTimeout(stall); // slow disks are not a stalled connection
        if(received+chunk.length>manifest.size)throw new EngineError('damaged');
        for(let done=0;done<chunk.length;){
          const {bytesWritten}=await file.write(chunk,done,chunk.length-done,received+done);
          done+=bytesWritten;
        }
        received+=chunk.length;
        progress('downloading',received);
        alive();
      }
      quit.signal.throwIfAborted();
      if(received<manifest.size)throw new EngineError('interrupted');
    }catch(error){
      quit.signal.throwIfAborted();
      if(error instanceof EngineError)throw error;
      if(['ENOSPC','EDQUOT','EACCES','EPERM','EROFS','EBUSY'].includes(error?.code))throw plain(error);
      throw new EngineError(started?'interrupted':'offline');
    }finally{
      clearTimeout(stall);
      attempt.abort(); // closes the connection if anything is still arriving
      await file?.close().catch(()=>{});
    }
  }
  async function download(){
    let best=await sizeOf(part);
    for(let failures=0;;){
      try{return await fetchOnce();}
      catch(error){
        quit.signal.throwIfAborted();
        if(error.code==='damaged')await fs.rm(part,{force:true});
        if(!['offline','interrupted','server'].includes(error.code))throw error;
        const now=await sizeOf(part);
        if(now>best){best=now;failures=0;} // it is getting further, so keep going
        if(failures>=retryDelays.length)throw error;
        await pause(retryDelays[failures++]);
      }
    }
  }
  async function verify(file){
    if(await sizeOf(file)!==manifest.size)return false;
    const hash=createHash('sha256');let done=0;
    progress('checking',0);
    for await(const chunk of createReadStream(file,{highWaterMark:1<<20,signal:quit.signal})){hash.update(chunk);done+=chunk.length;progress('checking',done);}
    return hash.digest('hex')===manifest.sha256;
  }
  function untar(file,folder){
    return new Promise((resolve,reject)=>{
      // Running inside the target folder keeps user names with special characters out of tar's arguments.
      const source=path.dirname(file)===path.dirname(folder)?'../'+path.basename(file):file;
      const env={...process.env};delete env.TAR_OPTIONS;
      const child=spawn(tar,['-xzf',source],{cwd:folder,env,stdio:['ignore','ignore','pipe'],windowsHide:true});
      let errors='';
      const stop=()=>child.kill();
      quit.signal.addEventListener('abort',stop,{once:true});
      child.stderr.on('data',chunk=>{if(errors.length<20000)errors+=chunk;});
      child.on('error',()=>{quit.signal.removeEventListener('abort',stop);reject(new EngineError('unpack'));});
      child.on('close',code=>{
        quit.signal.removeEventListener('abort',stop);
        if(quit.signal.aborted)reject(quit.signal.reason);
        else if(code===0)resolve();
        else reject(new EngineError(/no space left|not enough space|disk quota/i.test(errors)?'disk':'unpack'));
      });
    });
  }
  async function unpack(file){
    set({state:'unpacking'});
    const folder=path.join(base,'.unpack-'+randomBytes(4).toString('hex'));
    await fs.mkdir(folder);
    try{
      await untar(file,folder);
      const exe=await fs.stat(path.join(folder,exeName)).catch(()=>null);
      if(!exe?.isFile())throw new EngineError('unpack');
      const marker=await fs.open(path.join(folder,MARKER),'w');
      try{await marker.writeFile(JSON.stringify({version:1,sha256:manifest.sha256}));await marker.sync();}finally{await marker.close();}
      quit.signal.throwIfAborted();
      await uninstall();
      // Virus scanners on Windows can hold new files open for a moment.
      for(let attempt=0;;attempt++){
        try{await fs.rename(folder,home);break;}
        catch(error){if(attempt>=20||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;await pause(250);}
      }
    }catch(error){
      await fs.rm(folder,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
      throw error;
    }
  }
  // The marker goes first: a half-removed engine must never look complete.
  async function uninstall(){
    await fs.rm(path.join(home,MARKER),{force:true});
    await fs.rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
  async function clean(matches){
    for(const entry of await fs.readdir(base,{withFileTypes:true}).catch(()=>[])){
      if(quit.signal.aborted)return;
      if(matches(entry))await fs.rm(path.join(base,entry.name),{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    }
  }
  async function install(){
    if(!manifest)throw new EngineError('manifest');
    if(installed())return;
    set({state:'checking'});
    await fs.mkdir(base,{recursive:true});
    await clean(entry=>entry.isDirectory()&&UNPACK.test(entry.name)); // left by an interrupted run
    const saved=archive?manifest.size:Math.min(await sizeOf(part),manifest.size);
    const needed=manifest.size-saved+manifest.unpacked+MARGIN;
    const free=await freeSpace(base).catch(()=>Infinity);
    if(free<needed)throw new EngineError('disk',`ChemEZ needs about ${mb(needed)} MB of free space to install its chemistry engine, and this computer has ${free<1e6?'almost none':mb(free)+' MB'}. Free some space, then try again.`);
    if(archive){
      if(!await sizeOf(archive))throw new EngineError('notfound');
      if(!await verify(archive))throw new EngineError('damaged');
      return unpack(archive);
    }
    for(let resumed=await sizeOf(part)>0;;resumed=false){
      await download();
      if(await verify(part))break;
      await fs.rm(part,{force:true});
      // A piece kept from an earlier run may be what was wrong: get the whole file once more.
      if(!resumed)throw new EngineError('damaged');
    }
    await unpack(part);
    await fs.rm(part,{force:true}).catch(()=>{});
  }
  // Shows the error, then waits until the person asks to try again.
  function failed(error){
    return new Promise((resolve,reject)=>{
      const stop=()=>reject(quit.signal.reason);
      if(quit.signal.aborted)return stop();
      quit.signal.addEventListener('abort',stop,{once:true});
      wake=()=>{wake=null;quit.signal.removeEventListener('abort',stop);set({state:'checking'});resolve();};
      set({state:'error',message:say(error)});
    });
  }
  async function run(){
    for(;;){
      quit.signal.throwIfAborted();
      try{await install();quit.signal.throwIfAborted();set({state:'ready'});return executable();}
      catch(error){
        quit.signal.throwIfAborted();
        if(pack){const message=say(error);set({state:'error',message});throw new EngineError(plain(error).code,message);}
        await failed(error);
      }
    }
  }
  return {
    managed,
    state:()=>({...current}),
    /** Path of an engine that is ready to run. Download problems wait for retry(); only dispose() rejects this. */
    ensure(){
      if(!managed)return Promise.resolve(executable());
      return running??=run().finally(()=>{running=null;});
    },
    retry(){wake?.();return {...current};},
    /** An installed engine did not start. Resolves on retry; after a second failure in a row it is downloaded again. */
    async startFailed(){
      if(++startFailures>=2){startFailures=0;await uninstall().catch(()=>{});}
      await failed(new EngineError('start'));
    },
    /** The engine runs: remove earlier versions and leftovers, only in our own folder and only by exact name. */
    async healthy(){
      startFailures=0;
      if(!manifest)return;
      await clean(entry=>entry.isDirectory()?UNPACK.test(entry.name)||(SHA.test(entry.name)&&entry.name!==manifest.sha256):entry.isFile()&&PART.test(entry.name));
    },
    dispose(){quit.abort();},
  };
}
module.exports={createEngine,parseManifest,systemTar,MESSAGES,MARKER};
