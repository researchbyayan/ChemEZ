// Packages one edition: node scripts/package.mjs [--edition standard|publik] [--dir] [electron-builder options…]
// The edition's editions/<name>/edition.json sets the app ID, name and file names on top of package.json's "build".
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {root} from './python-path.mjs';
const args=process.argv.slice(2);
const at=args.indexOf('--edition');
const edition=at>=0?args.splice(at,2)[1]:process.env.CHEMEZ_EDITION||'standard';
const config=JSON.parse(readFileSync(path.join(root,'editions',edition,'edition.json'),'utf8'));
const env={...process.env,CHEMEZ_EDITION:edition};
const npm=process.platform==='win32'?'npm.cmd':'npm';
for(const step of ['setup:runtime','build','bundle:backend','stage:app']){
  const result=spawnSync(npm,['run',step],{cwd:root,stdio:'inherit',env,shell:process.platform==='win32'});
  if(result.status!==0)process.exit(result.status||1);
}
const base=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).build;
const merged={...base,appId:config.appId,productName:config.productName,artifactName:`${config.artifactPrefix}-\${version}-\${os}-\${arch}.\${ext}`};
mkdirSync(path.join(root,'build'),{recursive:true});
const file=path.join(root,'build',`electron-builder.${edition}.json`);
writeFileSync(file,JSON.stringify(merged,null,2));
const builder=path.join(root,'node_modules','electron-builder','cli.js');
const result=spawnSync(process.execPath,[builder,'--config',file,'--publish','never',...args],{cwd:root,stdio:'inherit',env});
process.exit(result.status??1);
