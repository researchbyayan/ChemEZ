// The browser version of desktop/preload.cjs: the same window.chemez the screens already use, answered by web/server.py.
import protocol from '../../../../desktop/protocol.cjs';
import {MAX_IMAGE_BYTES,MAX_IMAGE_EDGE,imageDimensions} from '../../../shared/image-input.mjs';
import type {Bridge,ChatEvent,ConfigState,Conversation,ImageAttachment} from '../types';
import {closePublik,showPublik} from './publikFrame';
import {dropCopy,readCopy,writeCopy} from './studyCopy';

const BASE=import.meta.env.BASE_URL,API=BASE+'api/';
const MAX_ANSWER=16_000_000,RESTORE=428;
type Account=Awaited<ReturnType<NonNullable<Bridge['account']>>>&{restore?:boolean;trial?:{left:number;started:boolean}};
let who:Account|null=null;
let guest:{left:number;started:boolean}|null=null;  // free questions before signing in
let leaving=false;

async function call(method:string,path:string,body?:unknown,signal?:AbortSignal,again=true):Promise<Response>{
  let response:Response;
  try{
    response=await fetch(API+path,{method,signal,credentials:'same-origin',headers:{'x-chemez':'1',...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  }catch(error){
    if(error instanceof DOMException&&error.name==='AbortError')throw error;
    throw new Error('ChemEZ could not be reached. Check your connection and try again.');
  }
  if(response.ok)return response;
  // The server started a new working copy (after a quiet spell, or a restart): hand back the study items, then ask again.
  if(response.status===RESTORE&&again){await restore();return call(method,path,body,signal,false);}
  const detail=await response.json().then(value=>value?.detail,()=>null);
  // The session ended while the page was open: reload once, so the sign-in window opens.
  if(response.status===401&&path!=='account'&&who?.method&&!leaving){leaving=true;location.reload();}
  throw new Error(typeof detail==='string'?detail:Array.isArray(detail)&&typeof detail[0]?.msg==='string'?detail[0].msg.replace(/^Value error, /,''):response.status>=500?'ChemEZ is starting or busy. Try again in a moment.':response.status===402?'You have used your free questions. Sign in and connect your own AI service to keep going.':response.status===403?'Sign in and connect your own AI service to use this.':'That request was not accepted.');
}
const get=async(path:string)=>(await call('GET',path)).json();
const post=async(path:string,body:unknown={})=>(await call('POST',path,body)).json();

let restoring:Promise<void>|null=null;
function restore(){
  return restoring??=(async()=>{
    const account_key=who?.account_key||'';
    await call('PUT','study',{account_key,copy:await readCopy(account_key).catch(()=>undefined)??null},undefined,false);
  })().finally(()=>{restoring=null;});
}
// Saves one after another; a save asked for while one is running covers everything up to then.
let saving:Promise<void>|null=null,saveAgain=false;
function saveStudy(){
  if(saving){saveAgain=true;return;}
  const key=who?.account_key;
  if(!key)return;
  saving=get('study').then(({copy})=>who?.account_key===key?writeCopy(key,copy):undefined).then(()=>{},()=>{}).finally(()=>{saving=null;if(saveAgain){saveAgain=false;saveStudy();}});
}
const CHANGES_STUDY=/^(?:tutor(?!List)|createFlashcard|generate|review|deleteFlashcard|deleteQuiz|grade|complete|startNaming|answerNaming|clearMastery)/;

// Several screens ask at once while the app opens; one question to the server is enough.
let asking:Promise<Account>|null=null;
function account():Promise<Account>{
  return asking??=get('account').then(async(value:Account)=>{
    who=value;
    guest=value.method?null:value.trial??null;
    if(value.method){if(value.restore)await restore();else saveStudy();}
    return value;
  }).finally(()=>{asking=null;});
}

const listeners=new Set<(event:ChatEvent)=>void>();
const send=(event:ChatEvent)=>listeners.forEach(listener=>listener(event));
let answer:AbortController|null=null;

/** Reads one JSON event per line as the answer arrives. */
export async function readEvents(body:ReadableStream<Uint8Array>,onEvent:(event:ChatEvent)=>void){
  const reader=body.getReader(),decoder=new TextDecoder();
  let buffer='';
  for(;;){
    const {done,value}=await reader.read();
    buffer+=done?decoder.decode():decoder.decode(value,{stream:true});
    if(buffer.length>MAX_ANSWER){void reader.cancel();throw new Error('The answer diagram exceeded the display limit. Ask for fewer structures.');}
    const lines=buffer.split('\n');
    buffer=lines.pop()!;
    for(const line of lines)if(line.trim())onEvent(JSON.parse(line));
    if(done)break;
  }
  if(buffer.trim())onEvent(JSON.parse(buffer));
}

function download(name:string,data:Blob){
  const link=document.createElement('a');
  link.href=URL.createObjectURL(data);link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10_000);
}

async function toAttachment(file:File):Promise<ImageAttachment>{
  if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Use PNG, JPEG or WebP images.');
  if(file.size>MAX_IMAGE_BYTES)throw new Error('Choose an image smaller than 15 MB.');
  const size=imageDimensions(await file.arrayBuffer());
  const scale=Math.min(1,MAX_IMAGE_EDGE/Math.max(size.width,size.height));
  // The browser turns a phone photo upright, so the measured sides can be swapped.
  const bitmap=await createImageBitmap(file);
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const context=canvas.getContext('2d')!;context.imageSmoothingQuality='high';
  context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  const dataUrl=canvas.toDataURL('image/png'),data=dataUrl.split(',')[1];
  if(data.length>8_000_000)throw new Error('The processed image is too large. Try a smaller image.');
  return {name:file.name,mime:'image/png',data,dataUrl};
}
function pickImage(){
  return new Promise<ImageAttachment|null>((resolve,reject)=>{
    const input=document.createElement('input');
    input.type='file';input.accept='image/png,image/jpeg,image/webp';
    input.addEventListener('cancel',()=>resolve(null));
    input.addEventListener('change',()=>{const file=input.files?.[0];if(file)toAttachment(file).then(resolve,reject);else resolve(null);});
    input.click();
  });
}

export function publicLink(value:string){
  try{const url=new URL(value);return (url.protocol==='https:'&&!url.username&&!url.password&&url.hostname.includes('.'))||url.protocol==='mailto:'?url.href:null;}catch{return null;}
}
async function openLink(value:string){
  const href=publicLink(value);
  if(!href)return false;
  if(href.startsWith('mailto:'))location.href=href;else window.open(href,'_blank','noopener,noreferrer');
  return true;
}

const request=async(command:string,payload?:unknown)=>{
  const [method,route]=protocol.resolveRoute(command,payload);
  const current=who??await account();
  // Before anyone signs in there is nothing to show, and the sign-in window is about to open.
  if(!current.method&&!guest){
    if(command==='getConfig')return {config:null,has_key:false,warning:''} satisfies ConfigState;
    if(['listConversations','searchConversations','listDiagrams'].includes(command))return [];
    const empty=protocol.signedOutStudy(command);
    if(empty!==undefined)return empty;
  }
  if(!current.method&&guest){
    if(command==='getConfig')return {config:{provider:'openai',model:'Free Trial',endpoint:''},has_key:true,ready:true,warning:''} satisfies ConfigState;
    if(command==='suggestQuestion')return {question:''};
    if(command==='listDiagrams')return [];
    // Looking around costs the server nothing until the first question.
    if(['listConversations','searchConversations'].includes(command)&&!guest.started)return [];
    if(!guest.started){
      const empty=protocol.signedOutStudy(command);
      if(empty!==undefined)return empty;
    }
  }
  const result=await (await call(method,'backend'+route,protocol.requestBody(command,payload))).json();
  if(current.method&&CHANGES_STUDY.test(command))saveStudy();
  return result;
};
type Credits={entries:(import('../About').Credit)[]};
const credits=async()=>(await fetch(BASE+'release/credits.json')).json() as Promise<Credits>;
const OPENROUTER_OUTCOMES:Record<string,string>={
  connected:'OpenRouter is connected. You’re ready to chat.',
  'choose-model':'Your OpenRouter key is saved, but no free model answered just now. Open Model settings to choose one.',
  failed:'OpenRouter sign-in did not finish. Try again from Model settings.',
};

export function createWebBridge():Bridge{
  // A sign-in that left the page comes back with its outcome in the address.
  const back=new URLSearchParams(location.search);
  let problem=back.get('signin')?.slice(0,200)||OPENROUTER_OUTCOMES[back.get('openrouter')||'']||'';
  if(back.size)history.replaceState(null,'',location.pathname);
  const signedIn=async()=>{who=null;guest=null;await account();return {ok:true,config:await request('getConfig') as ConfigState};};
  let attempt=0;
  return {
    platform:'web',
    account:async()=>{const value={...await account(),...(problem?{problem}:{})};problem='';return value;},
    signIn:async(method,credentials)=>{
      const mine=++attempt;
      if(method==='google'){location.assign(API+'google');return new Promise(()=>{});}
      if(method==='publik'){
        const started=await post('publik/start');
        if(!started.ok)return started;
        if(mine!==attempt)return {ok:false,code:'CANCELLED',message:'Sign-in was cancelled.'};
        if(started.url)await showPublik(started.url);
      }
      const result=await post(method==='publik'?'publik/finish':'sign-in',credentials);
      return result.ok?signedIn():result;
    },
    cancelSignIn:async()=>{attempt++;closePublik();},
    resetPassword:email=>post('reset-password',{email}),
    sendVerificationEmail:email=>post('verify-email',{email}),
    signOut:async()=>{await saving;const result=await post('sign-out');who=null;guest=null;return result;},
    getProfile:async()=>(who??await account()).method?get('profile'):null,
    saveProfile:async profile=>{const result=await (await call('PUT','profile',profile)).json();if(result.signed_out){who=null;guest=null;}return result;},
    exportData:async()=>{
      const [profile,study,chats]=await Promise.all([get('profile'),get('backend/study/export').catch(()=>null),get('backend/conversations') as Promise<Conversation[]>]);
      const conversations=[];let skipped=0;
      for(const chat of chats)try{conversations.push({...chat,...await get('backend/conversations/'+chat.id)});}catch{skipped++;}
      download('chemez-data.json',new Blob([JSON.stringify({exported_at:new Date().toISOString(),account:{method:who?.method??null,email:who?.email??null},profile,conversations,...(study?{study_data:study}:{study_data_not_included:true}),...(skipped?{conversations_not_included:skipped}:{})},null,2)],{type:'application/json'}));
      return {ok:true,skipped,...(study?{}:{study_missing:true})};
    },
    deleteAllChats:()=>post('delete-chats'),
    deleteAccount:async confirm=>{
      const key=who?.account_key,result=await post('delete-account',{confirm});
      if(result.ok){who=null;guest=null;if(key)await dropCopy(key).catch(()=>{});}
      return result;
    },
    publikStatus:()=>get('publik/status'),
    publikUse:()=>post('publik/use'),
    publikPlan:async()=>{await showPublik((await post('publik/plan')).url);return {choice:'publik'};},
    request:request as Bridge['request'],
    chat:async payload=>{
      if(answer)throw new Error('An answer is already in progress.');
      const controller=answer=new AbortController();
      try{
        const response=await call('POST','backend/chat',payload,controller.signal);
        if(guest)guest.started=true;
        await readEvents(response.body!,send);
      }catch(error){
        if(!controller.signal.aborted)send({type:'error',message:error instanceof Error&&error.name!=='TypeError'?error.message:'The connection was lost before the answer finished. Try again.'});
      }finally{answer=null;send({type:'finished'});}
    },
    cancel:async()=>{answer?.abort();},
    onEvent:listener=>{listeners.add(listener);return ()=>{listeners.delete(listener);};},
    pickImage,
    saveImage:async({format,data})=>{
      download('chemez-diagram.'+format,format==='svg'?new Blob([data],{type:'image/svg+xml'}):await (await fetch('data:image/png;base64,'+data)).blob());
      return true;
    },
    saveText:async text=>{download('chemez-conversation.md',new Blob([text],{type:'text/markdown'}));return true;},
    openLink,openReference:openLink,
    signInOpenRouter:()=>{location.assign(API+'openrouter');return new Promise(()=>{});},
    appearance:async()=>({reducedTransparency:matchMedia('(prefers-reduced-transparency:reduce)').matches}),
    windowAction:async()=>true,
    appInfo:async()=>({version:__APP_VERSION__,platform:'web',arch:navigator.language,nativeArch:'web',build:__BUILD__,dirty:false,source:'https://github.com/researchbyayan/ChemEZ'}),
    credits,
    license:async id=>{
      const response=await fetch(BASE+'release/licenses/'+encodeURIComponent(id)+'.txt');
      if(!response.ok)throw new Error('License is not available.');
      return response.text();
    },
    openCreditSource:async id=>openLink((await credits()).entries.find(entry=>entry.id===id)?.url||''),
  };
}
