// Local-only speed smoke: isolated profile, synthetic image, loopback mock provider, no real API keys.
import {_electron as electron,expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {root} from './python-path.mjs';
const profile=await mkdtemp(path.join(os.tmpdir(),'ChemEZ speed smoke '));
const stages=[];let sawWebP=false,desktop,vite;
const server=createServer((request,response)=>{
  let text='';request.on('data',chunk=>text+=chunk);request.on('end',()=>{
    const body=JSON.parse(text||'{}');
    for(const message of body.messages||[])if(Array.isArray(message.content))for(const part of message.content)if(part.image_url?.url?.startsWith('data:image/webp;base64,'))sawWebP=true;
    const answer={visual:false,blocks:[{type:'markdown',text:'The supplied image contains a chemistry question.'}]};
    response.writeHead(200,{'Content-Type':'text/event-stream'});response.end('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(answer)}}]})+'\n\ndata: [DONE]\n\n');
  });
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const endpoint=`http://127.0.0.1:${server.address().port}/v1`;
try{
  try{await fetch('http://127.0.0.1:5173');}catch{
    vite=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1'],{cwd:root,stdio:'ignore'});
    let ready=false;
    for(let i=0;i<100;i++){try{await fetch('http://127.0.0.1:5173');ready=true;break;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
    if(!ready)throw new Error('Local UI server did not start.');
  }
  desktop=await electron.launch({args:[path.join(root,'desktop/main.cjs')],env:{...process.env,CHEMEZ_DEV:'1',CHEMEZ_PROFILE:profile,CHEMEZ_TEST_SKIP_PUBLIK:'1',CHEMEZ_PERF:'1'}});
  let buffer='';desktop.process().stdout.on('data',chunk=>{buffer+=chunk;let at;while((at=buffer.indexOf('\n'))!==-1){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);try{const value=JSON.parse(line);if(value.type==='timing')stages.push(value);}catch{}}});
  const page=await desktop.firstWindow();await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(()=>!!window.chemez);
  await page.evaluate(async endpoint=>{await window.chemez.request('saveConfig',{provider:'compatible',model:'vision-test',endpoint,auth_mode:'none'});},endpoint);
  const events=await page.evaluate(async()=>{
    const modulePath='/src/prepareImage.ts';const {prepareImage}=await import(/* @vite-ignore */ modulePath);
    const canvas=document.createElement('canvas');canvas.width=700;canvas.height=400;const context=canvas.getContext('2d');context.fillStyle='white';context.fillRect(0,0,700,400);context.fillStyle='black';context.font='24px sans-serif';context.fillText('Identify C6H6',30,80);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const image=await prepareImage(new File([blob],'synthetic.png',{type:'image/png'}));
    const seen=[];let finish;const done=new Promise(resolve=>{finish=resolve;});const off=window.chemez.onEvent(event=>{seen.push(event.type);if(event.type==='finished')finish();});
    try{await window.chemez.chat({text:'Read the supplied image.',images:[{name:image.name,mime:image.mime,data:image.data}],conversation_id:null,response_style:'concise'});await done;return seen;}finally{off();}
  });
  expect(sawWebP).toBe(true);expect(events).toContain('done');expect(events).not.toContain('error');
  expect(stages.some(value=>value.stage==='chat.complete')).toBe(true);
  await mkdir(path.join(root,'tmp'),{recursive:true});await writeFile(path.join(root,'tmp/phase3-desktop.json'),JSON.stringify({provider:'loopback mock, no external inference',webp_received:sawWebP,events,stages},null,2)+'\n');
  console.log('Electron speed smoke passed: WebP accepted by IPC and backend, delivered to mock provider, and answer completed.');
}finally{await desktop?.close();vite?.kill();await new Promise(resolve=>server.close(resolve));}
