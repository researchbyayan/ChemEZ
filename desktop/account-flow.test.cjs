// Drives main.cjs's account handlers with a stand-in for Electron, the backend and the cloud function.
const {test,beforeEach,after}=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const userData=fs.mkdtempSync(path.join(os.tmpdir(),'chemez-account-'));
const file=(...parts)=>path.join(userData,...parts);
const handlers={},sent=[];
const mainFrame={},webContents={mainFrame,on(){},send:(...args)=>sent.push(args),setWindowOpenHandler(){},setZoomFactor(){}};
const window={webContents,isDestroyed:()=>false};
const app={isPackaged:false,getPath:()=>userData,setPath(){},getVersion:()=>'0',on(){},quit(){},requestSingleInstanceLock:()=>false,whenReady:()=>new Promise(()=>{})};
const electron={app,BrowserWindow:class{},ipcMain:{handle:(name,fn)=>{handlers[name]=fn;},on(){}},dialog:{},shell:{},nativeTheme:{on(){}},nativeImage:{},Notification:{isSupported:()=>false},screen:{},globalShortcut:{},Menu:{},Tray:class{},
  safeStorage:{isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from(text).reverse(),decryptString:data=>Buffer.from(data).reverse().toString()}};
let identity;
const auth={emailSignIn:async()=>identity,googleSignIn:async(_open,_mode,signal)=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(Error('Sign-in was cancelled.'),{code:'CANCELLED'}))))};
// A backend with one shared key store, like credentials.json, and a chat store per account.
let backend,cloud;
const load=Module._load;
Module._load=function(name,parent,...rest){
  if(name==='electron')return electron;
  if(name==='./google-auth.cjs'&&parent?.filename.endsWith('main.cjs'))return auth;
  return load.call(this,name,parent,...rest);
};
const realFetch=global.fetch;
global.fetch=async(url,init={})=>{
  const method=init.method||'GET',body=init.body?JSON.parse(init.body):undefined;
  if(!String(url).startsWith('undefined/')){const route=new URL(url).pathname;backend.log.push('cloud '+method+' '+route);return cloud(method,route);}
  const route=String(url).slice('undefined'.length);
  const name=config=>config.provider+':'+(config.endpoint||'');
  const save=()=>fs.writeFileSync(file('credentials.json'),JSON.stringify(backend.keys));
  if(route==='/history/session'){backend.log.push('session '+(body.subject||'none'));if(backend.sessionError&&(!backend.refuse||backend.refuse===body.subject))return Response.json({detail:backend.sessionError},{status:backend.sessionStatus||409});backend.session=body.subject||null;return Response.json({ok:true});}
  // Whose backup is open each time the key store changes: the backend backs keys up to that account.
  if(route==='/config'&&method==='PUT'){const {api_key,...config}=body;backend.config=config;if(api_key){backend.keys[name(config)]=api_key;save();backend.keyChanges?.push(backend.session);}}
  if(route==='/credentials'){delete backend.keys[name(backend.config)];save();backend.keyChanges?.push(backend.session);}
  if(route==='/config'||route==='/credentials'){const has=!!(backend.config&&backend.keys[name(backend.config)]);return Response.json({config:backend.config,has_key:has,ready:has,vision_config:null,saved_keys:{}});}
  if(route==='/history/adopt'){backend.log.push('adopt '+(backend.session||'none'));return Response.json({adopted:0});}
  if(route==='/conversations')return Response.json((backend.chats[backend.session]||[]).map(id=>({id})));
  if(method==='DELETE'){const id=route.split('/').pop();backend.chats[backend.session]=backend.chats[backend.session].filter(chat=>chat!==id);return Response.json({ok:true});}
  throw new Error('Unexpected backend call '+method+' '+route);
};
delete process.env.CHEMEZ_TEST_SKIP_PUBLIK;delete process.env.CHEMEZ_PROFILE;
// main.cjs only makes its window once Electron is ready; hand it the stand-in window here.
const mainFile=require.resolve('./main.cjs'),main=new Module(mainFile,module);
main.filename=mainFile;main.paths=Module._nodeModulePaths(__dirname);
main._compile(fs.readFileSync(mainFile,'utf8')+'\nmodule.exports.useWindow=value=>{window=value;};module.exports.useBackendReady=value=>{backendReady=value;};',mainFile);
main.exports.useWindow(window);
const {createAccountData}=require('./account-data.cjs');
const event={sender:webContents,senderFrame:mainFrame};
const call=(name,...args)=>handlers[name](event,...args);
const signIn=subject=>{identity={subject,token:'token-'+subject,expires:Date.now()+900000,email:'x@example.com',cookie:'session=secret'};return call('chemez:sign-in','email',{email:'x@example.com',password:'long enough',mode:'login'});};
const profile={name:'Ayan',birth_year:2000,country:'US',level:'undergraduate',consent_version:'1',consent_at:'2026-01-01T00:00:00Z'};
after(async()=>{await call('chemez:sign-out');global.fetch=realFetch;Module._load=load;fs.rmSync(userData,{recursive:true,force:true});});
beforeEach(async()=>{
  cloud=()=>new Response(null,{status:404});
  backend={log:[],keys:{},config:null,session:null,chats:{}};
  await call('chemez:sign-out');
  fs.rmSync(file('accounts'),{recursive:true,force:true});fs.rmSync(file('credentials.json'),{force:true});
  backend.log=[];
});

test('every account handler refuses an untrusted sender',async()=>{
  for(const name of Object.keys(handlers).filter(name=>/account|sign|profile|delete|export|auth/.test(name)))await assert.rejects(async()=>handlers[name]({sender:{},senderFrame:{}}),/Untrusted/,name);
});
test('a second person gets neither the first person’s profile nor their key, and the first gets both back',async()=>{
  assert.equal((await signIn(A)).ok,true);
  assert.equal((await call('chemez:profile-save',profile)).ok,true);
  await fetch('undefined/config',{method:'PUT',body:JSON.stringify({provider:'openai',endpoint:'',model:'m',api_key:'key-a'})});
  await call('chemez:sign-out');
  const second=await signIn(B);
  assert.equal(second.config.ready,false);assert.deepEqual(backend.keys,{});
  assert.equal(await call('chemez:profile-get'),null);
  const first=await signIn(A);
  assert.equal(first.config.ready,true);assert.equal(backend.keys['openai:'],'key-a');assert.equal(first.config.config.model,'m');
  assert.equal((await call('chemez:profile-get')).name,'Ayan');
});
test('nothing secret reaches the renderer or a readable session file',async()=>{
  const result=JSON.stringify([await signIn(A),await call('chemez:account')]);
  assert.doesNotMatch(result,/token-|secret/);
  assert.doesNotMatch(fs.readFileSync(file('session.bin'),'utf8'),/token-|secret/);
  assert.doesNotMatch(fs.readFileSync(file('account.json'),'utf8'),/token-|secret/);
});
test('a switch the backend refuses keeps the earlier account in every way',async()=>{
  await signIn(A);await call('chemez:profile-save',profile);
  backend.sessionError='Backend down';backend.sessionStatus=500;
  assert.equal((await signIn(B)).ok,false);
  backend.sessionError=null;
  assert.equal(backend.session,A);assert.equal((await call('chemez:profile-get')).name,'Ayan');
  assert.equal(JSON.parse(fs.readFileSync(file('account.json'))).subject,A);
});
test('keys change hands while no other account’s backup is open, so they never reach it',async()=>{
  const save=key=>fetch('undefined/config',{method:'PUT',body:JSON.stringify({provider:'openai',endpoint:'',model:'m',api_key:key})});
  await signIn(B);await save('key-b');await call('chemez:sign-out');
  await signIn(A);await save('key-a');
  backend.keyChanges=[];
  assert.equal((await signIn(B)).ok,true);  // straight from A to B
  assert.ok(backend.keyChanges.length>=2);
  assert.ok(backend.keyChanges.every(owner=>owner===null),String(backend.keyChanges));
  assert.equal(backend.keys['openai:'],'key-b');assert.equal(backend.session,B);
  backend.keyChanges=[];await call('chemez:sign-out');
  assert.equal((await signIn(A)).ok,true);  // after signing out
  assert.ok(backend.keyChanges.length>=2&&backend.keyChanges.every(owner=>owner===null),String(backend.keyChanges));
  assert.equal(backend.keys['openai:'],'key-a');assert.equal(backend.session,A);
});
test('when the new account cannot be opened, the earlier one gets its keys and backup back',async()=>{
  await signIn(A);await call('chemez:profile-save',profile);
  await fetch('undefined/config',{method:'PUT',body:JSON.stringify({provider:'openai',endpoint:'',model:'m',api_key:'key-a'})});
  backend.sessionError='Backend down';backend.sessionStatus=500;backend.refuse=B;
  assert.equal((await signIn(B)).ok,false);
  backend.sessionError=null;backend.refuse=null;
  assert.equal(backend.session,A);assert.equal(backend.keys['openai:'],'key-a');
  assert.equal(JSON.parse(fs.readFileSync(file('account.json'))).subject,A);
  assert.equal((await call('chemez:profile-get')).name,'Ayan');
});
test('a failed account deletion keeps everything and says so',async()=>{
  await signIn(A);await call('chemez:profile-save',profile);
  for(const status of [503,401,200]){
    cloud=()=>new Response(null,{status});
    const result=await call('chemez:delete-account','DELETE');
    assert.equal(result.ok,false);assert.match(result.message,/not completely deleted/);
    assert.equal(backend.session,A);assert.ok(fs.existsSync(file('accounts',A,'profile.json')));
  }
  assert.equal((await call('chemez:account')).method,'email');
});
test('deleting an account stops syncing, waits for 204, then removes only that account',async()=>{
  await signIn(B);await call('chemez:profile-save',profile);await signIn(A);await call('chemez:profile-save',profile);
  await fetch('undefined/config',{method:'PUT',body:JSON.stringify({provider:'openai',endpoint:'',model:'m',api_key:'key-a'})});
  assert.equal((await call('chemez:delete-account','delete')).ok,false);
  backend.log=[];cloud=(method,route)=>{assert.equal(backend.session,null);assert.ok(fs.existsSync(file('accounts',A)));assert.equal(method+route,'DELETE/account');return new Response(null,{status:204});};
  assert.equal((await call('chemez:delete-account','DELETE')).ok,true);
  assert.deepEqual(backend.log.slice(0,2),['session none','cloud DELETE /account']);
  assert.equal(fs.existsSync(file('accounts',A)),false);assert.ok(fs.existsSync(file('accounts',B,'profile.json')));
  assert.deepEqual(backend.keys,{});assert.equal((await call('chemez:account')).method,null);
});
test('deleting all chats reports a cloud failure instead of success',async()=>{
  await signIn(A);backend.chats[A]=['c1','c2'];cloud=()=>new Response(null,{status:503});
  const failed=await call('chemez:delete-all-chats');assert.equal(failed.ok,false);assert.match(failed.message,/online copies/);
  cloud=()=>new Response(null,{status:204});assert.equal((await call('chemez:delete-all-chats')).ok,true);
});
test('an under-13 is signed out and leaves nothing; editing an existing profile is only refused',async()=>{
  await signIn(A);
  const answer=await call('chemez:profile-save',{birth_year:new Date().getFullYear()-10});
  assert.equal(answer.blocked,true);assert.equal(answer.signed_out,true);
  for(const name of ['session.bin','account.json',path.join('accounts',A)])assert.equal(fs.existsSync(file(name)),false,name);
  await signIn(B);await call('chemez:profile-save',profile);
  const edit=await call('chemez:profile-save',{...profile,birth_year:new Date().getFullYear()-10});
  assert.equal(edit.blocked,true);assert.equal(edit.signed_out,undefined);assert.equal((await call('chemez:account')).method,'email');
});
test('chats from before accounts move only after About you is accepted, never for someone under 13',async()=>{
  const person='11111111-2222-3333-4444-555555555555';
  await signIn(person);
  assert.equal(backend.log.filter(line=>line.startsWith('adopt')).length,0);
  assert.equal((await call('chemez:profile-save',{...profile,birth_year:new Date().getFullYear()-10})).blocked,true);
  assert.equal(backend.log.filter(line=>line.startsWith('adopt')).length,0);
  await signIn(person);
  assert.equal((await call('chemez:profile-save',profile)).ok,true);
  assert.deepEqual(backend.log.filter(line=>line.startsWith('adopt')),['adopt '+person]);
  // A later sign-in tries again, in case the first move could not finish.
  await call('chemez:sign-out');await signIn(person);
  assert.equal(backend.log.filter(line=>line==='adopt '+person).length,2);
});
test('a browser sign-in can be cancelled, and signed-out screens list no chats',async()=>{
  const pending=call('chemez:sign-in','google');await call('chemez:sign-in-cancel');
  assert.equal((await pending).code,'CANCELLED');
  backend.chats.null=['left over'];
  assert.deepEqual(await call('chemez:request','listConversations'),[]);
  await assert.rejects(call('chemez:chat',{text:'hi',images:[]}),/Sign in/);
});
test('an account name can never leave the accounts folder',async()=>{
  const data=createAccountData({userData,callBackend:async()=>{throw new Error('not reached');}});
  for(const bad of ['..','../x','',null,undefined,A+'/..',[A],'publik-xyz'])await assert.rejects(data.removeAccount(bad),/Invalid account/);
});
test('while the engine is still downloading, sign-in and an answer can be cancelled',async()=>{
  let ready;main.exports.useBackendReady(new Promise(resolve=>{ready=resolve;}));
  try{
    const first=signIn(A);
    await new Promise(resolve=>setTimeout(resolve,20));
    await call('chemez:sign-in-cancel');
    assert.equal((await first).code,'CANCELLED');
    assert.deepEqual(backend.log,[]);
    const second=signIn(B);
    await new Promise(resolve=>setTimeout(resolve,20));
    ready();
    assert.equal((await second).ok,true);assert.equal(backend.session,B);
    main.exports.useBackendReady(new Promise(()=>{}));
    const answer=call('chemez:chat',{text:'What is benzene?',images:[]});
    await new Promise(resolve=>setTimeout(resolve,20));
    await call('chemez:cancel');await answer;
    assert.deepEqual(sent.at(-1),['chemez:event',{type:'finished'}]);
  }finally{main.exports.useBackendReady(undefined);}
});
test('Publik sign-in uses only Publik’s AI, and other accounts never keep it',async t=>{
  const publik=require('./publik.cjs'),URL_='https://publikhq.com/api/v1';let choice='own_key';
  t.mock.method(publik,'ensureSignedIn',async()=>({key:'pk_test',wallet:{account:{handle:'tester'}}}));
  t.mock.method(publik,'readCredential',()=>null);
  t.mock.method(publik,'setChoice',value=>{choice=value;});
  t.mock.method(publik,'resolveProvider',()=>choice==='publik'?{kind:'publik',baseURL:URL_,apiKey:'pk_test'}:{kind:'needs_own_key'});
  const save=config=>fetch('undefined/config',{method:'PUT',body:JSON.stringify(config)});
  await signIn(A);await save({provider:'openai',endpoint:'',model:'m',api_key:'key-a'});
  const first=await call('chemez:sign-in','publik');
  assert.equal(first.ok,true);assert.equal(first.config.config.endpoint,URL_);assert.equal(first.config.ready,true);assert.equal(choice,'publik');
  // An own service saved by a Publik account gives way to Publik; a Publik model they picked stays.
  await save({provider:'openai',endpoint:'',model:'m',api_key:'key-p'});
  assert.equal((await call('chemez:sign-in','publik')).config.config.endpoint,URL_);
  await save({provider:'compatible',endpoint:URL_,model:'publik-smart',api_key:'pk_test'});
  assert.equal((await call('chemez:sign-in','publik')).config.config.model,'publik-smart');
  const back=await signIn(A);
  assert.equal(back.config.config.provider,'openai');assert.equal(back.config.ready,true);
  await save({provider:'compatible',endpoint:URL_,model:'publik-balanced',api_key:'pk_test'});
  const cleaned=await signIn(A);
  assert.notEqual(cleaned.config.config.endpoint,URL_);assert.equal(backend.keys['compatible:'+URL_],undefined);
});
