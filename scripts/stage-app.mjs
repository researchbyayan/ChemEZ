import {cp,mkdir,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {root} from './python-path.mjs';
// Main-process packages the app needs at run time; each is copied with its dependency tree.
const RUNTIME=['electron-updater'];
// The edition is fixed into the staged package.json, so an installed copy never depends on its environment.
const edition=process.env.CHEMEZ_EDITION||'standard';
if(!['standard','publik'].includes(edition))throw new Error('Unknown ChemEZ edition: '+edition);
const stage=path.join(root,'build/desktop-app');await rm(stage,{recursive:true,force:true});await mkdir(stage,{recursive:true});
await cp(path.join(root,'dist'),path.join(stage,'dist'),{recursive:true});
for(const dir of ['desktop','core/shared']){
 await mkdir(path.join(stage,dir),{recursive:true});
 for(const file of await readdir(path.join(root,dir))){if(/\.(test|spec)\./.test(file)||!(/\.(cjs|mjs)$/.test(file)))continue;
  const text=await readFile(path.join(root,dir,file),'utf8');
  for(const match of text.matchAll(/require\(['"]([^'"]+)['"]\)/g))if(!match[1].startsWith('.')&&!match[1].startsWith('node:')&&match[1]!=='electron'&&!RUNTIME.includes(match[1]))throw new Error('Register the main-process runtime dependency before staging: '+match[1]);
  await cp(path.join(root,dir,file),path.join(stage,dir,file));
 }
}
const pkg=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
const copied=new Set();
async function copyPackage(name){
 if(copied.has(name))return;copied.add(name);
 const from=path.join(root,'node_modules',name);
 await cp(from,path.join(stage,'node_modules',name),{recursive:true});
 const meta=JSON.parse(await readFile(path.join(from,'package.json'),'utf8'));
 for(const dep of Object.keys(meta.dependencies||{}))await copyPackage(dep);
}
for(const name of RUNTIME)await copyPackage(name);
await writeFile(path.join(stage,'package.json'),JSON.stringify({name:pkg.name,version:pkg.version,description:pkg.description,author:pkg.author,license:pkg.license,main:pkg.main,chemezEdition:edition,private:true,dependencies:Object.fromEntries(RUNTIME.map(name=>[name,pkg.dependencies[name]]))},null,2));
// Edition-only files (the publik app token) are copied as they are, never read or printed here.
const editionConfig=JSON.parse(await readFile(path.join(root,'editions',edition,'edition.json'),'utf8'));
for(const file of editionConfig.files)if(existsSync(path.join(root,file)))await cp(path.join(root,file),path.join(stage,file));
console.log('Staged '+edition+' desktop app without duplicate browser node_modules.');
