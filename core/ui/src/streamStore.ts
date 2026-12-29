import {useSyncExternalStore} from 'react';

const VISIBLE_BATCH_MS=33;
const OFFSCREEN_BATCH_MS=100;
const HIDDEN_BATCH_MS=200;

export interface StreamStore {
  pushDelta(delta:string):void;
  setText(text:string):void;
  commit():void;
  clear():void;
  setOffscreen(offscreen:boolean):void;
  getSnapshot():string;
  getPendingText():string;
  subscribe(listener:()=>void):()=>void;
}

export function createStreamStore(options?:{isHidden?:()=>boolean}):StreamStore {
  const isHidden=options?.isHidden??(()=>typeof document!=='undefined'&&document.hidden);
  let buffer='';
  let snapshot='';
  let offscreen=false;
  let timer:ReturnType<typeof setTimeout>|null=null;
  const listeners=new Set<()=>void>();

  const notify=()=>{
    for(const listener of listeners)listener();
  };

  const cancelTimer=()=>{
    if(timer!==null){
      clearTimeout(timer);
      timer=null;
    }
  };

  const flush=()=>{
    cancelTimer();
    if(snapshot!==buffer){
      snapshot=buffer;
      notify();
    }
  };

  const batchDelay=()=>isHidden()?HIDDEN_BATCH_MS:offscreen?OFFSCREEN_BATCH_MS:VISIBLE_BATCH_MS;

  const schedule=()=>{
    // Commit token #1 immediately (0 ms TTFT) so the first word paints with zero delay.
    if(!snapshot&&buffer){
      flush();
      return;
    }
    if(timer===null){
      timer=setTimeout(()=>{
        timer=null;
        flush();
      },batchDelay());
    }
  };

  return {
    pushDelta(delta:string){
      if(!delta)return;
      buffer+=delta;
      schedule();
    },
    setText(text:string){
      if(!text){
        this.clear();
        return;
      }
      if(text===buffer&&snapshot===buffer)return;
      buffer=text;
      schedule();
    },
    commit(){
      flush();
    },
    clear(){
      cancelTimer();
      buffer='';
      offscreen=false;
      if(snapshot!==''){
        snapshot='';
        notify();
      }
    },
    setOffscreen(value:boolean){
      offscreen=value;
    },
    getSnapshot(){
      return snapshot;
    },
    getPendingText(){
      return buffer;
    },
    subscribe(listener:()=>void){
      listeners.add(listener);
      return ()=>{
        listeners.delete(listener);
      };
    },
  };
}

export const streamStore=createStreamStore();

export function useStreamText(store:StreamStore=streamStore):string {
  return useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
}
