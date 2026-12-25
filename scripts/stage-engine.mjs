// Fills build/engine, which electron-builder copies to resources/backend.
//   CHEMEZ_ENGINE_REPO unset:       the whole engine, bundled in the installer.
//   CHEMEZ_ENGINE_REPO=owner/name:  only engine.json; the engine goes to build/engine-archive for upload-engine.py.
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants,createWriteStream,existsSync} from 'node:fs';
import {cp,lstat,lutimes,mkdir,readdir,rename,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';
import {checkDescriptor,checkRepo,engineBinary,engineTarget,engineURL} from './engine-mode.mjs';
import {root} from './python-path.mjs';

const source=path.join(root,'backend-dist/chemez-backend');
const stage=path.join(root,'build/engine'),archives=path.join(root,'build/engine-archive');
const repo=process.env.CHEMEZ_ENGINE_REPO?checkRepo(process.env.CHEMEZ_ENGINE_REPO):'';

// Symlinks stay exactly as PyInstaller wrote them; copy-on-write is used where the disk supports it.
const copyEngine=to=>cp(source,to,{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});

// Every path below folder, parents before children, in an order that does not depend on the machine.
async function walk(folder,prefix=''){
  const found=[];
  for(const name of (await readdir(path.join(folder,prefix))).sort()){
    const relative=prefix?prefix+'/'+name:name,info=await lstat(path.join(folder,relative));
    found.push({relative,info});
    if(info.isDirectory())found.push(...await walk(folder,relative));
  }
  return found;
}

function tarCommand(){
  // Git for Windows puts a GNU tar on PATH that reads "C:" as a host name; use the one in Windows.
  const tar=process.platform==='win32'?path.join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'):'tar';
  const version=spawnSync(tar,['--version'],{encoding:'utf8'});
  if(version.status!==0)throw new Error('The system tar command is not available.');
  const owner=/bsdtar/i.test(version.stdout)
    ?['--uid','0','--gid','0','--no-xattrs','--no-acls','--no-fflags',...(process.platform==='darwin'?['--no-mac-metadata']:[])]
    :['--owner=0','--group=0'];
  return {tar,args:['-c','--format=ustar','--numeric-owner',...owner,'--no-recursion','--null']};
}

async function createArchive(target){
  const folder=path.join(archives,target),copy=path.join(folder,'stage'),list=path.join(folder,'files.txt'),partial=path.join(folder,'partial.tar.gz');
  await mkdir(folder,{recursive:true});
  try{
    await copyEngine(copy);
    const entries=await walk(copy);
    // One fixed date for every entry. Children first, so a folder's date is set last.
    const date=new Date('2020-01-01T00:00:00Z');
    for(const {relative} of [...entries].reverse())await lutimes(path.join(copy,relative),date,date);
    await writeFile(list,entries.map(entry=>entry.relative+'\0').join(''));
    const {tar,args}=tarCommand();
    // Relative paths only, so no tar can mistake a Windows drive letter for something else.
    const child=spawn(tar,[...args,'-T','../files.txt','-f','-'],{cwd:copy,env:{...process.env,COPYFILE_DISABLE:'1'},stdio:['ignore','pipe','inherit']});
    const finished=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error('tar failed with code '+code)));});
    const hash=createHash('sha256');let size=0;
    const measure=new Transform({transform(chunk,_encoding,done){hash.update(chunk);size+=chunk.length;done(null,chunk);}});
    // Node's gzip header has no file name and a zero timestamp.
    await Promise.all([finished,pipeline(child.stdout,createGzip({level:9}),measure,createWriteStream(partial))]);
    const sha256=hash.digest('hex');
    await rename(partial,path.join(folder,sha256+'.tar.gz'));
    return {sha256,size,unpacked:entries.reduce((total,{info})=>total+(info.isFile()?info.size:0),0)};
  }finally{
    for(const temporary of [copy,list,partial])await rm(temporary,{recursive:true,force:true});
  }
}

if(!existsSync(path.join(source,engineBinary)))throw new Error('Build the engine first: npm run bundle:backend');
// Never leave files from the other mode or an earlier engine behind.
await rm(stage,{recursive:true,force:true});await rm(archives,{recursive:true,force:true});
if(repo){
  const target=engineTarget(),{sha256,size,unpacked}=await createArchive(target);
  const engine=checkDescriptor({version:1,target,url:engineURL(repo,target,sha256),sha256,size,unpacked});
  await mkdir(stage,{recursive:true});await writeFile(path.join(stage,'engine.json'),JSON.stringify(engine,null,2)+'\n');
  console.log(`Engine staged for download: ${target}, ${(size/1048576).toFixed(1)} MiB archive, ${(unpacked/1048576).toFixed(1)} MiB unpacked, sha256 ${sha256}.`);
}else{
  await mkdir(path.dirname(stage),{recursive:true});await copyEngine(stage);
  console.log('Engine staged inside the app (bundled mode).');
}
