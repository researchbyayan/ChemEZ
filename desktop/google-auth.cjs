const http = require('node:http');
const crypto = require('node:crypto');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const issuer = 'https://ep-fancy-bar-beg72s8c.neonauth.c-9.us-east-2.aws.neon.tech/neondb/auth';
async function verify(token) {
  const [header, payload, signature] = token.split('.');
  const {kid, alg} = JSON.parse(Buffer.from(header,'base64url'));
  if (alg !== 'EdDSA') throw Error('Invalid signature type');
  const response = await fetch(issuer+'/.well-known/jwks.json',{signal:AbortSignal.timeout(8000)});
  const {keys} = await response.json();
  const key = keys.find(key=>key.kid===kid && key.crv==='Ed25519');
  if (!key || !crypto.verify(null,Buffer.from(header+'.'+payload),crypto.createPublicKey({key,format:'jwk'}),Buffer.from(signature,'base64url'))) throw Error('Invalid signature');
  const claims = JSON.parse(Buffer.from(payload,'base64url'));
  if (!claims.sub || !Number.isFinite(claims.exp) || claims.exp*1000<=Date.now()) throw Error('Session expired');
  return {subject:claims.sub,expires:claims.exp*1000,token};
}
async function googleSignIn(open) {
  const script = await readFile(path.join(__dirname,'../dist/auth/google.js'));
  const prefix = '/'+crypto.randomBytes(32).toString('hex')+'/';
  return new Promise((resolve,reject)=>{
    let origin;
    const timer = setTimeout(()=>finish(Error('Google sign-in timed out.')),300000);
    function finish(error,identity) {
      clearTimeout(timer);
      server.close();
      if(error) reject(error); else resolve(identity);
    }
    const server = http.createServer(async(req,res)=>{
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Content-Type-Options','nosniff');
      if(req.headers.host!==new URL(origin).host || !req.url.startsWith(prefix)) return res.writeHead(404).end();
      const route=req.url.slice(prefix.length).split('?')[0];
      if(req.method==='GET' && route==='google.js') return res.writeHead(200,{'Content-Type':'application/javascript'}).end(script);
      if(req.method==='GET' && ['','finish'].includes(route)) return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end('<title>ChemEZ</title><p>Connecting to Google…</p><script src="google.js"></script>');
      if(req.method!=='POST' || route!=='complete' || req.headers.origin!==origin) return res.writeHead(403).end();
      try {
        let body='';
        for await(const chunk of req){body+=chunk;if(body.length>16384) throw Error();}
        const identity=await verify(JSON.parse(body).token);
        res.writeHead(200).end();finish(null,identity);
      } catch {res.writeHead(401).end();finish(Error('Google identity could not be verified.'));}
    });
    server.once('error',finish);
    server.listen(0,'127.0.0.1',()=>{
      origin='http://127.0.0.1:'+server.address().port;
      open(origin+prefix).catch(finish);
    });
  });
}
module.exports={googleSignIn};
