// Electron allows every permission request unless told otherwise. ChemEZ's own page may copy text and use the
// microphone for dictation; everything else, and every other web page, is refused.
function allowed(permission,details={}){
 if(permission==='clipboard-sanitized-write')return true;
 if(permission!=='media')return false;
 // A request lists mediaTypes; a check names one mediaType.
 const types=details.mediaTypes||(details.mediaType?[details.mediaType]:[]);
 return types.length>0&&types.every(type=>type==='audio');
}
/** `own` is the app's window contents. Leave it out to refuse everything, as for remote sign-in pages. */
function limitPermissions(session,own){
 session.setPermissionRequestHandler((contents,permission,callback,details)=>callback(!!own&&contents===own&&details?.isMainFrame!==false&&allowed(permission,details)));
 session.setPermissionCheckHandler((contents,permission,_origin,details)=>!!own&&contents===own&&details?.isMainFrame!==false&&allowed(permission,details));
}
module.exports={limitPermissions};
