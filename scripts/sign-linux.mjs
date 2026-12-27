// Linux has no operating system code signing: an AppImage is just a file, and Gatekeeper and
// Authenticode have no counterpart. What a Linux user can check is a detached OpenPGP signature,
// so every Linux candidate is signed here with the project key and verified again by
// release-gate.mjs before the draft is assembled. The public key travels with the release.
import {spawnSync} from 'node:child_process';
import {readdir,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
if(process.platform!=='linux')process.exit(0);
const key=process.env.LINUX_GPG_PRIVATE_KEY,passphrase=process.env.LINUX_GPG_PASSPHRASE;
if(!key||!passphrase)throw new Error('Missing Linux signing credential: set LINUX_GPG_PRIVATE_KEY and LINUX_GPG_PASSPHRASE.');
const home=await mkdtemp(path.join(os.tmpdir(),'chemez-signing-'));
// Everything secret reaches gpg on standard input. Nothing is written to a file in the workspace
// and nothing appears on a command line, where another process could read it from the process list.
const gpg=(args,input)=>spawnSync('gpg',['--batch','--yes','--homedir',home,...args],{input,encoding:'utf8'});
const locked=args=>gpg(['--pinentry-mode','loopback','--passphrase-fd','0',...args],passphrase+'\n');
const report={platform:'linux',arch:process.arch,signed:[]};
try{
 if(gpg(['--import'],Buffer.from(key,'base64')).status!==0)throw new Error('The Linux signing key could not be imported. It must be an armoured secret key, base64 encoded.');
 const listed=gpg(['--list-secret-keys','--with-colons']);
 const fingerprint=listed.stdout.split('\n').find(line=>line.startsWith('fpr:'))?.split(':')[9];
 if(!fingerprint)throw new Error('The imported Linux signing key has no secret part.');
 report.fingerprint=fingerprint;
 const images=(await readdir('release')).filter(name=>name.endsWith('.AppImage'));
 if(!images.length)throw new Error('No AppImage to sign.');
 for(const name of images){
  const file=path.resolve('release',name);
  if(locked(['--local-user',fingerprint,'--armor','--detach-sign','--output',file+'.asc',file]).status!==0)throw new Error('Signing failed: '+name);
  if(gpg(['--verify',file+'.asc',file]).status!==0)throw new Error('The signature just written does not verify: '+name);
  report.signed.push(name+'.asc');
 }
 const exported=gpg(['--armor','--export',fingerprint]);
 if(exported.status!==0||!exported.stdout.includes('BEGIN PGP PUBLIC KEY'))throw new Error('The public half of the signing key could not be exported.');
 await writeFile(path.resolve('release','ChemEZ-signing-key.asc'),exported.stdout);
}finally{
 await mkdir('test-results/release',{recursive:true});
 await writeFile('test-results/release/linux-signature.json',JSON.stringify(report,null,2));
 await rm(home,{recursive:true,force:true});
}
console.log(`Signed ${report.signed.length} Linux candidate(s) with ${report.fingerprint}.`);
