import {useState} from 'react';
import {Dialog} from './Dialog';
import type {ConfigState} from './types';
import {errorMessage} from './errors';

function GoogleLogo(){
  return <svg className="google-mark" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#4285F4" d="M43.61 24.46c0-1.36-.12-2.65-.35-3.92H24v7.42h11.02a9.42 9.42 0 0 1-4.09 6.18v5.13h6.63c3.88-3.57 6.05-8.82 6.05-14.81z"/>
    <path fill="#34A853" d="M24 44c5.51 0 10.13-1.83 13.56-4.97l-6.63-5.13c-1.83 1.23-4.17 1.97-6.93 1.97-5.32 0-9.82-3.59-11.43-8.42H5.74v5.28A20.47 20.47 0 0 0 24 44z"/>
    <path fill="#FBBC05" d="M12.57 27.45a12.3 12.3 0 0 1 0-7.9v-5.28H5.74a20.1 20.1 0 0 0 0 18.46z"/>
    <path fill="#EA4335" d="M24 11.13c3.01 0 5.69 1.04 7.82 3.09l5.87-5.87C34.12 5.03 29.51 3 24 3A20.47 20.47 0 0 0 5.74 14.27l6.83 5.28C14.18 14.72 18.68 11.13 24 11.13z"/>
  </svg>;
}
export function SignIn({googleReady,onDone,onClose,initialError=''}:{googleReady:boolean;onDone:(config?:ConfigState)=>void;onClose?:()=>void;initialError?:string}){
  const [busy,setBusy]=useState<'google'|'email'|'publik'|null>(null);
  const [message,setMessage]=useState('');
  async function choose(method:'google'|'email'|'publik'){
    setBusy(method);setMessage('');
    try{if(!window.chemez.signIn)throw new Error('Restart the updated ChemEZ app to use sign-in.');const result=await window.chemez.signIn(method);if(result.ok)onDone(result.config);else setMessage(result.message||'Sign-in did not finish. Try again.');}
    catch(e){setMessage(errorMessage(e));}
    finally{setBusy(null);}
  }
  return <Dialog title="Sign in to ChemEZ" onClose={onClose||(()=>{})} dismissible={!!onClose} className="level-dialog sign-in-dialog">
    <p className="level-intro">Sign in or create an account to get started.</p>
    <div className="level-options sign-in-options">
      <button type="button" className="level-option" disabled={!!busy} aria-describedby="publik-blurb" onClick={()=>void choose('publik')}>
        <i aria-hidden="true"><svg className="publik-mark" viewBox="0 0 122 140" width="14" height="16" aria-hidden="true"><path fill="currentColor" d="M18 4 H66 C98 4 119 26 119 56 C119 86 98 108 66 108 H50 V136 H18 Z"/><ellipse cx="72" cy="52" rx="27" ry="19" fill="var(--publik-eye,#1b1d1c)"/><circle cx="61" cy="56" r="11" fill="currentColor"/></svg></i><span className="level-name">{busy==='publik'?'Signing in…':'Sign in with Publik'}</span>
        <span className="level-blurb" id="publik-blurb">Use Publik’s AI. No API key needed.</span>
      </button>
      <button type="button" className="level-option" disabled={!!busy} aria-describedby="google-blurb" onClick={()=>void choose('google')}>
        <GoogleLogo/><span className="level-name">{busy==='google'?'Signing in…':'Continue with Google'}</span>
        <span className="level-blurb" id="google-blurb">Sign in to your account, then connect your own AI key.{googleReady?'':' Coming soon.'}</span>
      </button>
      <button type="button" className="level-option" disabled={!!busy} aria-describedby="email-blurb" onClick={()=>void choose('email')}>
        <span className="level-name">{busy==='email'?'Signing in…':'Continue with Email'}</span>
        <span className="level-blurb" id="email-blurb">Sign in or create an account with email and password.</span>
      </button>
    </div>
    <p className="level-note" role="status" aria-live="polite">{message||initialError}</p>
    <footer className="sign-in-family"><a href="https://labezhq.github.io/" target="_blank" rel="noopener noreferrer" aria-label="Part of LabEZ" onClick={event=>{if(window.chemez.openReference){event.preventDefault();void window.chemez.openReference('https://labezhq.github.io/');}}}><span>Part of</span><span className="labez-wordmark" role="img" aria-label="LabEZ"><img src={import.meta.env.BASE_URL+'brand/labez-lab.png'} width="1197" height="552" alt=""/><img src={import.meta.env.BASE_URL+'brand/labez-ez.png'} width="793" height="552" alt=""/></span></a></footer>
  </Dialog>;
}
