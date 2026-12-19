import {Pool} from 'pg';
import {attachDatabasePool} from '@neon/functions';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {S3Client,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';

const db=new Pool({connectionString:process.env.DATABASE_URL,max:3});
attachDatabasePool(db);
const storage=new S3Client({endpoint:process.env.AWS_ENDPOINT_URL_S3,region:process.env.AWS_REGION,forcePathStyle:true});
const jwks=createRemoteJWKSet(new URL(process.env.NEON_AUTH_JWKS_URL));
const table='chemez_backup.chat_index';
const idPattern=/^[a-f0-9-]{36}$/;
const fields='id,title,updated,pinned,archived';
const fail=(status)=>new Response(null,{status});

export default {async fetch(request){
  let owner;
  try {
    const token=request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    const {payload}=await jwtVerify(token,jwks,{issuer:new URL(process.env.NEON_AUTH_BASE_URL).origin,algorithms:['EdDSA'],requiredClaims:['sub','exp']});
    if (!idPattern.test(payload.sub)) return fail(401);
    owner='user:'+payload.sub;
  } catch {return fail(401);}
  const id=new URL(request.url).searchParams.get('id');
  if(!id && request.method==='GET'){
    const result=await db.query('SELECT '+fields+' FROM '+table+' WHERE namespace=$1 ORDER BY updated DESC',[owner]);
    return Response.json(result.rows);
  }
  if(!idPattern.test(id||'')) return fail(400);
  const key=digest=>'users/'+owner.slice(5)+'/chats/'+id+'/'+digest+'.gz';
  if(request.method==='GET'){
    const result=await db.query('SELECT digest FROM '+table+' WHERE namespace=$1 AND id=$2',[owner,id]);
    if(!result.rowCount)return fail(404);
    const file=await storage.send(new GetObjectCommand({Bucket:'uploads',Key:key(result.rows[0].digest)}));
    return new Response(await file.Body.transformToByteArray(),{headers:{'Content-Type':'application/gzip','Cache-Control':'no-store'}});
  }
  if(request.method==='DELETE'){
    await db.query('DELETE FROM '+table+' WHERE namespace=$1 AND id=$2',[owner,id]);
    return fail(204);
  }
  if(request.method!=='PUT')return fail(405);
  if(Number(request.headers.get('content-length'))>48000000)return fail(413);
  const parts=[];let length=0;
  for await(const chunk of request.body){length+=chunk.length;if(length>48000000)return fail(413);parts.push(chunk);}
  const bytes=Buffer.concat(parts);
  let backup;
  try{backup=JSON.parse(bytes);}catch{return fail(400);}
  const chat=backup?.conversation;
  if(chat?.id!==id||typeof chat.title!=='string'||chat.title.length>80||!Array.isArray(backup.messages)||!Number.isFinite(Date.parse(chat.updated)))return fail(400);
  const updated=new Date(chat.updated).toISOString();
  const digest=createHash('sha256').update(bytes).digest('hex');
  await storage.send(new PutObjectCommand({Bucket:'uploads',Key:key(digest),Body:gzipSync(bytes),ContentType:'application/gzip'}));
  await db.query('INSERT INTO '+table+' (namespace,id,title,updated,pinned,archived,digest) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(namespace,id) DO UPDATE SET title=excluded.title,updated=excluded.updated,pinned=excluded.pinned,archived=excluded.archived,digest=excluded.digest WHERE chat_index.updated <= excluded.updated',[owner,id,chat.title,updated,!!chat.pinned,!!chat.archived,digest]);
  return fail(204);
}};
