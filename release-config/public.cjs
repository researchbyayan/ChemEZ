const base=require('../package.json').build;
// Linux candidates carry a detached OpenPGP signature written by scripts/sign-linux.mjs instead
// of an operating system signature, so electron-builder's signing gate covers mac and Windows.
module.exports={...base,forceCodeSigning:process.platform!=='linux',dmg:{...base.dmg,sign:true},mac:{...base.mac,notarize:true},
 linux:{...base.linux,target:[{target:'AppImage',arch:['x64']}]}};
