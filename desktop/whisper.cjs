'use strict';
// Offline dictation. The speech program and model are not in the installer: they are downloaded once, when the person
// sets dictation up, with the same checked download as the chemistry engine. This file knows nothing about Electron.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createEngine}=require('./engine.cjs');

const MODEL_NAME='ggml-tiny.en-q5_1.bin';
const MAX_WAV_BYTES=12*1024*1024; // about 6 minutes of 16 kHz mono PCM16
const TARGETS={'darwin-arm64':'mac-arm64','darwin-x64':'mac-x64','win32-x64':'windows-x64','linux-x64':'linux-x64'};

const isFile=(file,least=1)=>{try{const s=fs.statSync(file);return s.isFile()&&s.size>=least;}catch{return false;}};
// A copy of whisper.cpp and its model that the person installed themselves is used as it is.
function ownCopy({userData,resources}){
  const name=process.platform==='win32'?'whisper-cli.exe':'whisper-cli';
  const binary=[...(resources?[path.join(resources,'whisper',name)]:[]),'/opt/homebrew/bin/whisper-cli','/usr/local/bin/whisper-cli','/usr/bin/whisper-cli'].find(file=>isFile(file));
  const model=[path.join(userData,'models',MODEL_NAME),path.join(os.homedir(),'Library','Application Support','ChemEZ','models',MODEL_NAME),...(resources?[path.join(resources,'models',MODEL_NAME)]:[])].find(file=>isFile(file,1_000_000));
  return binary&&model?{binary,model}:null;
}

function run(binary,model,wav,timeoutMs){
  return new Promise((resolve,reject)=>{
    // Running beside the model and sending the sound through stdin keeps user names with special characters out of
    // the arguments, and the recording is never written to disk. Without an output name (-of), whisper-cli prints
    // nothing at all for sound from stdin; no file is written, because no file format is asked for.
    const child=spawn(binary,['-m',path.basename(model),'-f','-','-of','text','-nt','-np','-l','en'],{cwd:path.dirname(model),stdio:['pipe','pipe','ignore'],windowsHide:true});
    const parts=[];
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Dictation took too long. Try a shorter recording.'));},timeoutMs+wav.length/32); // plus the length of the recording
    child.stdout.on('data',part=>parts.push(part));
    child.stdin.on('error',()=>{}); // it stopped early; the exit code says so
    child.on('error',()=>{clearTimeout(timer);reject(new Error('Dictation could not start. Restart ChemEZ and try again.'));});
    child.on('close',code=>{
      clearTimeout(timer);
      if(code!==0)return reject(new Error('Dictation could not turn this recording into text. Try again.'));
      resolve(Buffer.concat(parts).toString('utf8').split('\n').map(line=>line.trim()).filter(line=>line&&!/^\[BLANK_AUDIO\]$/i.test(line)).join(' '));
    });
    child.stdin.end(wav);
  });
}

function createDictation({userData,resources,platform=process.platform,arch=process.arch,files=require('./dictation-files.cjs'),send=()=>{},findOwn=ownCopy,timeoutMs=60_000,fetchImpl,options}){
  const manifest=files[TARGETS[`${platform}-${arch}`]];
  const pack=manifest?createEngine({userData,platform,fetchImpl,options,send:value=>{if(value.state!=='ready')send(value);},
    pack:{manifest,folder:'dictation',exe:'whisper-cli',name:'speech model'}}):null;
  let installing=null;
  /** ready, missing (total says how big the download is), unavailable, error, or a download step */
  function status(){
    if(pack?.state().state==='ready'||findOwn({userData,resources}))return {state:'ready'};
    if(!pack)return {state:'unavailable'};
    const state=pack.state();
    return installing||state.state==='error'?{total:manifest.size,...state}:{state:'missing',total:manifest.size};
  }
  return {
    status,
    /** Never rejects: a problem is the state it returns. */
    install(){
      if(!pack||status().state==='ready')return Promise.resolve(status());
      return installing??=pack.ensure().then(()=>pack.healthy(),()=>{}).then(()=>{installing=null;const now=status();if(now.state==='ready')send(now);return now;});
    },
    async transcribe(wavBase64){
      if(typeof wavBase64!=='string'||!wavBase64)throw new Error('No audio recorded.');
      const wav=Buffer.from(wavBase64,'base64');
      if(wav.length<44||wav.length>MAX_WAV_BYTES)throw new Error('Recording is empty or too long (max ~6 minutes).');
      if(wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')throw new Error('Invalid audio format.');
      if(pack?.state().state==='ready'){const binary=await pack.ensure();return run(binary,path.join(path.dirname(binary),MODEL_NAME),wav,timeoutMs);}
      const own=findOwn({userData,resources});
      if(!own)throw new Error('Set up dictation first.');
      return run(own.binary,own.model,wav,timeoutMs);
    },
    dispose(){pack?.dispose();},
  };
}
module.exports={createDictation,MODEL_NAME};
