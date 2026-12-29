const { app, BrowserWindow, ipcMain, dialog, globalShortcut, Menu, nativeTheme, nativeImage, Notification, safeStorage, screen, shell, Tray } = require('electron');
const { readWindowState, attachWindowState, createAppTray } = require('./shell-ux.cjs');
const { spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const readline = require('node:readline');
const { resolveRoute, requestBody, signedOutStudy } = require('./protocol.cjs');
const { watchBackdrop } = require('./backdrop.cjs');
const publik = require('./publik.cjs');
const { setupReport, openReport } = require('./electron-report.cjs');
const {timer,timingReceiver}=require('./performance.cjs');
const { createTrialClient, TRIAL_OVER_MESSAGE } = require('./trial-client.cjs');
let window, child, baseURL, activeRequest, backendReady, stopping = false;
let trialClient = null;
let recentRestarts = [];
const token = randomBytes(32).toString('hex');
const root = path.join(__dirname, '..');
if (process.env.CHEMEZ_PROFILE) app.setPath('userData', path.resolve(process.env.CHEMEZ_PROFILE));
const dev = !app.isPackaged && process.env.CHEMEZ_DEV === '1';
// Installed copies either carry the engine or download it on first launch (engine.cjs).
let startupGate = Promise.resolve(), appShown = false;
const engine = require('./engine.cjs').createEngine({
  resources:path.join(process.resourcesPath || root,'backend'), userData:app.getPath('userData'), packaged:app.isPackaged,
  archive:process.env.CHEMEZ_ENGINE_ARCHIVE,
  send:value => {
    if (!window || window.isDestroyed()) return;
    window.webContents.send('chemez:engine-state',value);
    if (value.state !== 'ready') showApp(); // its progress and errors are shown in the app itself
  }
});
function launchBackend(enginePath) {
  const spawned=timer('backend.spawn');
  return new Promise((resolve, reject) => {
    const executable = app.isPackaged
      ? enginePath
      : process.env.CHEMEZ_PYTHON || path.join(root,'.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const service = child = spawn(executable, app.isPackaged ? [] : [path.join(root,'core','backend','run.py')], {
      env: {...process.env, ...(process.env.CHEMEZ_PROFILE?{}:{CHEMEZ_EVAL_CAPTURE:''}), CHEMEZ_TOKEN:token, CHEMEZ_DATA_DIR:app.getPath('userData'), PYTHONUNBUFFERED:'1'},
      stdio:['ignore','pipe','pipe'], windowsHide:true
    });
    let ready = false;
    const rl = readline.createInterface({ input: service.stdout, crlfDelay: Infinity });
    const stopReading = () => { try { rl.close(); } catch {} };
    const timeout = setTimeout(() => { stopReading(); service.kill(); reject(new Error('The chemistry backend did not start within 60 seconds.')); }, 60000);
    rl.on('line', line => {
      if (ready) return;
      try {
        const data = JSON.parse(line);
        if (data.ready && Number.isInteger(data.port) && data.port > 0 && data.port < 65536) {
          baseURL = `http://127.0.0.1:${data.port}`;
          ready = true;
          service.healthy = true;
          clearTimeout(timeout);
          stopReading();
          spawned();
          resolve(service);
        }
      } catch { /* Non-protocol output is ignored. */ }
    });
    // RDKit/encoder diagnostics go to stderr; do not forward user structures to logs.
    service.stderr.on('data', timingReceiver());
    service.on('error', error => { clearTimeout(timeout); stopReading(); reject(error); });
    service.on('exit', () => {
      clearTimeout(timeout);
      stopReading();
      if (!ready) reject(new Error('The chemistry backend exited during startup. Run npm run setup.'));
      // A downloaded engine that never became healthy is handled by startBackend.
      else if (!stopping && (service.healthy || !engine.managed)) {
        activeRequest?.abort();
        baseURL = undefined;
        recentRestarts = recentRestarts.filter(time=>Date.now()-time<60000);
        if (recentRestarts.length < 2) {
          recentRestarts.push(Date.now());
          // The new process starts on the shared store: give it back the signed-in person's chats first.
          backendReady = startBackend().then(()=>historySession.subject?sendToBackend('POST','/history/session',historySession):undefined);
          backendReady.then(()=>window?.webContents.send('chemez:event',{type:'error',message:'The local chemistry service restarted after a failure. Your saved chats are safe. Retry the question; session-only API keys may need reconnecting.'})).catch(()=>window?.webContents.send('chemez:event',{type:'error',message:'The local chemistry service could not restart. Reopen ChemEZ to reconnect; your saved chats are safe.'}));
        } else {
          backendReady = Promise.reject(new Error('The chemistry service stopped repeatedly. Reopen ChemEZ to reconnect.'));
          backendReady.catch(()=>{});
          window?.webContents.send('chemez:event',{type:'error',message:'The chemistry service stopped repeatedly. Reopen ChemEZ to reconnect; your saved chats are safe.'});
        }
      }
    });
  });
}
async function startBackend() {
  if (!engine.managed) return startService(await engine.ensure());
  // A downloaded engine: problems are shown in the app with a retry, so this waits instead of failing.
  for (;;) {
    try {
      const enginePath = await engine.ensure();
      try { await startService(enginePath); }
      catch (error) {
        if (stopping) throw error;
        child?.kill();
        await engine.startFailed();
        continue;
      }
      void engine.healthy();
      return;
    } catch (error) {
      if (stopping) return new Promise(() => {}); // quitting: nothing left to report
      throw error;
    }
  }
}
async function startService(enginePath) {
  const healthy=timer('backend.health');
  const service=await launchBackend(enginePath);
  if(service&&service.healthy&&service.exitCode===null&&service.signalCode===null){
    healthy();
    return;
  }
  // Fallback health probe if a service starts without confirming readiness over stdout.
  for(let attempt=0;attempt<100;attempt++){
    if(engine.managed&&(service.exitCode!==null||service.signalCode!==null))break;
    try{const response=await fetch(baseURL+'/health',{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(2000)});if(response.ok){service.healthy=true;healthy();return;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('The chemistry service failed its startup health check.');
}
// The first download can take minutes: stopping a request must not have to wait for it.
function orAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort',stop,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(() => signal.removeEventListener('abort',stop));
  });
}
async function callBackend(method, route, body, signal) {
  await orAborted(backendReady,signal);
  return sendToBackend(method, route, body, signal);
}
async function sendToBackend(method, route, body, signal) {
  // Startup readiness line is emitted just before uvicorn enters its loop.
  const response = await fetch(baseURL+route, {
    method, headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    body:body === undefined ? undefined : JSON.stringify(body), signal
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(typeof data.detail === 'string' ? data.detail : response.status===422 ? 'The question or attachment could not be accepted. Use a shorter question and supported images.' : `Request failed (${response.status}).`);
  }
  return response;
}
function trusted(event) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Untrusted IPC sender.');
}
ipcMain.handle('chemez:engine', event => { trusted(event); return engine.state(); });
ipcMain.handle('chemez:engine-retry', event => { trusted(event); return engine.retry(); });
ipcMain.handle('chemez:publik-plan', async (event) => {
  trusted(event);
  const {choice}=await publik.offerPlan(publikUI);
  return {choice};
});
// The publik card in Model & API: usage as a percentage only (never money), and the user's choice.
ipcMain.handle('chemez:publik-status', async (event) => {
  trusted(event);
  const c=publik.readCredential();
  const status={base_url:c?.base_url||publik.DEFAULT_BASE_URL,choice:c?.choice??null,signed_in:!!c?.key,used_percent:null,plan:null};
  if(!c?.key)return status;
  try{const {wallet}=await publik.readWallet(c.key);if(wallet){status.used_percent=typeof wallet.used_percent==='number'?wallet.used_percent:typeof wallet.prepaid_remaining_percent==='number'?100-wallet.prepaid_remaining_percent:null;status.plan=wallet.plan?.label??null;}}catch{}
  return status;
});
// Stop using publik keeps the install key; the stored choice stops the start-up step reconnecting it.
ipcMain.handle('chemez:publik-use', async (event, use) => {
  trusted(event);
  publik.setChoice(use?'publik':'own_key');
  if(use){const provider=publik.resolveProvider(null);if(provider.kind==='publik')await callBackend('PUT','/config',{provider:'compatible',endpoint:provider.baseURL,model:publik.MODELS.balanced,api_key:provider.apiKey});}
  else await callBackend('DELETE','/credentials');
  return (await callBackend('GET','/config')).json();
});
function trialEnabled() {
  if (!trialClient) return false;
  if (process.env.CHEMEZ_TRIAL_URL === 'off') return false;
  if (process.env.CHEMEZ_TEST_SIGN_IN === '1') return false;
  if (process.env.CHEMEZ_TEST_SKIP_PUBLIK === '1') return false;
  if (sessionExpired || signInOffline) return false;
  return true;
}
ipcMain.handle('chemez:request', async (event, command, payload) => {
  trusted(event);
  const [method, route] = resolveRoute(command,payload);
  await startupGate; // the app can be on screen before a returning person's session is restored
  if(!signedInNow()){
    const guest=trialEnabled();
    if(guest){
      if(command==='getConfig')return {config:{provider:'compatible',endpoint:'',model:'Free Trial'},has_key:true,ready:true,image_support:'supported',warning:''};
      if(command==='suggestQuestion')return {question:''};
      if(['saveConfig','saveVisionConfig','deleteKey','deleteVisionConfig','testConnection','testVisionConnection','loadModels'].includes(command))throw new Error('Sign in to connect your own AI service.');
      if(['listConversations','searchConversations','listDiagrams'].includes(command)&&!trialClient.started())return [];
      const empty=signedOutStudy(command);if(empty!==undefined)return empty;
    }else{
      if(['listConversations','searchConversations','listDiagrams'].includes(command))return [];
      const empty=signedOutStudy(command);if(empty!==undefined)return empty;
    }
  }
  const body = requestBody(command, payload);
  return (await callBackend(method, route, body)).json();
});
ipcMain.handle('chemez:chat', async (event,payload) => {
  trusted(event);
  const guestTrial = !signedInNow() && trialEnabled();
  if (!signedInNow() && !guestTrial) throw new Error('Sign in to ChemEZ first.');
  if (guestTrial && trialClient.left() <= 0) throw new Error(TRIAL_OVER_MESSAGE);
  if (activeRequest) throw new Error('An answer is already in progress.');
  if (payload?.command != null && !['versus','stepbystep','synthesis','practice','nomenclature','lab','calc','spectra'].includes(payload.command)) throw new Error('Invalid selected command.');
  if (payload?.response_style !== undefined && !['balanced','concise','mechanism'].includes(payload.response_style)) throw new Error('Invalid answer style.');
  if (payload?.level !== undefined && !['school','undergraduate','graduate'].includes(payload.level)) throw new Error('Invalid learner level.');
  if (!payload || typeof payload.text !== 'string' || (!payload.text.trim() && !payload.images?.length) || payload.text.length > 12000 || !Array.isArray(payload.images) || payload.images.length > 4 || payload.images.some(image=>!image||!['image/png','image/jpeg','image/webp'].includes(image.mime)||typeof image.data!=='string'||image.data.length>8_000_000)) throw new Error('Enter a question or attach up to four supported images.');
  const headersReady=timer('chat.headers'),firstEvent=timer('chat.first_event'),completed=timer('chat.complete');
  activeRequest = new AbortController();
  const send = value => { if (window && !window.isDestroyed()) window.webContents.send('chemez:event',value); };
  let hadError = false;
  let priorConfig = null;
  let shimConfigured = false;
  try {
    if (guestTrial) {
      const shim = await trialClient.ensureServer();
      const state = await (await callBackend('GET','/config',undefined,activeRequest.signal)).json().catch(() => null);
      if (state?.config && state.config.model !== 'Free Trial') priorConfig = state.config;
      await callBackend('PUT','/config',{
        provider:'compatible',
        endpoint:shim.endpoint,
        model:'Free Trial',
        api_key:shim.token,
      },activeRequest.signal);
      shimConfigured = true;
    }
    const response = await callBackend('POST','/chat',payload,activeRequest.signal);
    headersReady();
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk,{stream:true});
      if (buffer.length > 16_000_000) throw new Error('The answer diagram exceeded the display limit. Ask for fewer structures.');
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0,newline); buffer = buffer.slice(newline+1);
        if (line.trim()) {
          firstEvent();
          const parsed = JSON.parse(line);
          if (guestTrial && parsed?.type === 'start') trialClient.markStarted();
          if (parsed?.type === 'error') hadError = true;
          send(parsed);
        }
      }
    }
  } catch (error) {
    hadError = true;
    if (error.name !== 'AbortError') send({type:'error',message:error.message});
  } finally {
    const aborted = !!activeRequest?.signal?.aborted;
    if (guestTrial && shimConfigured) {
      await callBackend('DELETE','/credentials').catch(() => {});
      if (priorConfig) {
        await callBackend('PUT','/config',{
          provider:priorConfig.provider,
          endpoint:priorConfig.endpoint || '',
          model:priorConfig.model,
          ...(priorConfig.auth_mode ? {auth_mode:priorConfig.auth_mode} : {}),
          ...(Array.isArray(priorConfig.fallbacks) ? {fallbacks:priorConfig.fallbacks} : {}),
        }).catch(() => {});
      } else {
        await callBackend('PUT','/config',{provider:'gemini',endpoint:'',model:'gemini-3.5-flash-lite'}).catch(() => {});
      }
    }
    completed();
    activeRequest = null;
    send({type:'finished'});
    if (!hadError && !aborted && window && !window.isDestroyed() && (!window.isFocused() || !window.isVisible())) {
      try {
        if (Notification.isSupported()) {
          const note = new Notification({ title: 'ChemEZ', body: 'Your chemistry answer is ready.' });
          note.on('click', () => focusApp('show'));
          note.show();
        }
      } catch {}
    }
  }
});
// Links the app may open in the user's browser: email, and https on these sites only.
const LINK_HOSTS = ['github.com','linkedin.com','www.linkedin.com','scholar.google.com','openrouter.ai','build.nvidia.com','aistudio.google.com','platform.openai.com','console.anthropic.com','pubchem.ncbi.nlm.nih.gov'];
const releaseInfo=require('./release-info.cjs').createReleaseInfo({app,root});
const { getDeviceInfo } = require('./device-info.cjs');
const { limitPermissions } = require('./permissions.cjs');
ipcMain.handle('chemez:app-info',event=>{trusted(event);return releaseInfo.appInfo();});
ipcMain.handle('chemez:device-info',event=>{trusted(event);return getDeviceInfo();});
ipcMain.handle('chemez:credits',event=>{trusted(event);return releaseInfo.credits();});
ipcMain.handle('chemez:license',(event,id)=>{trusted(event);return releaseInfo.license(id);});
ipcMain.handle('chemez:credit-source',async(event,id)=>{trusted(event);return shell.openExternal(await releaseInfo.source(id));});
ipcMain.handle('chemez:updates',event=>{trusted(event);return releaseInfo.updates();});
const updater=require('./updater.cjs').createUpdater({app,shell,releaseInfo,send:value=>{if(window&&!window.isDestroyed())window.webContents.send('chemez:update',value);}});
ipcMain.handle('chemez:update-download',event=>{trusted(event);return updater.download();});
ipcMain.handle('chemez:update-install',event=>{trusted(event);updater.install();});
ipcMain.handle('chemez:open-reference', (event, url) => {
  trusted(event);
  if(typeof url!=='string'||url.length>2000)return false;
  try {
    const target=new URL(url),host=target.hostname;
    if(target.protocol!=='https:'||target.username||target.password||!host.includes('.')||/^[\d.:\[\]]+$/.test(host)||host.endsWith('.local')||host.endsWith('.localhost'))return false;
    return shell.openExternal(target.href).then(()=>true);
  } catch {return false;}
});
ipcMain.handle('chemez:open-link', (event, url) => {
  trusted(event);
  const target = new URL(String(url));
  if (target.protocol === 'mailto:' || (target.protocol === 'https:' && LINK_HOSTS.includes(target.hostname))) return shell.openExternal(target.href).then(() => true);
  return false;
});
// Sign in with OpenRouter (OAuth PKCE): the browser approves, a one-off localhost listener
// receives the code, and the key goes straight from OpenRouter into ChemEZ's key store.
ipcMain.handle('chemez:openrouter-signin', async event => {
  trusted(event);
  const returnStyles = await fs.readFile(path.join(root,'dist/auth/return.css'),'utf8');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('hex');
  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      response.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(`<!doctype html><title>${ok ? 'Signed In' : 'Sign-In Failed'} | ChemEZ</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>${returnStyles}</style><body><main><h1>${ok ? 'Signed In' : 'Sign-In Failed'}</h1><p>${ok ? 'You can close this tab and return to ChemEZ.' : 'Return to ChemEZ and try again.'}</p></main>`);
      clearTimeout(timer); server.close();
      ok ? resolve(url.searchParams.get('code')) : reject(new Error('OpenRouter sign-in was cancelled or did not match this request.'));
    });
    const timer = setTimeout(() => { server.close(); reject(new Error('OpenRouter sign-in timed out after 5 minutes.')); }, 300000);
    server.listen(0, '127.0.0.1', () => {
      const callback = `http://localhost:${server.address().port}/callback`;
      const auth = new URL('https://openrouter.ai/auth');
      auth.search = new URLSearchParams({callback_url:callback, code_challenge:challenge, code_challenge_method:'S256', state}).toString();
      shell.openExternal(auth.href).catch(reject);
    });
  });
  const exchange = await fetch('https://openrouter.ai/api/v1/auth/keys', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({code, code_verifier:verifier, code_challenge_method:'S256'})});
  const data = await exchange.json().catch(() => ({}));
  if (!exchange.ok || typeof data.key !== 'string') throw new Error('OpenRouter did not issue a key. Try signing in again.');
  await callBackend('PUT', '/config', {provider:'compatible', endpoint:'https://openrouter.ai/api/v1', model:'auto', api_key:data.key});
  return (await callBackend('GET', '/config')).json();
});
ipcMain.handle('chemez:cancel', event => { trusted(event); activeRequest?.abort(); });
ipcMain.handle('chemez:appearance', event => {trusted(event);return {reducedTransparency:nativeTheme.prefersReducedTransparency};});
ipcMain.handle('chemez:window', (event, action) => {
  trusted(event);
  if (!['minimize','toggle-maximize','toggle-fullscreen','close','repaint'].includes(action)) throw new Error('Invalid window action.');
  // The transparent window can keep stale pixels where content disappeared (e.g. the welcome
  // screen behind a new chat), especially with GPU compositing off; repaint the whole page.
  if (action === 'repaint') window.webContents.invalidate();
  else if (action === 'minimize') window.minimize();
  else if (action === 'toggle-fullscreen') window.setFullScreen(!window.isFullScreen());
  else if (action === 'toggle-maximize') { if(window.isFullScreen()) window.setFullScreen(false); else window.isMaximized() ? window.unmaximize() : window.maximize(); }
  else window.close();
  return true;
});
ipcMain.handle('chemez:pick-image', async event => {
  trusted(event);
  const result = await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'Images',extensions:['png','jpg','jpeg','webp']}]});
  if (result.canceled || !result.filePaths[0]) return null;
  const filePath = result.filePaths[0];
  const info = await fs.stat(filePath);
  if (info.size > 15 * 1024 * 1024) throw new Error('Choose an image smaller than 15 MB.');
  const prepared=timer('image.pick');
  const {imageDimensions} = await import('../core/shared/image-input.mjs');
  imageDimensions(await fs.readFile(filePath));
  let image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) throw new Error('That file is not a readable PNG, JPEG, or WebP image.');
  const size = image.getSize();
  if (Math.max(size.width,size.height) > 1600) image = image.resize(size.width >= size.height ? {width:1600} : {height:1600},{quality:'better'});
  const data = image.toPNG().toString('base64');
  if (data.length > 8_000_000) throw new Error('The processed image is too large. Try a smaller image.');
  prepared();
  return {name:path.basename(filePath),mime:'image/png',data,dataUrl:`data:image/png;base64,${data}`};
});
ipcMain.handle('chemez:save-image', async (event, payload) => {
  trusted(event);
  if (!payload || !['svg','png'].includes(payload.format) || typeof payload.data !== 'string' || payload.data.length > 12000000) throw new Error('Invalid image export.');
  const {canceled,filePath} = await dialog.showSaveDialog(window,{defaultPath:`chemez-diagram.${payload.format}`,filters:[{name:payload.format.toUpperCase(),extensions:[payload.format]}]});
  if (canceled || !filePath) return false;
  await fs.writeFile(filePath,payload.format === 'svg' ? payload.data : Buffer.from(payload.data,'base64'));
  return true;
});
ipcMain.handle('chemez:save-text', async (event, text) => {
  trusted(event);
  if (typeof text !== 'string' || text.length > 10_000_000) throw new Error('Invalid conversation export.');
  const {canceled,filePath} = await dialog.showSaveDialog(window,{defaultPath:'chemez-conversation.md',filters:[{name:'Markdown',extensions:['md']}]});
  if (canceled || !filePath) return false;
  await fs.writeFile(filePath,text,'utf8');
  return true;
});
let windowStateController;
let appTray;
function focusApp(mode) {
  if (!window || window.isDestroyed()) {
    createWindow();
    loadApp();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (mode === 'new-chat') window.webContents.send('chemez:shell-action', 'new-chat');
  else if (mode === 'quick-ask') window.webContents.send('chemez:shell-action', 'quick-ask');
}
ipcMain.handle('chemez:zoom', (event, action) => {
  trusted(event);
  if (!windowStateController) return 1;
  const current = windowStateController.getZoom();
  if (action === 'in') return windowStateController.setZoom(current + 0.1);
  if (action === 'out') return windowStateController.setZoom(current - 0.1);
  if (action === 'reset') return windowStateController.setZoom(1);
  return current;
});
// Dictation runs on this computer. Its files are downloaded only when the person asks for them (whisper.cjs).
const dictation = require('./whisper.cjs').createDictation({
  userData:app.getPath('userData'), resources:process.resourcesPath,
  send:value => { if (window && !window.isDestroyed()) window.webContents.send('chemez:dictation-state',value); }
});
ipcMain.handle('chemez:dictation', event => { trusted(event); return dictation.status(); });
ipcMain.handle('chemez:dictation-install', event => { trusted(event); return dictation.install(); });
ipcMain.handle('chemez:transcribe', async (event, wavBase64) => {
  trusted(event);
  const text = await dictation.transcribe(wavBase64);
  return { text };
});
function createWindow() {
  const area=screen.getPrimaryDisplay().workAreaSize;
  const stateFile=path.join(app.getPath('userData'),'window-state.json');
  const saved=readWindowState(stateFile,screen.getAllDisplays(),area);
  // Opaque theme-matched window shown cleanly on ready-to-show (avoids Intel-Mac WindowServer alpha blending overhead).
  window = new BrowserWindow({
    ...(saved.x!==undefined&&saved.y!==undefined?{x:saved.x,y:saved.y}:{}),
    width:saved.width,height:saved.height,minWidth:840,minHeight:620,
    show:false,transparent:false,backgroundColor:'#0c120f',
    frame:process.platform==='darwin',...(process.platform==='darwin'?{titleBarStyle:'hidden',trafficLightPosition:{x:20,y:20},zoomToPageWidth:false}:{}),
    title:'ChemEZ',
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}
  });
  limitPermissions(window.webContents.session, window.webContents);
  windowStateController = attachWindowState(window, stateFile, screen);
  windowStateController.initZoom(saved.zoom);
  window.webContents.on('did-finish-load', () => {
    if (window && !window.isDestroyed()) window.webContents.setZoomFactor(windowStateController.getZoom());
  });
  let revealed = false;
  const revealWindow = () => {
    if (revealed || !window || window.isDestroyed()) return;
    revealed = true;
    clearTimeout(revealTimer);
    if (saved.maximized) window.maximize();
    window.show?.();
  };
  const revealTimer = setTimeout(revealWindow, 1500);
  revealTimer.unref?.();
  window.once?.('ready-to-show', revealWindow);
  window.on?.('closed', () => clearTimeout(revealTimer));
  window.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  watchBackdrop(window, value => {if (!window.isDestroyed()) window.webContents.send('chemez:backdrop', value);});
  let lastRendererRecovery=0;
  window.webContents.on('render-process-gone',(_event,details)=>{
    if(stopping||details.reason==='clean-exit')return;
    activeRequest?.abort();
    if(Date.now()-lastRendererRecovery>60000){
      lastRendererRecovery=Date.now();
      setTimeout(()=>{if(window&&!window.isDestroyed())window.reload();},300);
    }else{
      dialog.showErrorBox('The chat view stopped','Your saved chats are safe. Reopen ChemEZ to reload the chat view.');
    }
  });
  window.webContents.on('will-navigate',(event,url) => {if (url !== window.webContents.getURL()) event.preventDefault();});
}
function loadApp() {
  if (dev) window.loadURL('http://127.0.0.1:5173'); else window.loadFile(path.join(root,'dist','index.html'));
}
function showApp() {
  if (appShown || !window || window.isDestroyed()) return;
  appShown = true;
  loadApp();
}
// Sign in with Publik: its screens are message boxes on the main window, and the sign-in is a modal child
// window with an in-memory session. The app's own screens load only after the gate.
function publikSignInWindow(parent, embedUrl) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({parent,modal:true,width:480,height:720,title:'Sign in with Publik',
      webPreferences:{partition:'publik-embed',sandbox:true,contextIsolation:true,nodeIntegration:false}});
    limitPermissions(win.webContents.session);
    let result='closed';
    const watch=(url)=>{
      if(result==='done'||!new URL(url).pathname.startsWith('/embed/done'))return;
      result='done';
      if(win.webContents.isLoading())win.webContents.once('did-finish-load',()=>win.close());else win.close();
    };
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',(event)=>{if(!/^(https?|about|blob|data):/.test(event.url))event.preventDefault();});
    win.webContents.on('did-navigate',(_event,url)=>watch(url));
    win.webContents.on('did-navigate-in-page',(_event,url,isMainFrame)=>{if(isMainFrame)watch(url);});
    win.on('closed',()=>resolve(result));
    void win.loadURL(embedUrl);
  });
}
const publikUI={
  show:async(s,signal)=>s.buttons[(await dialog.showMessageBox(window,{title:s.title,message:s.title,detail:[s.body,s.note].filter(Boolean).join('\n\n'),buttons:s.buttons.map(b=>b.label),noLink:true,signal})).response].action,
  signIn:(embedUrl)=>publikSignInWindow(window,embedUrl),
};
// Chosen from the sign-in screen, Publik can be cancelled, so the person can go back and pick another method.
const cancellablePublikUI={...publikUI,show:async(s,signal)=>{
  const buttons=[...s.buttons,{action:'cancel',label:'Cancel'}];
  const {response}=await dialog.showMessageBox(window,{title:s.title,message:s.title,detail:[s.body,s.note].filter(Boolean).join('\n\n'),buttons:buttons.map(b=>b.label),cancelId:buttons.length-1,noLink:true,signal});
  if(buttons[response].action==='cancel')throw Object.assign(new Error('Publik sign-in was cancelled.'),{code:'CANCELLED'});
  return buttons[response].action;
}};
// The way someone signs in decides their AI: Publik accounts use Publik, everyone else uses their own service.
async function matchServiceToSignIn(method) {
  const state=await (await callBackend('GET','/config')).json();
  const onPublik=isPublik(state.config?.endpoint);
  const onTrialShim=state.config?.model==='Free Trial';
  if(method!=='publik'){
    if(!onPublik&&!onTrialShim)return;
    await callBackend('DELETE','/credentials');
    await callBackend('PUT','/config',{provider:'gemini',endpoint:'',model:'gemini-3.5-flash-lite'});
    return;
  }
  publik.setChoice('publik');
  const provider=publik.resolveProvider(null);
  // Their chosen Publik model is kept.
  if(provider.kind!=='publik'||(onPublik&&(state.ready??state.has_key)))return;
  await callBackend('PUT','/config',{provider:'compatible',endpoint:provider.baseURL,model:publik.MODELS.balanced,api_key:provider.apiKey});
}
// Sign-in: the first screen offers Google (then the person's own key) or publik (then no key).
// Only the chosen method is kept on this computer; Google sign-in needs the ChemEZ account service (not set up yet).
const accountFile=()=>path.join(app.getPath('userData'),'account.json');
// Everything kept per person on this computer; the backend's one key store is switched between accounts.
const {createAccountData,isPublik}=require('./account-data.cjs');
const accountData=createAccountData({userData:app.getPath('userData'),callBackend:(...args)=>callBackend(...args)});
let accountSubject=null; // whose chats, profile and keys are in use
const readProfile=()=>accountData.readProfile(accountSubject);
function readAccount(){try{const value=JSON.parse(require('node:fs').readFileSync(accountFile(),'utf8'));return ['google','email','publik'].includes(value?.method)?value:null;}catch{return null;}}
function signedInNow(){
  if(process.env.CHEMEZ_TEST_SKIP_PUBLIK==='1'&&!process.env.CHEMEZ_TEST_SIGN_IN)return true;
  const method=readAccount()?.method;
  return method==='publik'||(!!method&&!!googleIdentity);
}
// Chats saved by versions without accounts move to the first account here, once its About You is accepted.
// They stay where they are if this fails, and the next sign-in or start tries again.
async function adoptEarlierChats(){await callBackend('POST','/history/adopt').catch(()=>{});}
// Calls are made one after another, so a token refresh can never re-open the chats of someone who just signed out.
let historySession={},historyTurn=Promise.resolve();
function setHistorySession(payload,current=()=>true){
  const turn=historyTurn.then(async()=>{
    for(let attempt=0;current();attempt++){
      try{
        await callBackend('POST','/history/session',payload);historySession=payload;
        if(payload.subject&&accountData.readProfile(payload.subject))await adoptEarlierChats();
        return;
      }
      // A stopped answer takes a moment to let go of the chat store.
      catch(error){if(attempt>=20||!/Finish the current answer/.test(String(error?.message)))throw error;await new Promise(r=>setTimeout(r,250));}
    }
  });
  historyTurn=turn.catch(()=>{});
  return turn;
}
async function writeAccount(value){await fs.writeFile(accountFile(),JSON.stringify(value));}
const GOOGLE_READY=true;
let googleIdentity;
const CLOUD_HISTORY_ENDPOINT='https://br-small-mode-bejjy4h3-chathistory.compute.c-9.us-east-2.aws.neon.tech';
function activeCloudToken(){
  if(googleIdentity?.token&&googleIdentity.expires>Date.now())return googleIdentity.token;
  if(readAccount()?.method==='publik'){const c=publik.readCredential();if(c?.key)return c.key;}
  return null;
}
async function pushProfileToCloud(profile){
  const tok=activeCloudToken();
  if(!tok)return;
  try{
    await fetch(CLOUD_HISTORY_ENDPOINT+'/profile',{
      method:'PUT',
      headers:{'Authorization':'Bearer '+tok,'Content-Type':'application/json','Cache-Control':'no-store'},
      body:JSON.stringify({...profile,...(googleIdentity?.email?{email:googleIdentity.email}:{})}),
      signal:AbortSignal.timeout(10000),
    });
  }catch{/* offline or function not redeployed yet; local profile remains saved */}
}
// A profile saved while offline, or before the backup could hold one, is sent once it is missing there.
const sharedProfiles=new Set();
async function shareSavedProfile(){
  const subject=accountSubject,profile=readProfile(),tok=activeCloudToken();
  if(!subject||!profile||!tok||sharedProfiles.has(subject))return;
  sharedProfiles.add(subject);
  try{
    const res=await fetch(CLOUD_HISTORY_ENDPOINT+'/profile',{headers:{'Authorization':'Bearer '+tok,'Cache-Control':'no-store'},signal:AbortSignal.timeout(8000)});
    if(res.status===404&&accountSubject===subject)await pushProfileToCloud(profile);
  }catch{sharedProfiles.delete(subject);}
}
async function pullProfileFromCloud(){
  const subject=accountSubject;
  if(!subject)return null;
  const tok=activeCloudToken();
  if(!tok)return null;
  try{
    const res=await fetch(CLOUD_HISTORY_ENDPOINT+'/profile',{
      headers:{'Authorization':'Bearer '+tok,'Cache-Control':'no-store'},
      signal:AbortSignal.timeout(8000),
    });
    if(!res.ok)return null;
    const p=await res.json();
    if(p&&typeof p.name==='string'&&Number.isInteger(p.birth_year)&&p.consent_version){
      if(accountSubject!==subject)return null;
      await accountData.writeProfile(subject,p);
      await adoptEarlierChats();
      return p;
    }
  }catch{}
  return null;
}
ipcMain.handle('chemez:profile-get', async (event) => {
  trusted(event);
  void shareSavedProfile();
  return readProfile() || await pullProfileFromCloud();
});
ipcMain.handle('chemez:profile-save', async (event, raw) => {
  trusted(event);
  const currentYear=new Date().getFullYear();
  const name=typeof raw?.name==='string'?raw.name.trim():'';
  const birthYear=Number(raw?.birth_year);
  const country=typeof raw?.country==='string'?raw.country.trim():'';
  const school=typeof raw?.school==='string'?raw.school.trim():'';
  const level=['school','undergraduate','graduate'].includes(raw?.level)?raw.level:null;
  const consentVersion=typeof raw?.consent_version==='string'?raw.consent_version.trim():'';
  const consentAt=typeof raw?.consent_at==='string'?raw.consent_at.trim():'';
  const updatesOptIn=!!raw?.updates_opt_in;
  if(!Number.isInteger(birthYear)||birthYear<1900||birthYear>currentYear){
    return {ok:false,message:`Enter a valid 4-digit birth year (1900–${currentYear}).`};
  }
  if(currentYear-birthYear<13){
    // Someone new: keep nothing of the sign-in either. An existing profile being edited is left as it was.
    if(accountSubject&&!readProfile()){
      const subject=accountSubject;
      const chats=await callBackend('GET','/conversations').then(r=>r.json()).catch(()=>null);
      await endSession();
      if(Array.isArray(chats)&&!chats.length)await accountData.removeAccount(subject).catch(()=>{});
      return {ok:false,blocked:true,signed_out:true,message:'ChemEZ is for ages 13 and older. Nothing has been saved.'};
    }
    return {ok:false,blocked:true,message:'ChemEZ is for ages 13 and older. Nothing has been saved.'};
  }
  if(!name||name.length>120)return {ok:false,message:'Enter your name to continue.'};
  if(!country||country.length>60)return {ok:false,message:'Choose your country.'};
  if(school.length>160)return {ok:false,message:'School name must be 160 characters or fewer.'};
  if(!level)return {ok:false,message:'Choose your study level.'};
  if(!consentVersion||!consentAt)return {ok:false,message:'Please agree to the Terms and Privacy Policy to continue.'};
  const profile={name,birth_year:birthYear,country,...(school?{school}:{}),level,consent_version:consentVersion,consent_at:consentAt,updates_opt_in:updatesOptIn};
  if(!accountSubject)return {ok:false,message:'Sign in again to save your profile.'};
  await accountData.writeProfile(accountSubject,profile);
  await adoptEarlierChats();
  void pushProfileToCloud(profile);
  return {ok:true};
});
const sessionFile=()=>path.join(app.getPath('userData'),'session.bin');
let sessionExpired=false;
// isEncryptionAvailable() answers whether the operating system offers a keychain, not whether this
// app can actually use it: a locked keychain, or one whose key changed since the session was
// written, still says yes. Encrypting a throwaway value and reading it back is the only honest
// answer, and it keeps the app from leaving behind a session file that can never be read.
let keychainWorks=null;
function keychainUsable(){
  if(keychainWorks!==null)return keychainWorks;
  try{keychainWorks=!!safeStorage?.isEncryptionAvailable?.()&&safeStorage.decryptString(safeStorage.encryptString('probe'))==='probe';}
  catch{keychainWorks=false;}
  return keychainWorks;
}
async function writeSession(identity){
  try{
    if(!identity||!keychainUsable())return;
    const encrypted=safeStorage.encryptString(JSON.stringify(identity));
    await fs.writeFile(sessionFile(),encrypted,{mode:0o600});
  }catch{/* session stays in memory only if OS keychain is unavailable */}
}
function readSession(){
  try{
    if(!keychainUsable())return null;
    const raw=require('node:fs').readFileSync(sessionFile());
    const data=JSON.parse(safeStorage.decryptString(raw));
    return data&&typeof data.subject==='string'&&typeof data.token==='string'&&Number.isFinite(data.expires)?data:null;
  }catch{return null;}
}
async function clearSession(){
  try{await fs.unlink(sessionFile());}catch{}
}
// Email sign-in gives the main process a session cookie, so its short-lived token can be renewed while the app is open.
// Google sign-in finishes in the browser, which keeps that cookie: those tokens cannot be renewed here, so the person
// is told. Chats keep saving to this account's local queue and upload after the next sign-in.
let refreshTimer,signInOffline=false;
function sessionEnded(){
  sessionExpired=true;
  if(window&&!window.isDestroyed())window.webContents.send('chemez:shell-action','session-expired');
}
function scheduleRefresh(delay){
  clearTimeout(refreshTimer);
  const identity=googleIdentity,current=()=>googleIdentity===identity;
  if(!identity)return;
  if(!identity.cookie){refreshTimer=setTimeout(()=>{if(current())sessionEnded();},Math.max(0,identity.expires-Date.now()));return;}
  refreshTimer=setTimeout(async()=>{
    try{
      const next={...identity,...await require('./google-auth.cjs').refreshSession(identity.cookie)};
      if(next.subject!==identity.subject)throw Object.assign(new Error('Your session changed.'),{code:'SESSION_ENDED'});
      await setHistorySession({subject:next.subject,token:next.token},current);
      if(!current())return;
      googleIdentity=next;await writeSession(next);scheduleRefresh();
    }catch(error){if(!current())return;if(error?.code==='SESSION_ENDED')sessionEnded();else scheduleRefresh(30000);}
  },delay??Math.max(5000,identity.expires-Date.now()-60000));
}
// Forget who is signed in on this computer. Their chats, profile and keys stay in their own folder.
async function endSession(){
  activeRequest?.abort();
  clearTimeout(refreshTimer);
  googleIdentity=undefined;accountSubject=null;sessionExpired=false;signInOffline=false;
  await clearSession();
  try{await fs.unlink(accountFile());}catch{}
  await setHistorySession({}).catch(()=>{});
}
ipcMain.handle('chemez:account', async (event) => {
  trusted(event);
  await startupGate;
  // Smoke suites use a throwaway profile and skip sign-in, as they skip the publik gate.
  if(process.env.CHEMEZ_TEST_SKIP_PUBLIK==='1'&&!process.env.CHEMEZ_TEST_SIGN_IN)return {method:'test',google_ready:GOOGLE_READY,profile_complete:true};
  const method=readAccount()?.method;
  const profile=readProfile();
  const expired=(method==='google'||method==='email')&&!(googleIdentity?.expires>Date.now())&&sessionExpired;
  const activeMethod=(method==='google'||method==='email')&&!(googleIdentity?.expires>Date.now())?null:method??null;
  const guestTrial=!activeMethod&&!expired&&!signInOffline&&trialEnabled()
    ?{left:trialClient.left(),started:trialClient.started()}
    :undefined;
  return {
    method:activeMethod,
    // Tells accounts apart for things kept on this computer, without revealing the account.
    account_key:activeMethod&&accountSubject?createHash('sha256').update('folders:'+accountSubject).digest('hex').slice(0,24):'',
    google_ready:GOOGLE_READY,
    profile_complete:!!profile,
    name:profile?.name||googleIdentity?.name,
    email:googleIdentity?.email,
    ...(expired?{expired:true}:{}),
    ...(signInOffline?{offline:true}:{}),
    ...(guestTrial?{trial:guestTrial}:{}),
  };
});
ipcMain.handle('chemez:sign-out', async (event) => {
  trusted(event);
  await endSession();
  return {ok:true};
});
ipcMain.handle('chemez:export-data', async (event) => {
  trusted(event);
  const chats=await (await callBackend('GET','/conversations')).json();
  const conversations=[];let skipped=0;
  for(const chat of chats){
    try{conversations.push({...chat,...await (await callBackend('GET','/conversations/'+chat.id)).json()});}catch{skipped++;}
  }
  let study;try{study=await (await callBackend('GET','/study/export')).json();}catch{/* reported below */}
  const payload={exported_at:new Date().toISOString(),account:{method:readAccount()?.method??null,email:googleIdentity?.email??null},profile:readProfile(),conversations,...(study?{study_data:study}:{study_data_not_included:true}),...(skipped?{conversations_not_included:skipped}:{})};
  const {canceled,filePath}=await dialog.showSaveDialog(window,{defaultPath:'chemez-data.json',filters:[{name:'JSON',extensions:['json']}]});
  if(canceled||!filePath)return {ok:false,canceled:true};
  await fs.writeFile(filePath,JSON.stringify(payload,null,2),'utf8');
  return {ok:true,skipped,...(study?{}:{study_missing:true})};
});
// Only 204 means everything went; 503 means some stored files are left and the same call can be made again.
async function deleteFromCloud(route,tok){
  const res=await fetch(CLOUD_HISTORY_ENDPOINT+route,{method:'DELETE',headers:{'Authorization':'Bearer '+tok,'Cache-Control':'no-store'},signal:AbortSignal.timeout(30000)});
  if(res.status!==204)throw new Error(res.status===401?'Your sign-in was not accepted. Sign in again, then retry.':res.status===503?'The server could not finish deleting. Wait a moment, then try again.':`The server could not do this (${res.status}). Try again later.`);
}
const deletionError=error=>/^(?:Your sign-in|The server)/.test(error?.message||'')?error.message:'Check your connection and try again.';
ipcMain.handle('chemez:delete-all-chats', async (event) => {
  trusted(event);
  activeRequest?.abort();
  const tok=activeCloudToken();
  if(accountSubject&&!tok)return {ok:false,message:'Your sign-in has expired. Sign in again, then delete your chats. Nothing was deleted.'};
  let conversations,failed=0;
  try{conversations=await (await callBackend('GET','/conversations')).json();}catch{return {ok:false,message:'Your chats could not be read. Nothing was deleted. Try again.'};}
  for(const c of conversations){
    for(let attempt=0;;attempt++){
      try{await callBackend('DELETE',`/conversations/${c.id}`);break;}
      catch(error){if(attempt<20&&/Stop the current answer/.test(String(error?.message))){await new Promise(r=>setTimeout(r,250));continue;}failed++;break;}
    }
  }
  if(tok)try{await deleteFromCloud('/chats',tok);}catch(error){return {ok:false,message:'The online copies of your chats could not all be deleted. '+deletionError(error)};}
  return failed?{ok:false,message:`${failed} ${failed===1?'chat':'chats'} could not be deleted. Try again.`}:{ok:true};
});
ipcMain.handle('chemez:delete-account', async (event, confirmText) => {
  trusted(event);
  if(confirmText!=='DELETE')return {ok:false,message:'Type DELETE to confirm account deletion.'};
  const tok=activeCloudToken(),subject=accountSubject,session=historySession;
  if(!tok||!subject)return {ok:false,message:'Your sign-in has expired. Sign in again, then delete your account. Nothing was deleted.'};
  activeRequest?.abort();
  try{
    // Stop syncing first, so a queued upload cannot put a chat back after the deletion.
    await setHistorySession({});
    await deleteFromCloud('/account',tok);
  }catch(error){
    await setHistorySession(session).catch(()=>{});
    return {ok:false,message:'Your account was not completely deleted. Everything on this computer was kept. '+deletionError(error)};
  }
  let message;
  try{await accountData.removeAccount(subject);}catch{message='Your online data was deleted, but some files on this computer could not be removed.';}
  await fs.rm(path.join(app.getPath('userData'),'profile.json'),{force:true}).catch(()=>{}); // written by earlier test builds
  await endSession();
  return {ok:true,...(message?{message}:{})};
});
function publikHistorySession(result){
  const key=result?.key;
  if(typeof key!=='string'||!key.startsWith('pk_'))return null;
  const handle=typeof result?.wallet?.account?.handle==='string'&&result.wallet.account.handle.trim()?result.wallet.account.handle.trim().toLowerCase():null;
  const keyHash=createHash('sha256').update(key).digest('hex');
  const id=createHash('sha256').update(handle?'handle:'+handle:'key:'+keyHash).digest('hex').slice(0,32);
  return {subject:'publik-'+id,token:key};
}
ipcMain.handle('chemez:auth-reset-password', async (event, email) => {
  trusted(event);
  try{return await require('./google-auth.cjs').requestPasswordReset(email);}
  catch(e){return {ok:false,message:e?.message||'Could not send reset email.'};}
});
ipcMain.handle('chemez:auth-verify-email', async (event, email) => {
  trusted(event);
  try{return await require('./google-auth.cjs').sendVerificationEmail(email);}
  catch(e){return {ok:false,message:e?.message||'Could not send confirmation email.'};}
});
let signInAttempt;
ipcMain.handle('chemez:sign-in-cancel', event => {trusted(event);signInAttempt?.abort();});
ipcMain.handle('chemez:sign-in', async (event, method, credentials) => {
  trusted(event);
  signInAttempt?.abort();
  const attempt=signInAttempt=new AbortController();
  let identity,historyPayload={};
  try{
    const auth=require('./google-auth.cjs');
    if(method==='google')identity=await auth.googleSignIn(url=>shell.openExternal(url),'google',attempt.signal);
    else if(method==='email'){
      identity=credentials&&typeof credentials==='object'
        ?await auth.emailSignIn({email:credentials.email,password:credentials.password,mode:credentials.mode==='signup'?'signup':'login'})
        :await auth.googleSignIn(url=>shell.openExternal(url),'email',attempt.signal);
    }else if(method==='publik')historyPayload=publikHistorySession(await publik.ensureSignedIn(cancellablePublikUI))||{};
    else return {ok:false,message:'Unknown sign-in method.'};
    if(attempt.signal.aborted)return {ok:false,code:'CANCELLED',message:'Sign-in was cancelled.'};
    if(identity)historyPayload={subject:identity.subject,token:identity.token};
  }catch(e){
    const offline=e?.message==='fetch failed'||e?.name==='TimeoutError';
    return {ok:false,...(typeof e?.code==='string'?{code:e.code}:{}),message:offline?'ChemEZ needs internet to sign in. Check your connection and try again.':e?.message||'Sign-in did not finish. Try again.'};
  }
  // If the new account cannot be opened, the previous one gets its keys and backup back (reopenAccount).
  const previous=historySession;
  try{
    // The engine may still be downloading: Cancel, or choosing another method, ends the wait.
    try{await orAborted(backendReady,attempt.signal);}
    catch(e){if(attempt.signal.aborted)return {ok:false,code:'CANCELLED',message:'Sign-in was cancelled.'};throw e;}
    activeRequest?.abort();
    // The backend's one key store changes hands while no other account's backup is open, so clearing one
    // person's keys never deletes them from their backup and they are never sent to the next person's.
    let switched=false;
    if(historyPayload.subject){
      if(previous.subject&&previous.subject!==historyPayload.subject)await setHistorySession({});
      switched=true;
    }
    try{
      if(switched)await accountData.switchKeys(historyPayload.subject);
      await setHistorySession(historyPayload);
    }catch(e){if(switched)await reopenAccount(previous);throw e;}
  }catch(e){return {ok:false,message:e?.message||'Sign-in did not finish. Try again.'};}
  try{
    clearTimeout(refreshTimer);
    googleIdentity=identity;accountSubject=historyPayload.subject||null;sessionExpired=false;signInOffline=false;
    await matchServiceToSignIn(method);
    if(identity)await writeSession(identity);else await clearSession();
    await writeAccount({method,subject:accountSubject});
    scheduleRefresh();
    return {ok:true,config:await (await callBackend('GET','/config')).json()};
  }catch{
    // Half-switched is not signed in: never leave one person's keys with another's chats.
    await endSession();
    return {ok:false,signed_out:true,message:'Sign-in did not finish. Try again.'};
  }
});
// A sign-in that did not finish: give the earlier account back its keys and backup, or sign out if that fails too.
async function reopenAccount(previous){
  try{
    if(previous.subject){await accountData.switchKeys(previous.subject);await setHistorySession(previous);}
  }catch{await endSession();}
}
// Returning Google and email users: use the saved session, renewing it first when it has run out.
async function restoreSession(){
  let identity=readSession();
  if(!identity){sessionExpired=true;return;}
  if(identity.expires<=Date.now()+60000&&identity.cookie){
    try{
      const next=await require('./google-auth.cjs').refreshSession(identity.cookie);
      if(next.subject!==identity.subject){sessionExpired=true;return clearSession();}
      identity={...identity,...next};await writeSession(identity);
    }catch(error){if(error?.code!=='SESSION_ENDED'){signInOffline=true;return;}}
  }
  if(identity.expires<=Date.now()){sessionExpired=true;return clearSession();}
  try{
    // Keys first, so the account's backup only ever sees that account's keys.
    await accountData.switchKeys(identity.subject);
    await setHistorySession({subject:identity.subject,token:identity.token});
    await matchServiceToSignIn('google');
    googleIdentity=identity;accountSubject=identity.subject;
    scheduleRefresh();
  }catch{sessionExpired=true;}
}
// Report a Bug: the page's button, the Help and Dock menus on Mac, and the taskbar and tray menus on Windows.
if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') app.setAppUserModelId('org.chemez.desktop');
setupReport({
  slug: publik.APP_SLUG, app: 'ChemEZ', url: `${new URL(publik.DEFAULT_BASE_URL).origin}/api/report`,
  // Only someone signed in with Publik has their key sent along, so Publik can answer them.
  key: () => readAccount()?.method === 'publik' ? publik.readCredential()?.key : null,
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',() => {if(window){window.restore();window.focus();}});
  app.whenReady().then(() => {
    nativeTheme.themeSource='dark';
    trialClient=createTrialClient({userData:app.getPath('userData'),baseUrl:process.env.CHEMEZ_TRIAL_URL});
    // Paint the lightweight shell immediately while Python, auth and cloud wiring run asynchronously.
    backendReady=startBackend();
    createWindow();
    showApp();
    // Test harnesses (smoke suites with a throwaway profile) skip the gate; installed copies never set this.
    // Returning publik users are checked at start (their sign-in can lapse); everyone else meets the sign-in screen or restores their safeStorage session.
    const savedMethod=readAccount()?.method;
    const skipGate=process.env.CHEMEZ_TEST_SKIP_PUBLIK==='1'&&!process.env.PUBLIK_SELF_TEST;
    // Without an engine yet, wait for the engine before restoring the session; requests await startupGate.
    const engineReady=engine.state().state==='ready';
    let gate=engineReady?Promise.resolve():backendReady;
    if(!skipGate&&savedMethod==='publik'){
      gate=gate.then(()=>publik.ensureSignedIn(publikUI)).then(async publikSession=>{
        const session=publikHistorySession(publikSession);
        if(session){await accountData.switchKeys(session.subject);await setHistorySession(session);accountSubject=session.subject;}
        await matchServiceToSignIn('publik');
      }).catch(()=>{});
    }else if(!skipGate&&(savedMethod==='google'||savedMethod==='email'))gate=gate.then(restoreSession);
    else gate=Promise.resolve();
    // Sync remote profile asynchronously behind the painted shell without blocking first paint.
    gate=gate.then(async()=>{if(accountSubject&&!readProfile())await pullProfileFromCloud();}).catch(()=>{});
    startupGate=gate;
    gate.then(()=>{
      if(accountSubject&&window&&!window.isDestroyed())window.webContents.send('chemez:history-changed');
    });
    updater.start();
    appTray = createAppTray({
      Tray, Menu, nativeImage, root,
      onShow: () => focusApp('show'),
      onNewChat: () => focusApp('new-chat'),
      onQuickAsk: () => focusApp('quick-ask'),
      onReport: openReport,
      onQuit: () => app.quit(),
    });
    try { globalShortcut.register('CommandOrControl+Shift+Space', () => focusApp('quick-ask')); } catch {}
    backendReady.catch(error=>{if(!stopping){dialog.showErrorBox('ChemEZ could not start',error.message);app.quit();}});
    app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0){createWindow();loadApp();}});
  }).catch(error=>{dialog.showErrorBox('ChemEZ could not start',error.message);app.quit();});
  app.on('will-quit',() => {try{globalShortcut.unregisterAll();}catch{}});
  app.on('window-all-closed',() => app.quit());
  app.on('before-quit',() => {stopping=true;trialClient?.dispose();engine.dispose();dictation.dispose();activeRequest?.abort();child?.kill();if(appTray){appTray.destroy();appTray=null;}});
}
