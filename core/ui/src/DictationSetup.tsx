import {useEffect,useRef,useState} from 'react';
import {Dialog} from './Dialog';
import type {DictationState} from './types';

const megabytes=(bytes:number)=>Math.round(bytes/1e6);
const FAILED='The download did not finish. Check your internet connection and try again.';

// Dictation is optional, so its files are downloaded only when someone first asks for it.
// Closing the dialog leaves a running download going; a notice says when it ends.
export function DictationSetup({open,onOpenChange,onNotice}:{open:boolean;onOpenChange:(open:boolean)=>void;onNotice:(text:string)=>void}){
  const [setup,setSetup]=useState<DictationState|null>(null);
  const shown=useRef(open);shown.current=open;
  const pushes=useRef(0);
  useEffect(()=>window.chemez?.onDictation?.(next=>{
    pushes.current++;setSetup(next);
    if(next.state==='ready'){onOpenChange(false);onNotice('Dictation is ready. Select the microphone and start speaking.');}
    else if(next.state==='error'&&!shown.current)onNotice(next.message||FAILED);
  }),[onNotice,onOpenChange]);
  useEffect(()=>{
    if(!open)return;
    const seen=pushes.current;
    // A pushed event is always newer than a reply that was still on its way.
    void window.chemez.dictation!().then(next=>{if(seen===pushes.current)setSetup(next);}).catch(()=>setSetup({state:'error',message:FAILED}));
  },[open]);
  async function download(){
    setSetup(now=>({state:'downloading',total:now?.total}));
    try{const next=await window.chemez.installDictation!();if(next.state!=='ready')setSetup(next);}
    catch{setSetup({state:'error',message:FAILED});}
  }
  if(!open||!setup||setup.state==='ready')return null;
  const {state,total,received}=setup;
  const size=total?`about ${megabytes(total)} MB`:'a small download';
  const working=state==='checking'||state==='downloading'||state==='unpacking';
  const percent=state==='downloading'?setup.percent:undefined;
  return <Dialog title="Set up dictation" onClose={()=>onOpenChange(false)} className="level-dialog engine-dialog">
    <div className="engine-body">
      {state==='unavailable'?<p className="level-intro" role="status">Dictation is not available for this computer yet.</p>:<>
        <p className="level-intro">Speak instead of typing. ChemEZ needs to download its speech model once ({size}). Your recordings are turned into text on this computer and are not uploaded. English only.</p>
        {working&&<progress aria-label="Dictation setup" max={100} value={percent}/>}
        {(working||state==='error')&&<div className="engine-line">
          <p role="status">{state==='error'?setup.message||FAILED:state==='checking'?'Checking the download…':state==='unpacking'?'Unpacking…':'Downloading…'}</p>
          {percent!==undefined&&<span>{received!==undefined&&total?`${megabytes(received)} of ${megabytes(total)} MB · `:''}{percent}%</span>}
        </div>}
      </>}
      <div className="confirm-actions">
        <button type="button" onClick={()=>onOpenChange(false)}>{state==='unavailable'?'Close':working?'Continue in background':'Not now'}</button>
        {(state==='missing'||state==='error')&&<button type="button" onClick={()=>void download()}>{state==='error'?'Try again':'Download'}</button>}
      </div>
    </div>
  </Dialog>;
}
