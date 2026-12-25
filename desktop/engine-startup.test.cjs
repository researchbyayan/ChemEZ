// Starts main.cjs as an installed copy without a bundled engine, with a stand-in for Electron and a small fake engine.
const test=require('node:test');const assert=require('node:assert/strict');
const Module=require('node:module');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {createHash}=require('node:crypto');const {execFileSync}=require('node:child_process');
const {systemTar}=require('./engine.cjs');
const CRASH='33333333-3333-4333-8333-333333333333';
const until=async(check,what)=>{for(let i=0;i<1000;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}assert.fail('Timed out: '+what);};
test('a returning person sees the download, retries an error, and is connected once the engine runs',{skip:process.platform==='win32'},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'chemez-start-')),userData=path.join(root,'data'),resources=path.join(root,'resources'),dist=path.join(root,'dist'),counter=path.join(root,'starts');
 for(const folder of [userData,path.join(resources,'backend'),dist])fs.mkdirSync(folder,{recursive:true});
 // The first start exits at once; later ones serve /health, and stop when asked for one particular chat.
 fs.writeFileSync(path.join(dist,'server.js'),`const fs=require('fs');fs.appendFileSync(${JSON.stringify(counter)},'x');
if(fs.readFileSync(${JSON.stringify(counter)},'utf8').length===1)process.exit(1);
const s=require('http').createServer((q,r)=>{if(q.url==='/conversations/${CRASH}')process.exit(1);r.setHeader('content-type','application/json');r.end('{"ready":true}');}).listen(0,'127.0.0.1',()=>console.log(JSON.stringify({ready:true,port:s.address().port})));`);
 fs.writeFileSync(path.join(dist,'chemez-backend'),`#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/server.js"\n`,{mode:0o755});
 const archive=path.join(root,'engine.tar.gz');execFileSync(systemTar(process.platform),['-czf',archive,'.'],{cwd:dist});
 const bytes=fs.readFileSync(archive),sha=createHash('sha256').update(bytes).digest('hex');
 fs.writeFileSync(path.join(resources,'backend','engine.json'),JSON.stringify({version:1,target:'mac-arm64',url:'https://example.test/x',sha256:sha,size:bytes.length,unpacked:10000}));
 fs.writeFileSync(path.join(userData,'account.json'),JSON.stringify({method:'google',subject:'x'}));
 const handlers={},appEvents={},sent=[],errors=[];let loads=0,quits=0;
 const mainFrame={},webContents={mainFrame,session:{setPermissionRequestHandler(){},setPermissionCheckHandler(){}},on(){},send:(...a)=>sent.push(a),setWindowOpenHandler(){},setZoomFactor(){}};
 class BrowserWindow{constructor(){this.webContents=webContents;}isDestroyed(){return false;}setVibrancy(){}setBackgroundColor(){}maximize(){}loadFile(){loads++;}}
 const app={isPackaged:true,getPath:()=>userData,setPath(){},getVersion:()=>'0',on:(name,fn)=>{appEvents[name]=fn;},quit(){quits++;},requestSingleInstanceLock:()=>true,whenReady:()=>Promise.resolve()};
 const electron={app,BrowserWindow,ipcMain:{handle:(name,fn)=>{handlers[name]=fn;},on(){}},dialog:{showErrorBox:(...a)=>errors.push(a)},shell:{},nativeTheme:{on(){}},nativeImage:{},Notification:{isSupported:()=>false},
  screen:{getPrimaryDisplay:()=>({workAreaSize:{width:1000,height:800}}),getAllDisplays:()=>[]},globalShortcut:{register(){},unregisterAll(){}},Menu:{},Tray:class{},safeStorage:{isEncryptionAvailable:()=>false}};
 const stubs={electron,'./backdrop.cjs':{watchBackdrop(){}},'./shell-ux.cjs':{readWindowState:()=>({width:900,height:700}),attachWindowState:()=>({initZoom(){},getZoom:()=>1}),createAppTray:()=>null},
  './updater.cjs':{createUpdater:()=>({start(){}})}};
 const load=Module._load;Module._load=function(name,parent,...rest){return parent?.filename?.endsWith('main.cjs')&&stubs[name]||load.call(this,name,parent,...rest);};
 const saved={resources:process.resourcesPath,archive:process.env.CHEMEZ_ENGINE_ARCHIVE,skip:process.env.CHEMEZ_TEST_SKIP_PUBLIK,profile:process.env.CHEMEZ_PROFILE};
 process.resourcesPath=resources;process.env.CHEMEZ_ENGINE_ARCHIVE=path.join(root,'moved.tar.gz');delete process.env.CHEMEZ_TEST_SKIP_PUBLIK;delete process.env.CHEMEZ_PROFILE;
 t.after(()=>{
  appEvents['before-quit']?.();Module._load=load;process.resourcesPath=saved.resources;
  for(const [name,value] of [['CHEMEZ_ENGINE_ARCHIVE',saved.archive],['CHEMEZ_TEST_SKIP_PUBLIK',saved.skip],['CHEMEZ_PROFILE',saved.profile]])if(value===undefined)delete process.env[name];else process.env[name]=value;
  fs.rmSync(root,{recursive:true,force:true});
 });
 require('./main.cjs');
 const event={sender:webContents,senderFrame:mainFrame},call=(name,...a)=>handlers[name](event,...a);
 const state=()=>call('chemez:engine').state;
 // The archive is missing: an error in the app, not an error box, and requests wait.
 await until(()=>loads===1&&state()==='error','download error');
 let account,config;
 const accountDone=call('chemez:account').then(v=>{account=v;}),configDone=call('chemez:request','getConfig').then(v=>{config=v;});
 await new Promise(r=>setTimeout(r,50));assert.equal(account,undefined);assert.equal(config,undefined);
 fs.copyFileSync(archive,path.join(root,'moved.tar.gz'));
 // Installed now, but its first start fails: again an error with a retry.
 call('chemez:engine-retry');await until(()=>fs.existsSync(counter)&&state()==='error','start error');
 call('chemez:engine-retry');await Promise.all([accountDone,configDone]);
 assert.equal(account.method,null);assert.equal(account.expired,true);assert.deepEqual(config,{ready:true});assert.equal(state(),'ready');
 assert.ok(sent.some(([name,v])=>name==='chemez:engine-state'&&v.state==='ready'));
 // A crash restarts the installed engine.
 fs.rmSync(path.join(root,'moved.tar.gz'));
 await call('chemez:request','getConversation',CRASH).catch(()=>{});
 await until(()=>sent.some(([,v])=>/restarted after a failure/.test(v?.message||'')),'restart');
 assert.equal(fs.readFileSync(counter,'utf8').length,3);assert.deepEqual(await call('chemez:request','getConfig'),{ready:true});
 assert.equal(loads,1);assert.deepEqual(errors,[]);assert.equal(quits,0);
 assert.throws(()=>handlers['chemez:engine']({sender:{}}),/Untrusted/);assert.throws(()=>handlers['chemez:engine-retry']({sender:{}}),/Untrusted/);
});
