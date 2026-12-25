const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');
const {createHash,randomBytes}=require('node:crypto');const {execFileSync}=require('node:child_process');
const {systemTar}=require('./engine.cjs');const {createDictation,MODEL_NAME}=require('./whisper.cjs');
const skip=process.platform==='win32'&&'the stand-in program is a shell script';
const wav=Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVE'),randomBytes(200_000)]);
const none=()=>null;
let root,archive,entry;
test.before(()=>{
 root=fs.mkdtempSync(path.join(os.tmpdir(),'chemez-dictation-'));
 const dist=path.join(root,'dist');fs.mkdirSync(dist);
 // Says how much sound arrived, which model file it was given and whether that file is beside it.
 fs.writeFileSync(path.join(dist,'whisper-cli'),`#!/bin/sh
[ -f fail ] && exit 3
[ -f slow ] && exec sleep 20
case "$*" in *'-f - -of text '*) ;; *) exit 0;; esac # prints nothing without -of, like the real one
n=$(wc -c | tr -d ' ')
echo " heard $n"; echo; echo "[BLANK_AUDIO]"; [ -f "$2" ] && echo " with $2 $3 $4"
`,{mode:0o755});
 fs.writeFileSync(path.join(dist,MODEL_NAME),randomBytes(300_000));
 execFileSync(systemTar(process.platform),['-czf','../d.tar.gz','.'],{cwd:dist});
 archive=fs.readFileSync(path.join(root,'d.tar.gz'));
 entry={version:1,target:'mac-x64',sha256:createHash('sha256').update(archive).digest('hex'),size:archive.length,unpacked:400_000};
});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
async function setup(t,handler,more={}){
 const userData=fs.mkdtempSync(path.join(root,'user é '));let hits=0;
 const server=http.createServer((q,s)=>{hits++;handler(q,s);});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const files={'mac-x64':{...entry,url:`http://127.0.0.1:${server.address().port}/d.tar.gz`}},sent=[];
 const make=()=>createDictation({userData,platform:'darwin',arch:'x64',files,findOwn:none,send:v=>sent.push(v),options:{allowHttp:true,retryDelays:[],throttleMs:0},...more});
 const dictation=make();t.after(()=>{dictation.dispose();server.closeAllConnections();server.close();});
 return {dictation,make,sent,userData,home:path.join(userData,'dictation',entry.sha256),hits:()=>hits};
}
const full=(_q,s)=>{s.writeHead(200,{'Content-Length':archive.length});s.end(archive);};

test('nothing is downloaded until asked; then it installs once and dictates',{skip},async t=>{
 const c=await setup(t,full);
 assert.deepEqual(c.dictation.status(),{state:'missing',total:archive.length});
 await assert.rejects(c.dictation.transcribe(wav.toString('base64')),/Set up dictation first/);assert.equal(c.hits(),0);
 const [a,b]=await Promise.all([c.dictation.install(),c.dictation.install()]);
 assert.deepEqual([a,b],[{state:'ready'},{state:'ready'}]);assert.equal(c.hits(),1);
 assert.equal(c.sent.filter(v=>v.state==='ready').length,1);assert.equal(c.sent.at(-1).state,'ready');
 assert.ok(c.sent.some(v=>v.state==='downloading'&&v.percent===100));
 assert.equal(await c.dictation.transcribe(wav.toString('base64')),`heard ${wav.length} with ${MODEL_NAME} -f -`);
 const again=c.make();t.after(()=>again.dispose());assert.deepEqual(again.status(),{state:'ready'});
 assert.ok(!fs.existsSync(path.join(c.userData,'engine')),'kept apart from the chemistry engine');
});
test('a failed download gives a plain message about the speech model and can be tried again',{skip},async t=>{
 let ok=false;const c=await setup(t,(q,s)=>ok?full(q,s):(s.writeHead(404),s.end()));
 const failed=await c.dictation.install();
 assert.equal(failed.state,'error');assert.match(failed.message,/speech model/);assert.doesNotMatch(failed.message,/chemistry engine/);
 assert.equal(c.dictation.status().state,'error');
 ok=true;assert.deepEqual(await c.dictation.install(),{state:'ready'});
});
test('a changed file is refused',{skip},async t=>{
 const bad=Buffer.from(archive);bad[bad.length>>1]^=1;
 const c=await setup(t,(_q,s)=>{s.writeHead(200,{'Content-Length':bad.length});s.end(bad);});
 assert.match((await c.dictation.install()).message,/speech model was damaged/);assert.ok(!fs.existsSync(c.home));
});
test('a program that fails or hangs ends with a plain message',{skip},async t=>{
 const c=await setup(t,full,{timeoutMs:5000});await c.dictation.install();
 fs.writeFileSync(path.join(c.home,'fail'),'');await assert.rejects(c.dictation.transcribe(wav.toString('base64')),/could not turn this recording/);
 fs.rmSync(path.join(c.home,'fail'));fs.writeFileSync(path.join(c.home,'slow'),'');
 await assert.rejects(c.dictation.transcribe(wav.toString('base64')),/took too long/);
});
test('systems without files say so, an own copy is used, and bad recordings are refused',{skip},async()=>{
 const make=more=>createDictation({userData:root,platform:'darwin',arch:'x64',files:{},findOwn:none,...more});
 assert.deepEqual(make().status(),{state:'unavailable'});assert.deepEqual(await make().install(),{state:'unavailable'});
 const own=make({findOwn:()=>({binary:path.join(root,'dist','whisper-cli'),model:path.join(root,'dist',MODEL_NAME)})});
 assert.deepEqual(own.status(),{state:'ready'});assert.match(await own.transcribe(wav.toString('base64')),/^heard/);
 await assert.rejects(own.transcribe(''),/No audio/);await assert.rejects(own.transcribe('AAAA'),/empty or too long/);
 await assert.rejects(own.transcribe(Buffer.alloc(100).toString('base64')),/Invalid audio/);
});
test('every published entry is one the app accepts',()=>{
 const {parseManifest}=require('./engine.cjs');
 for(const [target,value] of Object.entries(require('./dictation-files.cjs'))){
  assert.ok(parseManifest(JSON.stringify(value)));assert.equal(value.target,target);
  assert.match(value.url,new RegExp(`^https://huggingface\\.co/[^/]+/[^/]+/resolve/main/dictation/${target}/${value.sha256}\\.tar\\.gz$`));
 }
});
