// Run: node --experimental-test-module-mocks --test cloud/history/index.test.mjs
// Everything outside the function is faked: no database, storage, Neon Auth or Publik is contacted.
import {test,mock,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';

Object.assign(process.env,{DATABASE_URL:'postgres://fake',AWS_ENDPOINT_URL_S3:'https://storage.test',AWS_REGION:'x',NEON_AUTH_BASE_URL:'https://auth.test/db/auth',NEON_AUTH_JWKS_URL:'https://auth.test/jwks'});
const A='aaaaaaaa-1111-1111-1111-111111111111',B='bbbbbbbb-1111-1111-1111-111111111111',ID='cccccccc-1111-1111-1111-111111111111';
let rows,files,shared,log,fault,wallets,publikStatus,jwksDown,keys,tableCreates=0;
beforeEach(()=>{rows=new Map();files=new Map();shared=[];log=[];fault=null;wallets={};publikStatus=200;jwksDown=false;keys=new Map();});
// The key backup table, kept apart from the chat rows. Stores exactly what the function sends.
function keyQuery(sql,values){
  const [ns,name,iv,ciphertext]=values;
  if(sql.startsWith('CREATE TABLE')){tableCreates++;return {rows:[],rowCount:0};}
  if(sql.startsWith('INSERT INTO')){keys.set(ns+'|'+name,{namespace:ns,name,iv,ciphertext});return {rows:[],rowCount:1};}
  const mine=[...keys.values()].filter(r=>r.namespace===ns&&(name===undefined||r.name===name));
  if(sql.startsWith('DELETE FROM')){for(const r of mine)keys.delete(r.namespace+'|'+r.name);return {rows:[],rowCount:mine.length};}
  return {rows:mine.map(r=>({...r})),rowCount:mine.length};
}

function query(sql,values=[]){
  log.push([sql,values]);
  if(fault?.(sql))throw Object.assign(new Error('secret row contents'),{code:'XX000'});
  if(typeof sql==='string'&&sql.includes('chemez_backup.key_backup'))return keyQuery(sql,values);
  const [ns,id]=values,mine=[...rows.values()].filter(r=>r.namespace===ns&&(id===undefined||r.id===id));
  if(sql.startsWith('INSERT INTO chemez_backup')){const [namespace,cid,title,updated,pinned,archived,digest]=values;rows.set(namespace+cid,{namespace,id:cid,title,updated,pinned,archived,digest});}
  else if(sql.startsWith('DELETE FROM chemez_backup'))for(const r of mine)rows.delete(r.namespace+r.id);
  else if(/^(INSERT INTO|DELETE FROM) shared/.test(sql))shared.push([sql.split(' ').slice(0,3).join(' '),values[0]]);
  else if(sql.includes('FROM chemez_backup'))return {rows:mine,rowCount:mine.length};
  return {rows:[],rowCount:0};
}
class Pool{async query(...a){return query(...a);}async connect(){return {query:async(...a)=>query(...a),release(){}};}}
class Command{constructor(input){this.input=input;}}
const commands=Object.fromEntries(['PutObjectCommand','GetObjectCommand','ListObjectsV2Command','DeleteObjectCommand'].map(name=>[name,class extends Command{}]));
class S3Client{async send(command){
  const {Key,Body,Prefix,ContinuationToken}=command.input;
  if(fault?.(command.constructor))throw new Error('storage down');
  if(command instanceof commands.PutObjectCommand)files.set(Key,Body);
  if(command instanceof commands.DeleteObjectCommand)files.delete(Key);
  if(command instanceof commands.GetObjectCommand){
    if(!files.has(Key))throw Object.assign(new Error(),{name:'NoSuchKey'});
    return {Body:{transformToByteArray:async()=>files.get(Key)}};
  }
  if(command instanceof commands.ListObjectsV2Command){ // one file a page, to exercise paging
    const keys=[...files.keys()].filter(k=>k.startsWith(Prefix)).sort(),at=Number(ContinuationToken||0);
    return {Contents:keys.slice(at,at+1).map(Key=>({Key})),IsTruncated:at+1<keys.length,NextContinuationToken:String(at+1)};
  }
}}
mock.module('pg',{namedExports:{Pool}});
mock.module('@neon/functions',{namedExports:{attachDatabasePool(){}}});
mock.module('@aws-sdk/client-s3',{namedExports:{S3Client,...commands}});
const {publicKey,privateKey}=await generateKeyPair('EdDSA'),other=await generateKeyPair('EdDSA');
const jwk={...await exportJWK(publicKey),kid:'k',alg:'EdDSA'};
globalThis.fetch=async(url,options)=>{
  if(String(url)==='https://auth.test/jwks'){if(jwksDown)throw new TypeError('fetch failed');return Response.json({keys:[jwk]});}
  assert.equal(String(url),'https://publikhq.com/api/v1/wallet');
  if(publikStatus!==200)return new Response(null,{status:publikStatus});
  const wallet=wallets[options.headers.authorization.slice(7)];
  return wallet?Response.json(wallet):new Response(null,{status:401});
};
const app=(await import('./index.mjs')).default;
const jwt=(sub,{key=privateKey,issuer='https://auth.test',exp='5m'}={})=>new SignJWT({}).setProtectedHeader({alg:'EdDSA',kid:'k'}).setSubject(sub).setIssuer(issuer).setExpirationTime(exp).sign(key);
const a=await jwt(A),b=await jwt(B);
const call=(token,method='GET',path='?id='+ID,body,headers={})=>app.fetch(new Request('https://f.test/'+path,{method,body:body===undefined?undefined:JSON.stringify(body),headers:{...(token?{authorization:'Bearer '+token}:{}),...headers}}));
const chat=(text='hi',updated='2026-01-01T00:00:00Z',title='T')=>({conversation:{id:ID,title,updated},messages:[{id:'m',role:'user',content:text}]});
const PROFILE={name:'N',country:'C',birth_year:2000,level:'school',consent_version:'1',consent_at:'2026-01-01T00:00:00Z'};

test('jwks outage asks for a retry instead of signing the user out',async()=>{
  jwksDown=true;
  assert.equal((await call(a)).status,503);
});
test('forged, expired, foreign or missing tokens are refused',async()=>{
  for(const token of [undefined,'nonsense',await jwt(A,{key:other.privateKey}),await jwt(A,{issuer:'https://evil.test'}),await jwt(A,{exp:'-1m'}),await jwt('publik:'+'a'.repeat(32))])
    assert.equal((await call(token)).status,401);
  assert.equal(log.length,0);
});
test('one account cannot read, replace or delete another account\'s chat',async()=>{
  assert.equal((await call(a,'PUT',undefined,chat())).status,204);
  assert.equal((await call(b)).status,404);
  assert.deepEqual(await (await call(b,'GET','')).json(),[]);
  await call(b,'PUT',undefined,chat('b'));
  await call(b,'DELETE','account');await call(b,'DELETE','chats');await call(b,'DELETE');
  const got=await call(a);
  assert.equal(JSON.parse(gunzipSync(Buffer.from(await got.arrayBuffer()))).messages[0].content,'hi');
  assert.equal((await call(a,'GET',undefined,undefined,{'if-none-match':'W/'+got.headers.get('etag')})).status,304);
});
test('a Publik identity comes only from Publik\'s own answer, and the key is not kept',async()=>{
  wallets={pk_one:{claim_state:'claimed',account:{handle:'Ann'}},pk_two:{claim_state:'claimed',account:{handle:'bob'}},pk_new:{claim_state:'unclaimed'}};
  assert.equal((await call('pk_one','PUT',undefined,chat())).status,204);
  assert.equal((await call('pk_two')).status,404);
  for(const token of ['pk_new','pk_guess','publik-'+'a'.repeat(32)])assert.equal((await call(token)).status,401);
  const id=createHash('sha256').update('handle:ann').digest('hex').slice(0,32);
  assert.deepEqual([...rows.values()].map(r=>r.namespace),['publik:'+id]);
  assert.ok(!JSON.stringify([log,[...files.keys()]]).includes('pk_one'));
  publikStatus=500;
  assert.equal((await call('pk_other')).status,503);
});
test('an outdated save is refused, a save on the current version wins whatever the clock says',async()=>{
  const first=(await call(a,'PUT',undefined,chat('1','2026-01-02T00:00:00Z'))).headers.get('etag');
  assert.equal((await call(a,'PUT',undefined,chat('old','2026-01-01T00:00:00Z'))).status,409);
  const second=await call(a,'PUT',undefined,chat('2','2026-01-01T00:00:00Z'),{'if-match':first});
  assert.equal(second.status,204);
  const late=await call(a,'PUT',undefined,chat('3','2026-01-09T00:00:00Z'),{'if-match':first});
  assert.equal(late.status,409);assert.equal(late.headers.get('etag'),second.headers.get('etag'));
  assert.equal(files.size,1);
  assert.ok([...files.keys()][0].includes(second.headers.get('etag').slice(1,-1)));
});
test('deleting removes the stored files too, and reports files it could not remove',async()=>{
  await call(a,'PUT',undefined,chat());
  files.set(`users/${A}/chats/${ID}/old.gz`,'x');files.set(`users/${B}/chats/${ID}/theirs.gz`,'x');
  fault=what=>what===commands.DeleteObjectCommand;
  assert.equal((await call(a,'DELETE','account')).status,503);
  fault=null;
  assert.equal((await call(a,'DELETE','account')).status,204);
  assert.deepEqual([...files.keys()],[`users/${B}/chats/${ID}/theirs.gz`]);
  assert.equal(rows.size,0);
  for(const name of ['api_keys','app_profiles','profiles','usage'])assert.ok(shared.some(([sql,id])=>sql==='DELETE FROM shared.'+name&&id===A));
  await call(a,'PUT',undefined,chat());
  assert.equal((await call(a,'DELETE')).status,204);
  assert.equal(files.size,1);
});
test('under-13 and unconsented profiles touch nothing',async()=>{
  const year=new Date().getUTCFullYear();
  assert.equal((await call(a,'PUT','profile',{...PROFILE,birth_year:year-12})).status,403);
  for(const bad of [{consent_version:''},{consent_at:'x'},{birth_year:null},{name:' '}])assert.equal((await call(a,'PUT','profile',{...PROFILE,...bad})).status,400);
  assert.equal(log.length,0);
  assert.equal((await call(a,'PUT','profile',PROFILE)).status,200);
});
test('emoji titles fit, bad bodies are refused, and errors reveal nothing',async t=>{
  assert.equal((await call(a,'PUT',undefined,chat('x',undefined,'🧪'.repeat(80)))).status,204);
  assert.equal((await call(a,'PUT',undefined,chat('x',undefined,'x'.repeat(81)))).status,400);
  assert.equal((await call(a,'PUT')).status,400);
  assert.equal((await call(a,'PUT',undefined,chat(),{'content-length':'48000001'})).status,413);
  const seen=t.mock.method(console,'error',()=>{});
  fault=sql=>typeof sql==='string'&&sql.startsWith('INSERT INTO shared');
  assert.equal((await call(a,'PUT','profile',PROFILE)).status,503);
  assert.ok(log.some(([sql])=>sql==='ROLLBACK'));
  assert.ok(!JSON.stringify(seen.mock.calls.map(c=>c.arguments)).includes('secret'));
});

test('a saved key shows only its last four characters, and a short one shows none',async()=>{
  // last4 is stored and returned unencrypted beside the ciphertext, so for a short value the
  // "last four" would be most or all of the key itself. server/app.py draws the line at twelve
  // characters and this half of the same feature has to agree with it.
  process.env.KEY_ENCRYPTION_SECRET=Buffer.alloc(32,7).toString('base64');
  const long=await (await call(a,'PUT','keys/chat/openai',{api_key:'sk-test-0123456789'})).json();
  assert.equal(long.last4,'6789');
  const short=await (await call(a,'PUT','keys/chat/openai',{api_key:'sk-test-s'})).json();
  assert.equal(short.last4,'');
});

const SECRET=Buffer.alloc(32,9).toString('base64');
test('a backed-up key comes back to its owner, stored only as ciphertext, and the table is made once',async()=>{
  process.env.KEY_ENCRYPTION_SECRET=SECRET;
  const put=await call(a,'PUT','key-backup',{name:'openai:chat',secret:'sk-fake-one'});
  assert.equal(put.status,204);assert.equal(put.headers.get('cache-control'),'no-store');
  assert.equal((await call(a,'PUT','key-backup',{name:'openai:chat',secret:'sk-fake-two'})).status,204);
  await call(a,'PUT','key-backup',{name:'anthropic',secret:'sk-fake-three'});
  const got=await call(a,'GET','key-backup');
  assert.equal(got.headers.get('cache-control'),'no-store');
  assert.deepEqual(await got.json(),{'openai:chat':'sk-fake-two',anthropic:'sk-fake-three'});
  const row=keys.get('user:'+A+'|openai:chat');
  assert.equal(row.iv.length,12);
  assert.ok(!row.ciphertext.toString('utf8').includes('sk-fake'));
  assert.ok(!JSON.stringify(log).includes('sk-fake'));
  // A fresh IV every time: the same secret never seals to the same bytes.
  await call(a,'PUT','key-backup',{name:'again',secret:'sk-fake-two'});
  assert.ok(!keys.get('user:'+A+'|again').iv.equals(row.iv));
  // Account deletion earlier in this file already made it; no request since has tried again.
  assert.equal(tableCreates,1);
});
test('a backed-up key is sealed to its owner and name, so nobody else can read it',async()=>{
  process.env.KEY_ENCRYPTION_SECRET=SECRET;
  wallets={pk_one:{claim_state:'claimed',account:{handle:'ann'}}};
  await call(a,'PUT','key-backup',{name:'openai',secret:'sk-fake-a'});
  await call('pk_one','PUT','key-backup',{name:'openai',secret:'sk-fake-p'});
  assert.deepEqual(await (await call(b,'GET','key-backup')).json(),{});
  assert.deepEqual(await (await call('pk_one','GET','key-backup')).json(),{openai:'sk-fake-p'});
  await call(b,'DELETE','key-backup?name=openai');
  assert.deepEqual(await (await call(a,'GET','key-backup')).json(),{openai:'sk-fake-a'});
  // Copying A's row under B's account, or under another name, fails to open: GCM checks the owner and name.
  const stolen=keys.get('user:'+A+'|openai');
  keys.set('user:'+B+'|openai',{...stolen,namespace:'user:'+B});
  const seen=mock.method(console,'error',()=>{});
  try{
    assert.equal((await call(b,'GET','key-backup')).status,503);
    keys.delete('user:'+B+'|openai');
    keys.set('user:'+A+'|renamed',{...stolen,name:'renamed'});
    assert.equal((await call(a,'GET','key-backup')).status,503);
    assert.ok(!JSON.stringify(seen.mock.calls.map(c=>c.arguments)).includes('sk-fake'));
  }finally{seen.mock.restore();}
});
test('deleting one backed-up key leaves the others',async()=>{
  process.env.KEY_ENCRYPTION_SECRET=SECRET;
  await call(a,'PUT','key-backup',{name:'one',secret:'sk-fake-1'});
  await call(a,'PUT','key-backup',{name:'two',secret:'sk-fake-2'});
  const gone=await call(a,'DELETE','key-backup?name=one');
  assert.equal(gone.status,204);assert.equal(gone.headers.get('cache-control'),'no-store');
  assert.equal((await call(a,'DELETE','key-backup?name=one')).status,204);
  assert.deepEqual(await (await call(a,'GET','key-backup')).json(),{two:'sk-fake-2'});
  assert.equal((await call(a,'DELETE','key-backup')).status,400);
  assert.equal((await call(a,'POST','key-backup',{name:'x',secret:'y'})).status,405);
});
test('bad key backup bodies are refused and store nothing',async()=>{
  process.env.KEY_ENCRYPTION_SECRET=SECRET;
  for(const bad of [{},{name:'x'},{secret:'y'},{name:'',secret:'y'},{name:'x',secret:''},{name:'x'.repeat(401),secret:'y'},{name:'x',secret:'y'.repeat(4001)},{name:7,secret:'y'},{name:'x',secret:{}},{name:'a\0b',secret:'y'},null,'text',['x','y']])
    assert.equal((await call(a,'PUT','key-backup',bad)).status,400,JSON.stringify(bad));
  assert.equal((await call(a,'PUT','key-backup')).status,400);
  assert.equal((await app.fetch(new Request('https://f.test/key-backup',{method:'PUT',body:'{not json',headers:{authorization:'Bearer '+a}}))).status,400);
  assert.equal((await call(a,'PUT','key-backup',{name:'x',secret:'y'},{'content-length':'65537'})).status,413);
  assert.equal(keys.size,0);
  assert.equal((await call(a,'PUT','key-backup',{name:'x'.repeat(400),secret:'y'.repeat(4000)})).status,204);
  assert.equal((await call(undefined,'GET','key-backup')).status,401);
});
test('without the server secret, key backup waits while everything else keeps working',async()=>{
  delete process.env.KEY_ENCRYPTION_SECRET;
  try{
    for(const [method,path,body] of [['GET','key-backup'],['PUT','key-backup',{name:'x',secret:'y'}],['DELETE','key-backup?name=x']]){
      const res=await call(a,method,path,body);
      assert.equal(res.status,503);assert.ok(res.headers.get('retry-after'));assert.equal(res.headers.get('cache-control'),'no-store');
    }
    assert.equal(keys.size,0);
    assert.equal((await call(a,'PUT',undefined,chat())).status,204);
    assert.equal((await call(a,'DELETE','account')).status,204);
  }finally{process.env.KEY_ENCRYPTION_SECRET=SECRET;}
});
test('deleting the account clears its backed-up keys and nobody else\'s',async()=>{
  process.env.KEY_ENCRYPTION_SECRET=SECRET;
  await call(a,'PUT','key-backup',{name:'openai',secret:'sk-fake-a'});
  await call(b,'PUT','key-backup',{name:'openai',secret:'sk-fake-b'});
  assert.equal((await call(a,'DELETE','account')).status,204);
  assert.deepEqual([...keys.keys()],['user:'+B+'|openai']);
  assert.deepEqual(await (await call(a,'GET','key-backup')).json(),{});
  assert.deepEqual(await (await call(b,'GET','key-backup')).json(),{openai:'sk-fake-b'});
});
