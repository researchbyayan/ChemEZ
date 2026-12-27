const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const http=require('node:http');
const fsp=require('node:fs/promises');
// The sign-in page script is a build output; these tests do not need it.
const readFile=fsp.readFile;
fsp.readFile=async(file,...rest)=>String(file).endsWith('google.js')?Buffer.from(''):readFile(file,...rest);
const {googleSignIn,emailSignIn,refreshSession,verify}=require('./google-auth.cjs');
const origin='https://ep-fancy-bar-beg72s8c.neonauth.c-9.us-east-2.aws.neon.tech';
const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(claims={},key=privateKey){
  const body=encode({alg:'EdDSA',kid:'k1'})+'.'+encode({sub:'11111111-1111-4111-8111-111111111111',exp:Math.floor(Date.now()/1000)+900,iss:origin,...claims});
  return body+'.'+crypto.sign(null,Buffer.from(body),key).toString('base64url');
}
const realFetch=global.fetch;let routes,seen;
beforeEach(()=>{
  seen=[];routes={'/.well-known/jwks.json':()=>Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'k1'}]})};
  global.fetch=async(url,init={})=>{const route=String(url).replace(origin+'/neondb/auth','');seen.push([route,init]);if(!routes[route])throw new Error('Unexpected request '+url);return routes[route](init);};
});
afterEach(()=>{global.fetch=realFetch;});
const startsGoogle=()=>{routes['/sign-in/social']=init=>new Response(JSON.stringify({url:'https://accounts.example/start?back='+encodeURIComponent(JSON.parse(init.body).callbackURL)}),{headers:{'Set-Cookie':'challenge=c1; Path=/; HttpOnly'}});};
const callback=url=>new URL(url).searchParams.get('back');
const rejects=(promise,code)=>assert.rejects(promise,error=>error.code===code);
// Plain HTTP client, so requests can carry any Host or Origin.
const send=(url,{method='GET',headers={},body}={})=>new Promise((resolve,reject)=>{const target=new URL(url);const req=http.request({host:'127.0.0.1',port:target.port,path:target.pathname,method,headers:{host:target.host,...headers}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(body);});

test('a token needs a valid signature, an unexpired date and this project as issuer',async()=>{
  assert.equal((await verify(jwt())).subject,'11111111-1111-4111-8111-111111111111');
  await assert.rejects(verify(jwt({iss:undefined})),/issuer/);
  await assert.rejects(verify(jwt({iss:'https://example.com'})),/issuer/);
  await assert.rejects(verify(jwt({exp:1})),/expired/);
  await assert.rejects(verify(jwt({},crypto.generateKeyPairSync('ed25519').privateKey)),/signature/);
});
test('the local page refuses other hosts, paths and origins, then accepts one sign-in and closes',async()=>{
  let page;const result=googleSignIn(async url=>{page=url;},'email');
  const strip=()=>{page=page.split('?')[0];};
  while(!page)await new Promise(r=>setTimeout(r,5));
  strip();const own=new URL(page).origin;
  assert.equal(await send(page,{headers:{host:'evil.test'}}),404);
  assert.equal(await send(own+'/'),404);
  assert.equal(await send(page+'complete',{method:'POST',headers:{origin:'https://evil.test'},body:'{}'}),403);
  assert.equal(await send(page+'complete',{method:'POST',headers:{origin:own},body:JSON.stringify({token:jwt()})}),200);
  assert.equal((await result).subject,'11111111-1111-4111-8111-111111111111');
  await new Promise(r=>setTimeout(r,20));
  await assert.rejects(send(page));
});
test('cancelling a browser sign-in ends it at once and closes the port',async()=>{
  startsGoogle();
  let page;const stop=new AbortController();const result=googleSignIn(async url=>{page=url;},'google',stop.signal);
  while(!page)await new Promise(r=>setTimeout(r,5));
  stop.abort();await rejects(result,'CANCELLED');
  await assert.rejects(send(callback(page)));
});
test('email sign-in keeps the session cookie and renews the short-lived token with it',async()=>{
  routes['/sign-in/email']=()=>new Response(JSON.stringify({token:'opaque',user:{email:'a@example.com'}}),{headers:{'Set-Cookie':'session=one; Path=/; HttpOnly'}});
  routes['/token']=()=>Response.json({token:jwt()});
  const identity=await emailSignIn({email:'a@example.com',password:'long enough',mode:'login'});
  assert.equal(identity.cookie,'session=one');
  routes['/token']=init=>{assert.equal(init.headers.Cookie,'session=one');return new Response(JSON.stringify({token:jwt()}),{headers:{'Set-Cookie':'session=two; Path=/'}});};
  assert.equal((await refreshSession(identity.cookie)).cookie,'session=two');
  routes['/token']=()=>new Response(null,{status:401});
  await rejects(refreshSession('session=two'),'SESSION_ENDED');
  routes['/token']=()=>new Response(null,{status:503});
  await assert.rejects(refreshSession('session=two'),error=>error.code!=='SESSION_ENDED');
});
test('an opaque session token is never read as a JWT',async()=>{
  routes['/sign-in/email']=()=>Response.json({token:'opaque'});routes['/token']=()=>new Response('{}',{status:500});
  await assert.rejects(emailSignIn({email:'a@example.com',password:'long enough',mode:'login'}),/Could not start your session/);
});

test('Google sign-in keeps a renewable session, so the next start does not ask again',async()=>{
  startsGoogle();
  routes['/get-session?neon_auth_session_verifier=v1']=init=>{assert.equal(init.headers.Cookie,'challenge=c1');return new Response('{}',{headers:{'Set-Cookie':'session=one; Path=/; HttpOnly'}});};
  routes['/token']=init=>{assert.match(init.headers.Cookie,/session=one/);return Response.json({token:jwt()});};
  let page;const result=googleSignIn(async url=>{page=url;});
  while(!page)await new Promise(r=>setTimeout(r,5));
  const finish=new URL(callback(page));
  const status=await new Promise((resolve,reject)=>http.get(finish.href+'?neon_auth_session_verifier=v1',res=>{res.resume();resolve(res.statusCode);}).on('error',reject));
  assert.equal(status,200);
  const identity=await result;
  assert.equal(identity.subject,'11111111-1111-4111-8111-111111111111');
  assert.match(identity.cookie,/session=one/);
  assert.equal((await refreshSession(identity.cookie)).subject,identity.subject);
});
test('a Google return without a valid verifier is refused',async()=>{
  startsGoogle();
  let page;const result=googleSignIn(async url=>{page=url;});result.catch(()=>{});
  while(!page)await new Promise(r=>setTimeout(r,5));
  assert.equal(await send(callback(page)),401);
  await assert.rejects(result,/did not finish/);
});
