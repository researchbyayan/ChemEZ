import {useCallback,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {Dialog} from './Dialog';
import type {EngineState} from './types';

const megabytes=(bytes:number)=>Math.round(bytes/1e6);
const FAILED='The download did not finish. Check your internet connection and try again.';

// First launch: the app downloads its chemistry engine before anything can be asked.
// onReady runs when the engine becomes ready after the app had already started asking for data.
export function EngineSetup({onReady}:{onReady:()=>void}){
  const [engine,setEngine]=useState<EngineState|null>(null);
  const latest=useRef<EngineState|null>(null);
  const pushes=useRef(0);
  const ready=useRef(onReady);ready.current=onReady;
  const returnTo=useRef<Element|null>(null);
  const show=useCallback((next:EngineState,pushed=false)=>{
    const before=latest.current;latest.current=next;setEngine(next);
    if(next.state==='ready'&&before?.state!=='ready'&&(before||pushed))ready.current();
  },[]);
  // A pushed event is always newer than a reply that was still on its way.
  const ask=useCallback(async()=>{const seen=pushes.current;const next=await window.chemez.engine!();if(seen===pushes.current)show(next);},[show]);
  useEffect(()=>{
    if(!window.chemez?.engine)return;
    const stop=window.chemez.onEngine?.(next=>{pushes.current++;show(next,true);});
    void ask().catch(()=>{});
    return stop;
  },[ask,show]);
  async function retry(){
    const seen=pushes.current;
    show({state:'downloading'});
    try{await window.chemez.engineRetry?.();if(seen===pushes.current)await ask();}
    catch{if(seen===pushes.current)show({state:'error',message:FAILED});}
  }
  const open=!!engine&&engine.state!=='ready';
  // Hand focus back to the dialog underneath. Elements blocked by another dialog refuse focus, so the top one wins.
  useEffect(()=>{
    if(!open)return;
    return()=>{
      const inside=[...document.querySelectorAll('dialog[open]')].flatMap(dialog=>[...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled)')].slice(0,1));
      for(const element of [returnTo.current,...inside]){
        if(!(element instanceof HTMLElement)||element===document.body)continue;
        element.focus({preventScroll:true});if(document.activeElement===element)break;
      }
      returnTo.current=null;
    };
  },[open]);
  return open?<EngineDialog engine={engine} returnTo={returnTo} onRetry={()=>void retry()}/>:null;
}

function EngineDialog({engine,returnTo,onRetry}:{engine:EngineState;returnTo:RefObject<Element|null>;onRetry:()=>void}){
  const body=useRef<HTMLDivElement>(null);
  const again=useRef<HTMLButtonElement>(null);
  const size=useRef(47);
  if(engine.total)size.current=megabytes(engine.total);
  const failed=engine.state==='error',ownControls=window.chemez.platform!=='darwin';
  useLayoutEffect(()=>{if(!body.current?.contains(document.activeElement))returnTo.current=document.activeElement;},[returnTo]);
  useEffect(()=>{(failed?again.current:body.current)?.focus();},[failed]);
  // The newest modal dialog covers the others, so when sign-in or another one opens later, this one is shown again above it.
  useEffect(()=>{
    const own=body.current!.closest('dialog')!;
    const observer=new MutationObserver(changes=>{
      if(!changes.some(({target})=>target!==own&&target instanceof HTMLDialogElement&&target.open))return;
      if(!own.contains(document.activeElement))returnTo.current=document.activeElement;
      own.close();own.showModal();(again.current??body.current)?.focus();
    });
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
    return()=>observer.disconnect();
  },[returnTo]);
  const downloading=engine.state==='downloading';
  const share=engine.percent??(engine.total&&engine.received!==undefined?engine.received/engine.total*100:undefined);
  const percent=downloading&&share!==undefined?Math.min(100,Math.max(0,Math.floor(share))):undefined;
  return <Dialog title="Setting up ChemEZ" onClose={()=>{}} dismissible={false} className="level-dialog engine-dialog">
    <div ref={body} tabIndex={-1} className="engine-body">
      <p className="level-intro">ChemEZ is getting its chemistry engine, a download of about {size.current} MB. This happens once and needs an internet connection.</p>
      {!failed&&<progress aria-label="Chemistry engine setup" max={100} value={percent}/>}
      <div className="engine-line">
        {/* Only the step is announced; the changing numbers sit outside the live region. */}
        <p id="engine-status" role="status">{failed?engine.message||FAILED:engine.state==='checking'?'Checking the download…':engine.state==='unpacking'?'Unpacking…':'Downloading…'}</p>
        {percent!==undefined&&<span>{engine.received!==undefined&&`${megabytes(engine.received)} of ${size.current} MB · `}{percent}%</span>}
      </div>
      {/* This dialog covers the app's own window buttons (Windows and Linux), and a download can take minutes. */}
      {(failed||ownControls)&&<div className="confirm-actions">
        {ownControls&&<><button type="button" onClick={()=>void window.chemez.windowAction('minimize')}>Minimize</button><button type="button" onClick={()=>void window.chemez.windowAction('close')}>Close ChemEZ</button></>}
        {failed&&<button ref={again} type="button" aria-describedby="engine-status" onClick={onRetry}>Try again</button>}
      </div>}
    </div>
  </Dialog>;
}
