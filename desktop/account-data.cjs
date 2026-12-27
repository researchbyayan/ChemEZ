'use strict';
// Per-account files on this computer, so one person's profile and AI keys never reach the next person who signs in.
//   accounts/<subject>/profile.json : About you
//   accounts/<subject>/keys.json    : that account's AI keys while someone else is signed in (owner-only, like credentials.json)
//   accounts/key-owner.json         : whose keys the backend's credentials.json holds now
const fs=require('node:fs/promises');
const {readFileSync}=require('node:fs');
const path=require('node:path');
// Neon Auth user ids and hashed Publik ids only: the subject becomes a folder name.
const SUBJECT=/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|publik-[a-f0-9]{32})$/;
const readJson=file=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}};
const isPublik=endpoint=>{try{const host=new URL(endpoint).hostname;return host==='publikhq.com'||host.endsWith('.publikhq.com');}catch{return false;}};
const HOSTED={gemini:'gemini:',openai:'openai:',anthropic:'anthropic:',nvidia:'compatible:https://integrate.api.nvidia.com/v1',openrouter:'compatible:https://openrouter.ai/api/v1',github:'compatible:https://models.github.ai/inference'};
// The backend names a key "provider:endpoint", with "vision:" in front for the image reader.
function parseName(name){
  const vision=name.startsWith('vision:'),rest=vision?name.slice(7):name,colon=rest.indexOf(':');
  return {vision,provider:rest.slice(0,colon),endpoint:rest.slice(colon+1)};
}
function createAccountData({userData,callBackend}){
  const accounts=path.join(userData,'accounts');
  const credentials=path.join(userData,'credentials.json');
  const ownerFile=path.join(accounts,'key-owner.json');
  const folder=subject=>{if(typeof subject!=='string'||!SUBJECT.test(subject))throw new Error('Invalid account.');return path.join(accounts,subject);};
  async function write(file,value){
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,JSON.stringify(value),{mode:0o600});
    await fs.chmod(file,0o600);
  }
  const profileFile=subject=>path.join(folder(subject),'profile.json');
  const stashFile=subject=>path.join(folder(subject),'keys.json');
  function readProfile(subject){
    if(!SUBJECT.test(subject||''))return null;
    const value=readJson(profileFile(subject));
    return value&&typeof value.name==='string'&&Number.isInteger(value.birth_year)&&value.consent_version?value:null;
  }
  const state=async()=>(await callBackend('GET','/config')).json();
  const accountName=config=>config.provider+':'+(config.endpoint||'');
  function savedNames(current){
    const names=new Set(Object.keys(readJson(credentials)||{}));
    const add=(saved,config,prefix)=>{
      for(const [service,present] of Object.entries(saved||{}))if(present&&HOSTED[service])names.add(prefix+HOSTED[service]);
      if(config)names.add(prefix+accountName(config));
    };
    add(current.saved_keys,current.config,'');add(current.vision_saved_keys,current.vision_config,'vision:');
    return [...names].filter(name=>['openai','anthropic','gemini','compatible'].includes(parseName(name).provider));
  }
  async function clearKeys(){
    const current=await state();
    for(const name of savedNames(current)){
      const {vision,provider,endpoint}=parseName(name);
      await callBackend('PUT',vision?'/config/vision':'/config',{provider,endpoint,model:'none'});
      await callBackend('DELETE',vision?'/config/vision':'/credentials');
    }
    if(current.vision_config)await callBackend('DELETE','/config/vision');
    // Leave a service that needs a key, so a keyless local model does not count as the next person's choice.
    if(current.config)await callBackend('PUT','/config',{provider:'gemini',endpoint:'',model:'gemini-3.5-flash-lite'});
  }
  async function stashKeys(subject){
    const current=await state(),live=readJson(credentials)||{};
    const keys=Object.fromEntries(Object.entries(live).filter(([name,key])=>typeof key==='string'&&!isPublik(parseName(name).endpoint)));
    // A stash that is still here means an earlier switch stopped half-way; it holds the complete set.
    const earlier=readJson(stashFile(subject));
    await write(stashFile(subject),earlier?{...earlier,keys:{...keys,...earlier.keys}}:{keys,chat:current.config||null,vision:current.vision_config||null});
  }
  async function restoreKeys(subject){
    const stash=readJson(stashFile(subject));
    if(!stash)return;
    for(const [name,key] of Object.entries(stash.keys||{})){
      const {vision,provider,endpoint}=parseName(name);
      if(vision&&!stash.vision)continue;
      await callBackend('PUT',vision?'/config/vision':'/config',{provider,endpoint,model:'none',api_key:key});
    }
    if(stash.vision)await callBackend('PUT','/config/vision',stash.vision);
    if(stash.chat)await callBackend('PUT','/config',stash.chat);
    await fs.rm(stashFile(subject),{force:true});
  }
  /** Make the backend hold this account's keys only. The first account on this computer adopts the keys already saved. */
  async function switchKeys(subject){
    folder(subject);
    const owner=readJson(ownerFile)?.subject;
    if(owner&&owner!==subject&&SUBJECT.test(owner)){
      await stashKeys(owner);
      await clearKeys();
    }
    await restoreKeys(subject);
    if(owner!==subject)await write(ownerFile,{subject});
  }
  /** Delete everything this computer keeps for one account: chats, profile and keys. */
  async function removeAccount(subject){
    const target=folder(subject);
    if(readJson(ownerFile)?.subject===subject){await clearKeys();await fs.rm(ownerFile,{force:true});}
    await fs.rm(target,{recursive:true,force:true,maxRetries:3});
  }
  return {readProfile,writeProfile:(subject,profile)=>write(profileFile(subject),profile),switchKeys,removeAccount};
}
module.exports={createAccountData,isPublik,parseName,SUBJECT};
