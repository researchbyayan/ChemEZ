const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs/promises');const {existsSync}=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');
const {createHash,randomBytes}=require('node:crypto');const {execFileSync}=require('node:child_process');
const {createEngine,parseManifest,systemTar,MESSAGES,MARKER}=require('./engine.cjs');
const windows=process.platform==='win32',exe=windows?'chemez-backend.exe':'chemez-backend';
const OTHER='a'.repeat(64);
let root,archive,sha;
test.before(async()=>{
 root=await fs.mkdtemp(path.join(os.tmpdir(),'chemez-engine-'));
 const dist=path.join(root,'dist');await fs.mkdir(path.join(dist,'_internal'),{recursive:true});
 await fs.writeFile(path.join(dist,exe),'#!/bin/sh\necho engine-ran\n',{mode:0o755});
 await fs.writeFile(path.join(dist,'_internal','lib.1.so'),randomBytes(2_000_000));
 if(!windows)await fs.symlink('lib.1.so',path.join(dist,'_internal','lib.so'));
 execFileSync(systemTar(process.platform),['-czf','../engine.tar.gz','.'],{cwd:dist});
 archive=await fs.readFile(path.join(root,'engine.tar.gz'));sha=createHash('sha256').update(archive).digest('hex');
});
test.after(()=>fs.rm(root,{recursive:true,force:true}));
const until=async(check,what)=>{for(let i=0;i<500;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}assert.fail('Timed out: '+what);};
// A profile folder with a space and an accent, a manifest, and a local server run by `handler`.
async function setup(t,handler,{manifest={},options={},...rest}={}){
 const dir=await fs.mkdtemp(path.join(root,'case é '));const resources=path.join(dir,'backend'),userData=path.join(dir,'user data');
 await fs.mkdir(resources);await fs.mkdir(userData);
 const requests=[];
 const server=http.createServer((q,s)=>{requests.push({url:q.url,range:q.headers.range});handler(q,s,requests.length);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const url=`http://127.0.0.1:${server.address().port}/engine.tar.gz`;
 const value={version:1,target:'mac-arm64',url,sha256:sha,size:archive.length,unpacked:3_000_000,...manifest};
 await fs.writeFile(path.join(resources,'engine.json'),JSON.stringify(value));
 const sent=[],engines=[];
 const make=(more={})=>{const engine=createEngine({resources,userData,send:v=>sent.push(v),...rest,...more,options:{allowHttp:true,retryDelays:[],throttleMs:0,stallMs:5000,...options,...more.options}});engines.push(engine);return engine;};
 t.after(async()=>{engines.forEach(e=>e.dispose());server.closeAllConnections();await new Promise(r=>server.close(r));});
 const base=path.join(userData,'engine');
 return {make,sent,requests,base,home:path.join(base,sha),part:path.join(base,sha+'.part'),engine:make()};
}
const full=(_q,s)=>{s.writeHead(200,{'Content-Length':archive.length});s.end(archive);};
const ranged=(q,s)=>{
 const from=Number(/^bytes=(\d+)-$/.exec(q.headers.range||'')?.[1]||0);
 if(!from)return full(q,s);
 s.writeHead(206,{'Content-Length':archive.length-from,'Content-Range':`bytes ${from}-${archive.length-1}/${archive.length}`});s.end(archive.subarray(from));
};
// Runs ensure() and waits for it to stop at an error.
async function fails(c,engine=c.engine){
 let settled=false;const done=engine.ensure();done.then(()=>{settled=true;},()=>{settled=true;});
 await until(()=>engine.state().state==='error','error state');
 assert.equal(settled,false,'ensure() must keep waiting');
 const {message}=engine.state();assert.doesNotMatch(message,/https?:|127\.0|\.cjs|Error|\n/);
 return {message,done};
}
const saved=async(c,bytes)=>{await fs.mkdir(c.base,{recursive:true});await fs.writeFile(c.part,bytes);};

test('bundled engine and development are always ready and never use the network',async()=>{
 const never=()=>assert.fail('network used');
 const bundled=createEngine({resources:path.join(root,'dist'),userData:root,fetchImpl:never});
 assert.deepEqual(bundled.state(),{state:'ready'});assert.equal(bundled.managed,false);
 assert.equal(await bundled.ensure(),path.join(root,'dist',exe));assert.deepEqual(bundled.retry(),{state:'ready'});
 assert.equal(createEngine({resources:root,userData:root,packaged:false,fetchImpl:never}).managed,false);
});
test('downloads, verifies and unpacks, keeping links and executable files; then reuses it without network',async t=>{
 const c=await setup(t,full);
 assert.equal(c.engine.state().state,'checking');
 const file=await c.engine.ensure();
 assert.equal(file,path.join(c.home,exe));assert.deepEqual(c.engine.state(),{state:'ready'});
 assert.deepEqual([...new Set(c.sent.map(v=>v.state))],['downloading','checking','unpacking','ready']);
 const last=c.sent.filter(v=>v.state==='downloading').at(-1);assert.deepEqual(last,{state:'downloading',percent:100,received:archive.length,total:archive.length});
 if(!windows){
  assert.equal(await fs.readlink(path.join(c.home,'_internal','lib.so')),'lib.1.so');
  assert.equal(execFileSync(file,{encoding:'utf8'}),'engine-ran\n');
 }
 assert.deepEqual(await fs.readdir(c.base),[sha]);assert.ok(existsSync(path.join(c.home,MARKER)));
 const again=c.make({fetchImpl:()=>assert.fail('network used')});
 assert.equal(again.state().state,'ready');assert.equal(await again.ensure(),file);
 // A missing program is downloaded again.
 await fs.rm(file);assert.equal(await c.engine.ensure(),file);assert.ok(existsSync(file));assert.equal(c.requests.length,2);
});
test('resumes a partial file',async t=>{
 const c=await setup(t,ranged);await saved(c,archive.subarray(0,1000));
 await c.engine.ensure();assert.deepEqual(c.requests.map(r=>r.range),['bytes=1000-']);
});
test('starts over when the server ignores Range',async t=>{
 const c=await setup(t,full);await saved(c,archive.subarray(0,1000));
 await c.engine.ensure();assert.equal(c.requests.length,1);
});
test('starts over after 416, or a range that does not match',async t=>{
 for(const refuse of [s=>s.writeHead(416).end(),s=>{s.writeHead(206,{'Content-Range':'bytes 5-9/10'});s.end('wrong');}]){
  const c=await setup(t,(q,s)=>q.headers.range?refuse(s):full(q,s));await saved(c,archive.subarray(0,1000));
  await c.engine.ensure();assert.deepEqual(c.requests.map(r=>r.range),['bytes=1000-',undefined]);
 }
});
test('a partial file that is too large is discarded; a complete one needs no network',async t=>{
 const c=await setup(t,full);await saved(c,Buffer.concat([archive,Buffer.from('extra')]));
 await c.engine.ensure();assert.deepEqual(c.requests.map(r=>r.range),[undefined]);
 const d=await setup(t,full);await saved(d,archive);await d.engine.ensure();assert.equal(d.requests.length,0);
});
test('a corrupt partial file is replaced by one full download',async t=>{
 const c=await setup(t,ranged);await saved(c,Buffer.alloc(1000));
 await c.engine.ensure();assert.deepEqual(c.requests.map(r=>r.range),['bytes=1000-',undefined]);
});
test('a wrong hash is never unpacked',async t=>{
 const bad=Buffer.from(archive);bad[bad.length-1]^=1;
 const c=await setup(t,(_q,s)=>s.end(bad));
 assert.equal((await fails(c)).message,MESSAGES.damaged);
 assert.deepEqual(await fs.readdir(c.base),[]);assert.equal(c.sent.some(v=>v.state==='unpacking'),false);
});
test('a cut connection keeps what arrived and continues on retry',async t=>{
 const c=await setup(t,(q,s,n)=>{if(n>1)return ranged(q,s);s.writeHead(200,{'Content-Length':archive.length});s.write(archive.subarray(0,500_000),()=>setTimeout(()=>s.destroy(),50));});
 const {message,done}=await fails(c);assert.equal(message,MESSAGES.interrupted);
 const kept=(await fs.stat(c.part)).size;assert.ok(kept>0&&kept<=500_000);
 assert.notEqual(c.engine.retry().state,'error');await done;assert.equal(c.requests[1].range,`bytes=${kept}-`);
});
test('a cut connection is retried by itself first',async t=>{
 const c=await setup(t,(q,s,n)=>{if(n>1)return ranged(q,s);s.writeHead(200,{'Content-Length':archive.length});s.write(archive.subarray(0,500_000),()=>setTimeout(()=>s.destroy(),50));},{options:{retryDelays:[10]}});
 await c.engine.ensure();assert.equal(c.sent.some(v=>v.state==='error'),false);
});
test('a truncated file is refused',async t=>{
 const c=await setup(t,(_q,s)=>{s.writeHead(200,{'Content-Length':1000});s.end(archive.subarray(0,1000));});
 assert.equal((await fails(c)).message,MESSAGES.damaged);
 const d=await setup(t,(_q,s)=>{s.write(archive.subarray(0,1000));s.end();}); // no length given
 assert.equal((await fails(d)).message,MESSAGES.interrupted);assert.equal(existsSync(d.home),false);
});
test('stops as soon as too many bytes arrive',async t=>{
 let closed=false;
 const c=await setup(t,(_q,s)=>{s.on('close',()=>{closed=true;});s.write(archive);const timer=setInterval(()=>s.write(Buffer.alloc(1000)),5);s.on('close',()=>clearInterval(timer));});
 assert.equal((await fails(c)).message,MESSAGES.damaged);await until(()=>closed,'connection closed');assert.equal(existsSync(c.part),false);
});
test('follows redirects, but never to http',async t=>{
 const c=await setup(t,(q,s)=>q.url==='/file'?full(q,s):s.writeHead(302,{Location:'/file'}).end());
 await c.engine.ensure();assert.deepEqual(c.requests.map(r=>r.url),['/engine.tar.gz','/file']);
 const asked=[];
 const d=await setup(t,full,{manifest:{url:'https://example.test/engine.tar.gz'},options:{allowHttp:false},fetchImpl:async(url,init)=>{asked.push(url);assert.equal(init.redirect,'manual');return new Response(null,{status:302,headers:{location:'http://example.test/file'}});}});
 assert.equal((await fails(d)).message,MESSAGES.insecure);assert.deepEqual(asked,['https://example.test/engine.tar.gz']);
 const e=await setup(t,full,{options:{allowHttp:false}});
 assert.equal((await fails(e)).message,MESSAGES.insecure);assert.equal(e.requests.length,0);
});
test('offline shows an error, and retry finishes the same wait',async t=>{
 let online=false;
 const c=await setup(t,full,{fetchImpl:(...a)=>online?fetch(...a):Promise.reject(new TypeError('fetch failed'))});
 const {message,done}=await fails(c);assert.equal(message,MESSAGES.offline);
 online=true;c.engine.retry();c.engine.retry();assert.equal(await done,path.join(c.home,exe));assert.equal(c.requests.length,1);
});
test('a stalled connection times out',async t=>{
 const c=await setup(t,(_q,s)=>{s.writeHead(200,{'Content-Length':archive.length});s.write(archive.subarray(0,1000));},{options:{stallMs:200}});
 assert.equal((await fails(c)).message,MESSAGES.interrupted);
 const d=await setup(t,()=>{},{options:{stallMs:200}});assert.equal((await fails(d)).message,MESSAGES.offline);
});
test('missing file, busy service and full disk have their own messages',async t=>{
 assert.equal((await fails(await setup(t,(_q,s)=>s.writeHead(404).end()))).message,MESSAGES.notfound);
 assert.equal((await fails(await setup(t,(_q,s)=>s.writeHead(503).end()))).message,MESSAGES.server);
 const c=await setup(t,full,{options:{freeSpace:async()=>20e6}});
 assert.match((await fails(c)).message,/needs about \d+ MB of free space.*has 20 MB/);assert.equal(c.requests.length,0);
});
test('quitting stops the download, keeps the partial file, and sends nothing more',async t=>{
 const c=await setup(t,(_q,s)=>{s.writeHead(200,{'Content-Length':archive.length});s.write(archive.subarray(0,1000));});
 const done=c.engine.ensure();await until(()=>c.engine.state().received===1000,'first bytes');
 const count=c.sent.length;c.engine.dispose();await assert.rejects(done,{name:'AbortError'});
 assert.equal(c.sent.length,count);assert.equal((await fs.stat(c.part)).size,1000);
 // Also while waiting in the error state.
 const d=await setup(t,(_q,s)=>s.writeHead(404).end());const waiting=await fails(d);d.engine.dispose();await assert.rejects(waiting.done,{name:'AbortError'});
});
test('a local archive is checked and used without network',async t=>{
 const file=path.join(root,'engine.tar.gz');
 const c=await setup(t,full,{archive:file});await c.engine.ensure();assert.equal(c.requests.length,0);assert.ok(existsSync(file));
 const wrong=path.join(root,'wrong.tar.gz');await fs.writeFile(wrong,Buffer.alloc(archive.length));
 const d=await setup(t,full,{archive:wrong});assert.equal((await fails(d)).message,MESSAGES.damaged);
 const e=await setup(t,full,{archive:path.join(root,'absent')});assert.equal((await fails(e)).message,MESSAGES.notfound);
});
test('an unpacking failure leaves no half-installed engine and does not download again',async t=>{
 const c=await setup(t,full,{options:{tar:path.join(root,'no-such-tar')}});
 assert.equal((await fails(c)).message,MESSAGES.unpack);assert.deepEqual(await fs.readdir(c.base),[sha+'.part']);
 await c.make({options:{tar:systemTar(process.platform)}}).ensure();assert.equal(c.requests.length,1);
});
test('after a healthy start only our own older versions are removed',async t=>{
 const c=await setup(t,full);await c.engine.ensure();
 const outside=path.join(c.base,'..','outside');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'keep'),'x');
 for(const name of [OTHER,OTHER.toUpperCase().slice(1)+'Z',OTHER.slice(1),'notes','.unpack-0123abcd'])await fs.mkdir(path.join(c.base,name));
 await fs.writeFile(path.join(c.base,OTHER+'.part'),'x');
 if(!windows)await fs.symlink(outside,path.join(c.base,'b'.repeat(64)));
 await c.engine.healthy();
 assert.deepEqual((await fs.readdir(c.base)).sort(),[sha,OTHER.toUpperCase().slice(1)+'Z',OTHER.slice(1),'notes',...(windows?[]:['b'.repeat(64)])].sort());
 assert.ok(existsSync(path.join(outside,'keep')));
});
test('an engine that will not start is tried again, then downloaded again',async t=>{
 const c=await setup(t,full);await c.engine.ensure();
 for(const requests of [1,2]){
  const wait=c.engine.startFailed();await until(()=>c.engine.state().state==='error','start error');
  assert.equal(c.engine.state().message,MESSAGES.start);c.engine.retry();await wait;await c.engine.ensure();assert.equal(c.requests.length,requests);
 }
});
test('progress events are throttled',async t=>{
 const c=await setup(t,full,{options:{throttleMs:60000}});await c.engine.ensure();
 assert.ok(c.sent.length<10,`${c.sent.length} events`);assert.equal(c.sent.at(-1).state,'ready');
});
test('engine.json is checked, and tar is always an absolute path',async t=>{
 const good={version:1,target:'linux-x64',url:'https://huggingface.co/x',sha256:OTHER,size:1,unpacked:1};
 assert.ok(parseManifest(JSON.stringify(good)));
 for(const bad of [{version:2},{target:'../x'},{sha256:'../../x'},{sha256:OTHER.toUpperCase()},{size:0},{size:'1'},{unpacked:null},{url:'nope'}])assert.equal(parseManifest(JSON.stringify({...good,...bad})),null);
 const c=await setup(t,full,{manifest:{sha256:'..'}});assert.equal((await fails(c)).message,MESSAGES.manifest);
 assert.equal(systemTar('win32',{SystemRoot:'D:\\Windows'}),'D:\\Windows\\System32\\tar.exe');assert.ok(path.isAbsolute(systemTar('linux')));
});
