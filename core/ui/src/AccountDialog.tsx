import {useState} from 'react';
import {Dialog} from './Dialog';
import {LEVELS,type Level} from './levels';
import type {UserProfile} from './types';
import {errorMessage} from './errors';

function methodLabel(method:'google'|'email'|'publik'|'test'|null){
  if(method==='publik')return 'Publik';
  if(method==='google')return 'Google';
  if(method==='email')return 'Email';
  return 'Signed in';
}

function initials(name?:string,email?:string){
  const source=(name||email||'C').trim();
  const parts=source.split(/\s+/).filter(Boolean);
  if(parts.length>=2)return (parts[0][0]+parts[1][0]).toUpperCase();
  return source.slice(0,2).toUpperCase();
}

export function AccountDialog({
  method,
  name,
  email,
  profile,
  level,
  onEditProfile,
  onSwitchMethod,
  onOpenLegal,
  onSignOut,
  onChatsDeleted,
  onAccountDeleted,
  sessionExpired=false,
  onClose,
}:{
  method:'google'|'email'|'publik'|'test'|null;
  name?:string;
  email?:string;
  profile:UserProfile|null;
  level:Level;
  onEditProfile:()=>void;
  onSwitchMethod:()=>void;
  onOpenLegal:(kind:'terms'|'privacy')=>void;
  onSignOut:()=>void;
  onChatsDeleted:()=>void;
  onAccountDeleted:(message?:string)=>void;
  sessionExpired?:boolean;
  onClose:()=>void;
}){
  const displayName=profile?.name||name||email||'Your account';
  const badge=methodLabel(method);
  const studyLevel=LEVELS[profile?.level||level]?.short||'University';
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const [confirming,setConfirming]=useState<'chats'|'account'|null>(null);
  const [typed,setTyped]=useState('');

  function openDataEmail(kind:'export'|'delete'){
    const subject=kind==='export'?'ChemEZ data request':'ChemEZ data deletion request';
    const body=[
      kind==='export'
        ?'Hi LabEZ team,\n\nI would like to request a copy of my ChemEZ account data and chat history.'
        :'Hi LabEZ team,\n\nI would like to request permanent deletion of my ChemEZ account, profile, chat history, and saved keys.',
      '',
      `Name: ${displayName}`,
      `Email: ${email||'(not provided)'}`,
      `Sign-in method: ${badge}`,
      `Country: ${profile?.country||'(not provided)'}`,
    ].join('\n');
    const url=`mailto:labez@duck.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    if(window.chemez.openLink)void window.chemez.openLink(url);
    else if(window.chemez.openReference)void window.chemez.openReference(url);
    else window.open(url,'_blank','noopener,noreferrer');
    setStatus(kind==='export'?'Opened your email app to send the request to labez@duck.com.':'Opened your email app to send the deletion request to labez@duck.com.');
  }

  async function handleExportLocal(){
    setStatus('');setBusy(true);
    try{
      const r=await window.chemez.exportData?.();
      if(r?.ok)setStatus(r.skipped?`Your data was saved, but ${r.skipped} ${r.skipped===1?'chat':'chats'} could not be included. Check your connection and try again.`:r.study_missing?'Your profile and chats were saved, but your Study data could not be included. Try again.':'Your profile, chats and Study data were saved as JSON.');
    }catch(e){setStatus(errorMessage(e));}
    finally{setBusy(false);}
  }

  async function handleDelete(){
    if(!confirming)return;
    setStatus('');setBusy(true);
    try{
      const r=confirming==='chats'?await window.chemez.deleteAllChats?.():await window.chemez.deleteAccount?.(typed);
      if(confirming==='chats')onChatsDeleted();
      if(!r?.ok){setStatus(r?.message||'That could not be deleted. Try again.');return;}
      if(confirming==='account'){onAccountDeleted(r.message);return;}
      setConfirming(null);setStatus('All your chats were deleted.');
    }catch(e){setStatus(errorMessage(e));}
    finally{setBusy(false);}
  }

  return <Dialog title="Account" onClose={onClose} className="account-dialog">
    <div className="account-header-card">
      <div className="account-avatar" aria-hidden="true">{initials(displayName,email)}</div>
      <div className="account-identity">
        <strong>{displayName}</strong>
        <span>{email||`${badge} account`}</span>
      </div>
      <span className="account-badge">{badge}</span>
    </div>

    {sessionExpired&&<p className="account-status" role="status">Your sign-in has expired. New chats are saved on this computer and upload after you <button type="button" className="text-action" onClick={onSwitchMethod}>sign in again</button>.</p>}

    <div className="account-meta">
      <div><span>Study level</span><strong>{studyLevel}</strong></div>
      {profile?.country&&<div><span>Country</span><strong>{profile.country}</strong></div>}
      {profile?.school&&<div><span>School</span><strong>{profile.school}</strong></div>}
      {profile?.consent_version&&<div><span>Terms accepted</span><strong>{profile.consent_version}</strong></div>}
    </div>

    <div className="account-actions">
      <button type="button" className="account-action-btn" disabled={busy} onClick={onEditProfile}>
        <i className="fas fa-user-edit account-action-icon" aria-hidden="true"/>
        <span>{profile?'Edit About you':'Complete About you'}</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
      <button type="button" className="account-action-btn" disabled={busy} onClick={onSwitchMethod}>
        <i className="fas fa-exchange-alt account-action-icon" aria-hidden="true"/>
        <span>Switch accounts</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
    </div>

    <p className="account-section-label">Your data</p>
    <div className="account-actions">
      <button type="button" className="account-action-btn" disabled={busy} onClick={()=>void handleExportLocal()}>
        <i className="fas fa-download account-action-icon" aria-hidden="true"/>
        <span>Download my data (JSON)</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
      <button type="button" className="account-action-btn" disabled={busy} onClick={()=>openDataEmail('export')}>
        <i className="fas fa-envelope account-action-icon" aria-hidden="true"/>
        <span>Request data</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
      <button type="button" className="account-action-btn account-action-danger" disabled={busy} onClick={()=>openDataEmail('delete')}>
        <i className="fas fa-trash-alt account-action-icon" aria-hidden="true"/>
        <span>Request deletion of data</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
      {([['chats','Delete all chats'],['account','Delete account']] as const).map(([kind,label])=><button key={kind} type="button" className="account-action-btn account-action-danger" disabled={busy} aria-expanded={confirming===kind} onClick={()=>{setTyped('');setStatus('');setConfirming(kind);}}>
        <i className="fas fa-trash-alt account-action-icon" aria-hidden="true"/>
        <span>{label}</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>)}
    </div>
    {confirming&&<form className="rename-form" onSubmit={event=>{event.preventDefault();void handleDelete();}}>
      <p className="confirm-text">{confirming==='chats'?'This deletes every chat in this account, on this computer and online. This can’t be undone.':'This deletes your profile, chats and saved keys, on this computer and online. This can’t be undone. Type DELETE to confirm.'}</p>
      {confirming==='account'&&<input autoFocus aria-label="Type DELETE to confirm" autoComplete="off" value={typed} disabled={busy} onChange={event=>setTyped(event.target.value)}/>}
      <div className="confirm-actions"><button type="button" disabled={busy} onClick={()=>setConfirming(null)}>Cancel</button><button type="submit" className="danger" disabled={busy||(confirming==='account'&&typed!=='DELETE')}>{busy?'Deleting…':confirming==='chats'?'Delete all my chats':'Delete my account'}</button></div>
    </form>}

    <p className="account-section-label">Legal</p>
    <div className="account-actions">
      <button type="button" className="account-action-btn" disabled={busy} onClick={()=>onOpenLegal('terms')}>
        <i className="fas fa-file-contract account-action-icon" aria-hidden="true"/>
        <span>Terms of Use</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
      <button type="button" className="account-action-btn" disabled={busy} onClick={()=>onOpenLegal('privacy')}>
        <i className="fas fa-shield-alt account-action-icon" aria-hidden="true"/>
        <span>Privacy Policy</span>
        <i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/>
      </button>
    </div>

    {status&&<p className="account-status" role="status">{status}</p>}

    <div className="account-actions account-actions-footer">
      <button type="button" className="account-action-btn" disabled={busy} onClick={onSignOut}>
        <i className="fas fa-sign-out-alt account-action-icon" aria-hidden="true"/>
        <span>Log out</span>
      </button>
    </div>
  </Dialog>;
}
