const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('chemez', {
  platform: process.platform,
  account: () => ipcRenderer.invoke('chemez:account'),
  signIn: (method, credentials) => ipcRenderer.invoke('chemez:sign-in', method, credentials),
  cancelSignIn: () => ipcRenderer.invoke('chemez:sign-in-cancel'),
  resetPassword: email => ipcRenderer.invoke('chemez:auth-reset-password', email),
  sendVerificationEmail: email => ipcRenderer.invoke('chemez:auth-verify-email', email),
  signOut: () => ipcRenderer.invoke('chemez:sign-out'),
  exportData: () => ipcRenderer.invoke('chemez:export-data'),
  deleteAllChats: () => ipcRenderer.invoke('chemez:delete-all-chats'),
  deleteAccount: confirmText => ipcRenderer.invoke('chemez:delete-account', confirmText),
  getProfile: () => ipcRenderer.invoke('chemez:profile-get'),
  saveProfile: profile => ipcRenderer.invoke('chemez:profile-save', profile),
  publikPlan: () => ipcRenderer.invoke('chemez:publik-plan'),
  publikStatus: () => ipcRenderer.invoke('chemez:publik-status'),
  publikUse: (use) => ipcRenderer.invoke('chemez:publik-use', !!use),
  appInfo: () => ipcRenderer.invoke('chemez:app-info'),
  deviceInfo: () => ipcRenderer.invoke('chemez:device-info'),
  credits: () => ipcRenderer.invoke('chemez:credits'),
  license: id => ipcRenderer.invoke('chemez:license',id),
  openCreditSource: id => ipcRenderer.invoke('chemez:credit-source',id),
  checkUpdates: () => ipcRenderer.invoke('chemez:updates'),
  downloadUpdate: () => ipcRenderer.invoke('chemez:update-download'),
  installUpdate: () => ipcRenderer.invoke('chemez:update-install'),
  onUpdate: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chemez:update', listener);
    return () => ipcRenderer.removeListener('chemez:update', listener);
  },
  engine: () => ipcRenderer.invoke('chemez:engine'),
  engineRetry: () => ipcRenderer.invoke('chemez:engine-retry'),
  onEngine: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chemez:engine-state', listener);
    return () => ipcRenderer.removeListener('chemez:engine-state', listener);
  },
  request: (command, payload) => ipcRenderer.invoke('chemez:request', command, payload),
  chat: (payload) => ipcRenderer.invoke('chemez:chat', payload),
  cancel: () => ipcRenderer.invoke('chemez:cancel'),
  appearance: () => ipcRenderer.invoke('chemez:appearance'),
  windowAction: action => ipcRenderer.invoke('chemez:window', action),
  zoom: action => ipcRenderer.invoke('chemez:zoom', action),
  dictation: () => ipcRenderer.invoke('chemez:dictation'),
  installDictation: () => ipcRenderer.invoke('chemez:dictation-install'),
  onDictation: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chemez:dictation-state', listener);
    return () => ipcRenderer.removeListener('chemez:dictation-state', listener);
  },
  transcribe: wavBase64 => ipcRenderer.invoke('chemez:transcribe', wavBase64),
  onShellAction: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chemez:shell-action', listener);
    return () => ipcRenderer.removeListener('chemez:shell-action', listener);
  },
  onHistoryChanged: listener => {const handler=()=>listener();ipcRenderer.on('chemez:history-changed',handler);return ()=>ipcRenderer.removeListener('chemez:history-changed',handler);},
  pickImage: () => ipcRenderer.invoke('chemez:pick-image'),
  saveImage: (payload) => ipcRenderer.invoke('chemez:save-image', payload),
  saveText: text => ipcRenderer.invoke('chemez:save-text', text),
  openReference: url => ipcRenderer.invoke('chemez:open-reference', url),
  openLink: url => ipcRenderer.invoke('chemez:open-link', url),
  signInOpenRouter: () => ipcRenderer.invoke('chemez:openrouter-signin'),
  onBackdrop: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chemez:backdrop', listener);
    return () => ipcRenderer.removeListener('chemez:backdrop', listener);
  },
  onEvent: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chemez:event', listener);
    return () => ipcRenderer.removeListener('chemez:event', listener);
  }
});
// Publik's Report a Bug page (core/ui/src/publik-report.js).
contextBridge.exposeInMainWorld('publikReportBridge', {
  info: ipcRenderer.sendSync('publik-report:info'),
  send: report => ipcRenderer.invoke('publik-report:send', report),
  keep: draft => ipcRenderer.send('publik-report:draft', draft),
  onOpen: open => { ipcRenderer.on('publik-report:open', () => open()); ipcRenderer.send('publik-report:ready'); },
});
