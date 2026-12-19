// Opt-in local diagnostics. Never accept arbitrary metadata or user content.
export function timed(stage:'image.prepare'){
  const start=performance.now();
  return (inputBytes:number,outputBytes:number)=>{
    try{if(localStorage.getItem('chemez-performance')==='on')console.info('[ChemEZ timing]',JSON.stringify({stage,ms:Math.round((performance.now()-start)*10)/10,input_bytes:inputBytes,output_bytes:outputBytes}));}catch{/* Diagnostics must not affect the action. */}
  };
}
