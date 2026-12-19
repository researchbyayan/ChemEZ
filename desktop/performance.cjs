// Explicit stage names and numeric fields only. No provider, prompt, key, path or image data.
const STAGES=new Set(['backend.spawn','backend.health','chat.headers','chat.first_event','chat.complete','image.pick']);
function timer(stage){
  const start=performance.now();let finished=false;
  return ()=>{if(finished)return;finished=true;if(process.env.CHEMEZ_PERF==='1'&&STAGES.has(stage))console.info(JSON.stringify({type:'timing',stage,ms:Math.round((performance.now()-start)*10)/10}));};
}
module.exports={timer};

const BACKEND_STAGES=new Set(['backend.imports','backend.app','backend.socket','chemistry','provider.first_token','provider.complete']);
function timingReceiver(){
  if(process.env.CHEMEZ_PERF!=='1')return ()=>{};
  let buffer='';
  return chunk=>{
    buffer+=String(chunk);
    // Discard an oversized diagnostic rather than buffering or printing request content.
    if(buffer.length>16384){buffer='';return;}
    let newline;
    while((newline=buffer.indexOf('\n'))!==-1){
      const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);
      try{const item=JSON.parse(line);if(item.type==='timing'&&BACKEND_STAGES.has(item.stage)&&typeof item.ms==='number'&&Number.isFinite(item.ms)&&item.ms>=0&&item.ms<=86400000)console.info(JSON.stringify({type:'timing',stage:item.stage,ms:item.ms}));}catch{/* Native diagnostics remain private. */}
    }
  };
}
module.exports.timingReceiver=timingReceiver;
