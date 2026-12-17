import {useState} from 'react';
import {Dialog} from './Dialog';
import type {ConfigState} from './types';
import {errorMessage} from './errors';

// First screen: publik first (its AI is switched on right after sign-up, no key), or Google (then your own AI key). It can't be skipped.
export function SignIn({googleReady,onDone}:{googleReady:boolean;onDone:(config?:ConfigState)=>void}){
  const [busy,setBusy]=useState<'google'|'publik'|null>(null);
  const [message,setMessage]=useState('');
  async function choose(method:'google'|'publik'){
    setBusy(method);setMessage('');
    try{const result=await window.chemez.signIn!(method);if(result.ok)onDone(result.config);else setMessage(result.message||'Sign-in didn’t finish. Try again.');}
    catch(e){setMessage(errorMessage(e));}
    finally{setBusy(null);}
  }
  return <Dialog title="Sign in to ChemEZ" onClose={()=>{}} dismissible={false} className="level-dialog sign-in-dialog">
    <p className="level-intro">Sign in to keep your chats and settings. Choose how:</p>
    <div className="level-options sign-in-options">
      <button type="button" className="level-option" disabled={!!busy} aria-describedby="publik-blurb" onClick={()=>void choose('publik')}>
        <i aria-hidden="true"><svg className="publik-mark" viewBox="0 0 122 140" width="14" height="16" aria-hidden="true"><path fill="currentColor" d="M18 4 H66 C98 4 119 26 119 56 C119 86 98 108 66 108 H50 V136 H18 Z"/><ellipse cx="72" cy="52" rx="27" ry="19" fill="var(--publik-eye,#1b1d1c)"/><circle cx="61" cy="56" r="11" fill="currentColor"/></svg></i><span className="level-name">{busy==='publik'?'Signing in…':'Sign in with publik'}</span>
        <span className="level-blurb" id="publik-blurb">Use publik’s AI. No key needed.</span>
      </button>
      <button type="button" className="level-option" disabled={!!busy} aria-describedby="google-blurb" onClick={()=>void choose('google')}>
        <i className="fab fa-google" aria-hidden="true"/><span className="level-name">{busy==='google'?'Signing in…':'Continue with Google'}</span>
        <span className="level-blurb" id="google-blurb">Use your own AI key from OpenAI, Gemini, Claude or another service.{googleReady?'':' Coming soon.'}</span>
      </button>
    </div>
    <p className="level-note" role="status" aria-live="polite">{message}</p>
  </Dialog>;
}
