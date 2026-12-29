import {lazy,memo,Suspense,useEffect,useRef} from 'react';
import {streamStore,useStreamText} from './streamStore';

// Lazy-load Blocks so Vite keeps KaTeX, highlight.js and react-markdown out of the entry bundle.
const LazyMarkdown=lazy(()=>import('./Blocks').then(module=>({default:module.Markdown})));

export const TypedText=memo(function TypedText({text,live=false}:{text?:string;live?:boolean}){
  const streamText=useStreamText();
  const host=useRef<HTMLDivElement>(null);

  useEffect(()=>{
    if(!live)return;
    const node=host.current;
    if(!node||typeof IntersectionObserver!=='function')return;
    const observer=new IntersectionObserver(entries=>{
      const entry=entries[0];
      if(entry)streamStore.setOffscreen(!entry.isIntersecting);
    },{threshold:0});
    observer.observe(node);
    return()=>{
      observer.disconnect();
      streamStore.setOffscreen(false);
    };
  },[live]);

  const content=live?(streamText||text||''):(text||'');
  if(!content)return <div ref={host} className="typed-text"/>;
  return (
    <div ref={host} className="typed-text">
      <Suspense fallback={<div className="markdown"><p>{content}</p></div>}>
        <LazyMarkdown text={content}/>
      </Suspense>
    </div>
  );
});
