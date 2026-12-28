import {useEffect,useRef,type ReactNode} from 'react';

// dismissible=false: no close button, and Escape or a click outside does nothing (a required step such as sign-in).
// onLeave: a required step that can be left by its own close button, though not by an accidental Escape or outside click.
// Chromium closes a dialog on a second Escape even when the first cancel was refused, so Escape is also stopped at the
// key press, and a required dialog that still gets closed opens again.
export function Dialog({title,onClose,children,className='',dismissible=true,onLeave}:{title:string;onClose:()=>void;children:ReactNode;className?:string;dismissible?:boolean;onLeave?:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const element=dialog.current!;element.showModal();return()=>element.close();},[]);
  return <dialog ref={dialog} className={'utility-dialog '+className} aria-label={title} data-required={dismissible?undefined:''} onKeyDown={event=>{if(!dismissible&&event.key==='Escape')event.preventDefault();}} onClose={event=>{const element=event.currentTarget;if(!dismissible&&event.target===element&&element.isConnected&&!element.open)element.showModal();}} onCancel={event=>{event.preventDefault();if(dismissible)onClose();}} onClick={event=>{if(dismissible&&event.target===event.currentTarget){const bounds=event.currentTarget.getBoundingClientRect();if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)onClose();}}}>
    <div className="utility-dialog-header"><h2>{title}</h2>{(dismissible||onLeave)&&<button type="button" className="icon-action" onClick={dismissible?onClose:onLeave} aria-label={`Close ${title}`}><i className="fas fa-times" aria-hidden="true"/></button>}</div>
    {children}
  </dialog>;
}
