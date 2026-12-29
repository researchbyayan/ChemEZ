import {References} from './References';
import {sharedRead} from './sharedRead';
import {TypedText} from './TypedText';
import {streamStore} from './streamStore';
import {composerSuggestion,cleanSuggestion} from './suggest';
import {Fragment,lazy,memo,Suspense,useCallback,useEffect,useImperativeHandle,useRef,useState,type CSSProperties,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {Logo} from './Logo';
import {Dialog} from './Dialog';
import {forgetFolders,loadFolders,saveFolders,type FolderData} from './chatFolders';
import {COMMAND_NAMES,COMMAND_PLACEHOLDERS,commandQuery,removeCommandQuery} from './commands';
import {UserMessage,splitReply,plainQuote} from './UserMessage';
import {RenderBoundary} from './RenderBoundary';
import {prepareImage,attachmentFile} from './prepareImage';
const AnswerBlocks=lazy(()=>import('./Blocks').then(module=>({default:module.AnswerBlocks})));
const About=lazy(()=>import('./About'));
const Settings=lazy(()=>import('./Settings').then(module=>({default:module.Settings})));
const StructureLibrary=lazy(()=>import('./StructureLibrary'));
const StudyWindow=lazy(()=>import('./StudyWindow'));
import {answerText} from './answer';
import {BugButton,openBugReport,visitedPage} from './BugButton';
import {LEVELS,saveLevel,storedLevel,type Level} from './levels';
import {LevelChooser} from './LevelChooser';
import {SignIn} from './SignIn';
import {AboutYou} from './AboutYou';
import {AccountDialog} from './AccountDialog';
import {LegalModal} from './LegalModal';
import {LEGAL_VERSION} from './legal';
import {DictationSetup} from './DictationSetup';
import {startVoiceRecording,type VoiceRecorder} from './recorder';
import {GlassEdges,storedGlassMode,type GlassMode} from './GlassEdges';
import {Wordmark} from './Wordmark';
import {UpdateCard} from './UpdateCard';
import {EngineSetup} from './EngineSetup';
import {ChatScrollbar} from './ChatScrollbar';
import {HeroWord} from './HeroWord';
import {DesktopPromo} from './DesktopPromo';
import HomeStart from './HomeStart';
import {errorMessage} from './errors';
import {applyDiagramPreferences,DiagramPreferences} from './DiagramPreferences';
import type {Block,ConfigState,Conversation,ImageAttachment,Message,UserContent,UserProfile} from './types';

const userContent=(message:Message):UserContent=>typeof message.content==='string'?{text:message.content,images:[]}:message.content as UserContent;
const historyGroup=(chat:Conversation)=>chat.archived?'Archived':chat.pinned?'Pinned':new Date(chat.updated).toDateString()===new Date().toDateString()?'Today':Date.now()-new Date(chat.updated).getTime()<7*86400000?'Previous 7 days':'Earlier';
const SLASH_COMMANDS:[string,string][]=[['/versus','Compare two compounds or reactions side by side'],['/stepbystep','Numbered steps, one drawing or equation each'],['/synthesis','Route from a starting material to a target'],['/practice','One exam-style question, answer hidden'],['/nomenclature','Name ↔ structure with the naming rules'],['/lab','Procedure, workup and hazards'],['/calc','Worked calculation with units checked'],['/spectra','Predicted IR, NMR and mass spectra']];

type StudyTab='practice'|'guide'|'progress';
type Study={open:boolean;tab:StudyTab;mode:'review'|'generate';topic:string;section:'flashcards'|'quizzes'|'naming';launchKey:number};
type AnswerStyle='balanced'|'concise'|'mechanism';
const STARTING_CONFIG:ConfigState={config:null,has_key:false,warning:''};
const TRIAL_OVER='You have used today’s free questions. Sign in and connect your own AI service, or come back tomorrow.';
const DRAFT_SAVE_DEBOUNCE_MS=250;

// The browser version (src/web) has no window, dictation or updates of its own.
const onWeb=window.chemez?.platform==='web';
const TOUCH=typeof matchMedia==='function'&&matchMedia('(pointer:coarse)').matches;

interface MessageItemProps{
  message:Message;
  messageIndex:number;
  busy:boolean;
  status:string;
  isCopied:boolean;
  onEdit:(message:Message)=>void;
  onPreview:(image:ImageAttachment)=>void;
  onChoose:(text:string)=>void;
  onOpenSettings:()=>void;
  onPublikOwnKey:()=>void;
  onEditPrevious:(index:number)=>void;
  onRetry:(index:number)=>void;
  onReply:(message:Message)=>void;
  onCopy:(message:Message)=>void;
}

const MessageItem=memo(function MessageItem({
  message,messageIndex,busy,status,isCopied,onEdit,onPreview,onChoose,onOpenSettings,onPublikOwnKey,onEditPrevious,onRetry,onReply,onCopy
}:MessageItemProps){
  const isPending=message.id==='pending-assistant';
  const blocks=message.role==='assistant'?(message.content as Block[]):[];
  return <article data-message-id={message.id} data-pending-answer={isPending} className={'message '+message.role}>
    <div className="message-body">
      {message.role==='user'?<UserMessage message={message} busy={busy} onEdit={()=>onEdit(message)} onPreview={onPreview}/>:<>
        <RenderBoundary key={message.id}><Suspense fallback={isPending&&busy?null:<div className="generating" role="status">Loading saved answer…</div>}><div className="answer-flow">
          {(isPending||message.draft)&&!blocks.length&&<TypedText text={message.draft} live={isPending}/>}
          {blocks.length>0&&<AnswerBlocks blocks={blocks} onChoice={onChoose}/>}
        </div></Suspense></RenderBoundary>
        {!busy&&blocks.length>0&&blocks.every(block=>block.type==='error')&&<div className="error-actions">{blocks.some(block=>block.type==='error'&&/publik use has run out/i.test(block.text))&&window.chemez.publikPlan&&<button onClick={()=>{void window.chemez.publikPlan?.().then(r=>{if(r.choice==='own_key')onPublikOwnKey();});}}>Get a plan</button>}<button onClick={onOpenSettings}>Model settings</button><button onClick={()=>onEditPrevious(messageIndex)}>Edit question</button><button onClick={()=>onRetry(messageIndex)}><i className="fas fa-redo" aria-hidden="true"/>Retry answer</button></div>}
        {blocks.some(block=>block.type!=='error')&&<div className="answer-actions"><button type="button" aria-label="Reply to this answer" title="Reply" onClick={()=>onReply(message)}><i className="fas fa-reply" aria-hidden="true"/></button><button className="copy-answer" aria-label="Copy answer" title={isCopied?'Copied':'Copy answer'} onClick={()=>onCopy(message)}><i className={'far '+(isCopied?'fas fa-check':'fa-copy')} aria-hidden="true"/></button>{!busy&&<button aria-label="Retry answer" title="Generate another answer" onClick={()=>onRetry(messageIndex)}><i className="fas fa-redo" aria-hidden="true"/></button>}{message.response_style&&<span className="answer-mode" title="Answer style for this reply">{{balanced:'Explain',concise:'Quick answer',tutor:'Step-by-step',mechanism:'Mechanism'}[message.response_style]}</span>}<References blocks={blocks}/></div>}
      </>}
      {isPending&&busy&&<p className="answer-status" role="status">{status||'Working…'}</p>}
    </div>
  </article>;
});

interface MessageListProps{
  messages:Message[];
  busy:boolean;
  status:string;
  copied:string;
  endRef:RefObject<HTMLDivElement|null>;
  onEdit:(message:Message)=>void;
  onPreview:(image:ImageAttachment)=>void;
  onChoose:(text:string)=>void;
  onOpenSettings:()=>void;
  onPublikOwnKey:()=>void;
  onEditPrevious:(index:number)=>void;
  onRetry:(index:number)=>void;
  onReply:(message:Message)=>void;
  onCopy:(message:Message)=>void;
}

const MessageList=memo(function MessageList({
  messages,busy,status,copied,endRef,onEdit,onPreview,onChoose,onOpenSettings,onPublikOwnKey,onEditPrevious,onRetry,onReply,onCopy
}:MessageListProps){
  return <div className="messages">
    {messages.map((message,messageIndex)=><MessageItem
      key={message.id}
      message={message}
      messageIndex={messageIndex}
      busy={busy}
      status={message.id==='pending-assistant'?status:''}
      isCopied={copied===message.id}
      onEdit={onEdit}
      onPreview={onPreview}
      onChoose={onChoose}
      onOpenSettings={onOpenSettings}
      onPublikOwnKey={onPublikOwnKey}
      onEditPrevious={onEditPrevious}
      onRetry={onRetry}
      onReply={onReply}
      onCopy={onCopy}
    />)}
    <div ref={endRef}/>
  </div>;
});

interface ComposerHandle{
  setDraft:(text:string,images:ImageAttachment[],focus?:boolean)=>void;
  setText:(text:string,focus?:boolean)=>void;
  restoreIfEmpty:(text:string,images:ImageAttachment[])=>void;
  clearDraft:(key:string)=>void;
  clearAllDrafts:()=>void;
  restoreChatDraft:(key:string,focus?:boolean)=>void;
  focus:()=>void;
  expandAndFocus:()=>void;
}

interface ChatComposerProps{
  handleRef:RefObject<ComposerHandle|null>;
  cid:string|null;
  messages:Message[];
  showingWelcome:boolean;
  busy:boolean;
  here:boolean;
  config:ConfigState;
  answerStyle:AnswerStyle;
  onAnswerStyle:(style:AnswerStyle)=>void;
  composerDocked:boolean;
  editing:Message|null;
  onCancelEdit:()=>void;
  replyTarget:{id:string;text:string}|null;
  onReplyTarget:(target:{id:string;text:string}|null)=>void;
  followupHints:boolean;
  trialLeft:number|null;
  error:string;
  onError:(message:string)=>void;
  onToast:(text:string)=>void;
  onOpenSettings:()=>void;
  onOpenSignIn:(error?:string)=>void;
  onOpenDictation:()=>void;
  onEditLastUser:()=>void;
  scrollRef:RefObject<HTMLDivElement|null>;
  showJumpRef:RefObject<boolean>;
  onSend:(text:string,attached:ImageAttachment[],slash:string,fromComposer:boolean,branchQuestion?:Message|null,retry?:{command:string|null;style:AnswerStyle},onAccepted?:()=>void)=>Promise<boolean>;
}

const ChatComposer=memo(function ChatComposer({
  handleRef,cid,messages,showingWelcome,busy,here,config,answerStyle,onAnswerStyle,composerDocked,editing,onCancelEdit,replyTarget,onReplyTarget,followupHints,trialLeft,error,onError,onToast,onOpenSettings,onOpenSignIn,onOpenDictation,onEditLastUser,scrollRef,showJumpRef,onSend
}:ChatComposerProps){
  const [input,setInput]=useState(()=>localStorage.getItem('chemez-draft')||'');
  const [images,setImages]=useState<ImageAttachment[]>([]);
  const [slash,setSlash]=useState('');
  const [caret,setCaret]=useState(0);
  const [menuDismissed,setMenuDismissed]=useState(false);
  const [composerMenu,setComposerMenu]=useState(false);
  const [toolsPlacement,setToolsPlacement]=useState({below:false,room:380});
  const [composerCompact,setComposerCompact]=useState(true);
  const [voiceState,setVoiceState]=useState<'idle'|'recording'|'transcribing'>('idle');

  const composer=useRef<HTMLTextAreaElement>(null);
  const composerArea=useRef<HTMLDivElement>(null);
  const composerNear=useRef(false);
  const pillHoverTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const compactClickBounds=useRef<DOMRect|null>(null);
  const composerCollapseTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const focusOnOpen=useRef(false);
  const recorderRef=useRef<VoiceRecorder|null>(null);
  const drafts=useRef(new Map<string,UserContent>());
  const latestInput=useRef(input);
  latestInput.current=input;
  const lastTextareaHeight=useRef('');

  useEffect(()=>()=>clearTimeout(pillHoverTimer.current),[]);
  useEffect(()=>()=>{recorderRef.current?.cancel();},[]);
  useEffect(()=>{setComposerMenu(false);},[cid]);

  // Debounce localStorage draft writes (250 ms) to avoid sync storage thrash on every keystroke,
  // while flushing immediately on page unload so reload tests never lose a just-typed draft.
  useEffect(()=>{
    drafts.current.set(cid||'new',{text:input,images});
    const timer=window.setTimeout(()=>{
      try{localStorage.setItem('chemez-draft',input);}catch{}
    },DRAFT_SAVE_DEBOUNCE_MS);
    return()=>clearTimeout(timer);
  },[input,images,cid]);
  useEffect(()=>{
    const flush=()=>{try{localStorage.setItem('chemez-draft',latestInput.current);}catch{}};
    window.addEventListener('pagehide',flush);
    window.addEventListener('beforeunload',flush);
    return()=>{window.removeEventListener('pagehide',flush);window.removeEventListener('beforeunload',flush);};
  },[]);

  useImperativeHandle(handleRef,()=>({
    setDraft(text:string,nextImages:ImageAttachment[],shouldFocus=false){
      setInput(text);setImages(nextImages);
      if(shouldFocus)requestAnimationFrame(()=>composer.current?.focus());
    },
    setText(text:string,shouldFocus=false){
      setInput(text);
      if(shouldFocus)requestAnimationFrame(()=>composer.current?.focus());
    },
    restoreIfEmpty(text:string,nextImages:ImageAttachment[]){
      setInput(current=>current||text);
      setImages(current=>current.length?current:nextImages);
    },
    clearDraft(key:string){
      drafts.current.set(key,{text:'',images:[]});
      try{localStorage.setItem('chemez-draft','');}catch{}
    },
    clearAllDrafts(){
      drafts.current.clear();
    },
    restoreChatDraft(key:string,shouldFocus=false){
      const saved=drafts.current.get(key);
      setInput(saved?.text||'');
      setImages(saved?.images||[]);
      if(shouldFocus)requestAnimationFrame(()=>composer.current?.focus());
    },
    focus(){composer.current?.focus();},
    expandAndFocus(){setComposerCompact(false);requestAnimationFrame(()=>composer.current?.focus());},
  }),[]);

  useEffect(()=>{
    if(!composerMenu)return;
    const outside=(event:PointerEvent)=>{if(!composerArea.current?.contains(event.target as Node))setComposerMenu(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setComposerMenu(false);composer.current?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[composerMenu]);

  useEffect(()=>{if(!composerCompact&&focusOnOpen.current){focusOnOpen.current=false;composer.current?.focus({preventScroll:true});}},[composerCompact]);

  useEffect(()=>{
    const area=composerArea.current,main=area?.parentElement;
    if(!area||!main)return;
    let compactHeight=0;
    const measure=()=>{
      const height=area.getBoundingClientRect().height;
      if(area.classList.contains('composer-compact'))compactHeight=height;
      const lift=Math.max(0,-parseFloat(area.style.getPropertyValue('--floating-y')||'0'));
      area.style.setProperty('--expansion-offset',`${Math.min(Math.max(0,height-(compactHeight||height)),lift)}px`);
      main.style.setProperty('--composer-clearance',`${Math.ceil(height)+30}px`);
    };
    const observer=new ResizeObserver(measure);observer.observe(area);measure();
    return()=>{observer.disconnect();main.style.removeProperty('--composer-clearance');};
  },[]);

  useEffect(()=>{
    let frame=0;let pointer={x:0,y:0,onControls:false};
    const check=()=>{
      frame=0;const area=composerArea.current;if(!area)return;
      const r=area.getBoundingClientRect();
      if(area.classList.contains('composer-compact'))compactClickBounds.current=r;
      // The visible pill handles its own hover; expanded boxes retain proximity behavior.
      if(area.classList.contains('composer-floating')&&area.classList.contains('composer-compact'))return;
      const formBottom=area.querySelector('form')?.getBoundingClientRect().bottom??r.bottom;
      const near=pointer.x>=r.left-30&&pointer.x<=r.right+30&&pointer.y>=r.top-65&&pointer.y<=Math.min(r.bottom+30,formBottom);
      composerNear.current=near;clearTimeout(composerCollapseTimer.current);
      if(pointer.onControls)return;
      if(near||area.contains(document.activeElement))setComposerCompact(false);
      else composerCollapseTimer.current=setTimeout(()=>setComposerCompact(true),220);
    };
    const retainTypingTarget=(event:PointerEvent)=>{
      const r=compactClickBounds.current,target=event.target as HTMLElement;
      if(!r||!composerNear.current||target.closest('button,select,input,a,textarea,[role="menu"]'))return;
      if(event.clientX>=r.left+45&&event.clientX<=r.right&&event.clientY>=r.top&&event.clientY<=r.bottom){
        event.preventDefault();composer.current?.focus({preventScroll:true});setComposerCompact(false);
      }
    };
    document.addEventListener('pointerdown',retainTypingTarget,true);
    const proximity=(event:PointerEvent)=>{pointer={x:event.clientX,y:event.clientY,onControls:!!(event.target as HTMLElement).closest('.composer-side-controls')};if(!frame)frame=requestAnimationFrame(check);};
    document.addEventListener('pointermove',proximity,{passive:true});
    return()=>{cancelAnimationFrame(frame);clearTimeout(composerCollapseTimer.current);document.removeEventListener('pointermove',proximity);document.removeEventListener('pointerdown',retainTypingTarget,true);};
  },[]);

  // Avoid forced 0px -> scrollHeight layout thrash for short single-line inputs.
  useEffect(()=>{
    const element=composer.current;
    if(!element)return;
    if(!input||(!input.includes('\n')&&input.length<48)){
      if(lastTextareaHeight.current!=='44px'){
        element.style.height='44px';
        lastTextareaHeight.current='44px';
      }
      return;
    }
    element.style.height='0px';
    const next=Math.min(180,Math.max(44,element.scrollHeight))+'px';
    element.style.height=next;
    lastTextareaHeight.current=next;
  },[input]);

  const toggleVoice=async()=>{
    if(voiceState==='transcribing')return;
    if(voiceState==='recording'){
      const active=recorderRef.current;recorderRef.current=null;
      if(!active){setVoiceState('idle');return;}
      setVoiceState('transcribing');
      try{
        if(!window.chemez.transcribe)throw new Error('Restart ChemEZ to use offline dictation.');
        const wav=await active.stop();
        const {text}=await window.chemez.transcribe(wav);
        if(text){setInput(prev=>(prev?prev+' ':'')+text);requestAnimationFrame(()=>composer.current?.focus());}
        else onToast('Didn’t catch any speech. Try speaking a bit closer to the mic.');
      }catch(e){
        onToast(errorMessage(e));
      }finally{
        setVoiceState('idle');
      }
      return;
    }
    try{
      if(window.chemez.dictation&&(await window.chemez.dictation()).state!=='ready'){onOpenDictation();return;}
      recorderRef.current=await startVoiceRecording();
      setVoiceState('recording');
    }catch(e){
      setVoiceState('idle');
      onToast(errorMessage(e));
    }
  };

  async function pickImage(){
    if(images.length>=4){onError('You can attach up to four images.');return;}
    try{const picked=await window.chemez.pickImage();if(picked){const image=await prepareImage(attachmentFile(picked));setImages(items=>[...items,image]);onError('');composer.current?.focus();}}catch(e){onError(errorMessage(e));}
  }
  async function intakeFiles(files:File[]){
    if(busy)return;
    if(files.length+images.length>4){onError('You can attach up to four images.');return;}
    try{
      const attachments:ImageAttachment[]=[];
      for(const file of files)attachments.push(await prepareImage(file));
      setImages(items=>[...items,...attachments].slice(0,4));onError('');composer.current?.focus();
    }catch(e){onError(errorMessage(e));}
  }

  const last=messages[messages.length-1];
  const [live,setLive]=useState<{key:string;question:string}|null>(null);
  const liveCache=useRef(new Map<string,string>());
  const liveKey=cid&&last?.role==='assistant'?`${cid}|${last.id}|${answerStyle}|${slash}`:'';
  useEffect(()=>{
    if(!followupHints||busy||!liveKey||!cid||live?.key===liveKey)return;
    const supplied=!slash&&last?.role==='assistant'&&last.response_style===answerStyle?cleanSuggestion(last.follow_ups?.[0]):undefined;
    const cached=supplied||liveCache.current.get(liveKey);
    if(cached){setLive({key:liveKey,question:cached});return;}
    let current=true;
    sharedRead('suggestion:'+liveKey,()=>window.chemez.request('suggestQuestion',{id:cid,mode:answerStyle,command:slash.replace('/','')})).then(result=>{
      const question=cleanSuggestion(result.question);
      if(question){liveCache.current.set(liveKey,question);while(liveCache.current.size>64)liveCache.current.delete(liveCache.current.keys().next().value!);if(current)setLive({key:liveKey,question});}
    }).catch(()=>undefined);
    return()=>{current=false;};
  },[liveKey,busy,followupHints]);

  const suggestion=followupHints&&!busy&&last?.role==='assistant'?(live?.key===liveKey?live.question:composerSuggestion(messages,answerStyle,slash)):undefined;
  const lastTap=useRef(-1000);
  const takeSuggestion=()=>{if(!input&&suggestion)setInput(suggestion);};
  const tapComposer=(event:React.TouchEvent)=>{
    const second=event.timeStamp-lastTap.current<400;
    lastTap.current=!second&&event.target===composer.current?event.timeStamp:-1000;
    if(second&&!input&&suggestion){event.preventDefault();takeSuggestion();composer.current?.focus();}
  };

  const query=!menuDismissed?commandQuery(input,caret):undefined;
  const slashMatches=query?SLASH_COMMANDS.filter(([name])=>name.slice(1).startsWith(query.query)):[];
  const chooseSlash=(name:string)=>{if(!query)return;setSlash(name);setInput(removeCommandQuery(input,query));setMenuDismissed(true);requestAnimationFrame(()=>{composer.current?.focus();composer.current?.setSelectionRange(query.start,query.start);});};

  const submitCurrent=async()=>{
    const textToSend=input,attachedToSend=images,slashToSend=slash;
    const clearSubmitted=()=>{
      if(slashToSend||(/^\/\w+/.exec(textToSend.trim())?.[0].toLowerCase()&&COMMAND_NAMES[/^\/\w+/.exec(textToSend.trim())![0].toLowerCase()]))setSlash('');
      setInput('');setImages([]);
      drafts.current.set(cid||'new',{text:'',images:[]});
      try{localStorage.setItem('chemez-draft','');}catch{}
    };
    await onSend(textToSend,attachedToSend,slashToSend,true,undefined,undefined,clearSubmitted);
  };

  const imageToolsAction=<button type="button" role="menuitem" className="slash-command image-menu-action" onMouseDown={event=>event.preventDefault()} onClick={()=>{setComposerMenu(false);void pickImage();}}><b><i className="far fa-image" aria-hidden="true"/> Add image</b><span>PNG, JPEG, WebP</span></button>;

  return <div ref={composerArea} onTouchEndCapture={tapComposer} className={'composer-area'+(composerCompact&&!showingWelcome?' composer-compact':'')+(!composerDocked?' composer-floating':'')+(replyTarget?' composer-reply':'')} onFocusCapture={()=>{clearTimeout(composerCollapseTimer.current);setComposerCompact(false);}} onBlurCapture={()=>{clearTimeout(composerCollapseTimer.current);composerCollapseTimer.current=setTimeout(()=>{if(!composerNear.current&&!composerArea.current?.contains(document.activeElement))setComposerCompact(true);},250);}}>
    {!composerDocked&&composerCompact&&messages.length>0&&<button type="button" className="composer-resting-trigger" aria-label="Open message box" onPointerEnter={()=>{composerNear.current=true;clearTimeout(composerCollapseTimer.current);clearTimeout(pillHoverTimer.current);composerArea.current?.classList.add('composer-charging');pillHoverTimer.current=setTimeout(()=>{composerArea.current?.classList.remove('composer-charging');setComposerCompact(false);},650);}} onPointerLeave={()=>{clearTimeout(pillHoverTimer.current);composerArea.current?.classList.remove('composer-charging');}} onPointerDown={event=>{event.preventDefault();clearTimeout(pillHoverTimer.current);composerNear.current=true;focusOnOpen.current=true;setComposerCompact(false);}} onClick={()=>{focusOnOpen.current=true;setComposerCompact(false);composer.current?.focus({preventScroll:true});}}/>}
    {error&&<div className="notice error" role="alert">{error}</div>}
    <form onClick={event=>{if(!(event.target as HTMLElement).closest('button,select,input,textarea,a,[role="menu"]'))composer.current?.focus({preventScroll:true});}} className={'composer'+(editing||replyTarget?' composer-context':'')} onDragOver={event=>{if(event.dataTransfer.types.includes('Files'))event.preventDefault();}} onDrop={event=>{event.preventDefault();void intakeFiles(Array.from(event.dataTransfer.files));}} onPaste={event=>{const files=Array.from(event.clipboardData.files);if(files.length){event.preventDefault();void intakeFiles(files);}}} onSubmit={event=>{event.preventDefault();void submitCurrent();}}>
      {composerMenu&&<div className={'slash-menu composer-mini-menu'+(toolsPlacement.below?' tools-below':'')} style={{...(toolsPlacement.below?{top:'calc(100% + 6px)',bottom:'auto'}:{}),maxHeight:toolsPlacement.room}} role="menu" aria-label="Chat tools">{toolsPlacement.below&&imageToolsAction}{SLASH_COMMANDS.map(([name,about])=><button type="button" role="menuitem" className="slash-command" key={name} onMouseDown={event=>event.preventDefault()} onClick={()=>{setSlash(name);setComposerMenu(false);composer.current?.focus();}}><b>{name}</b><span>{about}</span></button>)}{!toolsPlacement.below&&imageToolsAction}</div>}
      {(editing||replyTarget)&&<div className="composer-context-header"><i className={'fas '+(editing?'fa-pen':'fa-reply')} aria-hidden="true"/><span>{editing?'Editing an earlier question. Sending replaces it and the answers after it.':'Follow-up on: '+plainQuote(replyTarget!.text)}</span><button className="context-close" type="button" aria-label={editing?'Cancel editing':'Clear reply context'} title={editing?'Cancel editing':'Exit follow-up'} onClick={()=>{if(editing){onCancelEdit();setInput('');setImages([]);}else onReplyTarget(null);}}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg></button></div>}
      <label className="sr-only" htmlFor="question">Chemistry question</label>
      {images.length>0&&<div className="attachment-strip" aria-label="Attached images">{images.map((image,index)=><div className="attachment" key={`${image.name}-${index}`}><img src={image.dataUrl||`data:${image.mime};base64,${image.data}`} alt=""/><button type="button" aria-label={`Remove image ${index+1}`} onClick={()=>setImages(items=>items.filter((_,itemIndex)=>itemIndex!==index))}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button></div>)}</div>}
      {images.length>0&&config.image_support==='unsupported'&&<p className="image-capability-note">This model is text-only. <button type="button" onClick={onOpenSettings}>Set up image reading</button> to use these images.</p>}
      {slashMatches.length>0&&<div className="slash-menu" role="listbox" aria-label="Commands">{slashMatches.map(([name,about])=><button type="button" key={name} className="slash-command" onMouseDown={event=>event.preventDefault()} onClick={()=>chooseSlash(name)}><b>{name}</b><span>{about}</span></button>)}</div>}
      {slash&&<span className="slash-chip">{COMMAND_NAMES[slash]}<button type="button" aria-label={`Remove ${COMMAND_NAMES[slash]}`} onClick={()=>{setSlash('');composer.current?.focus();}}><i className="fas fa-times" aria-hidden="true"/></button></span>}
      <textarea ref={composer} id="question" value={input} maxLength={12000} onChange={event=>{const next=event.target.value;
        // A question typed at the bottom of the chat, with the chatbox in place, is a new question, not a follow-up.
        if(!replyTarget&&!composerDocked&&!input.trim()&&next.trim()&&showJumpRef.current){
          const box=composerArea.current?.getBoundingClientRect();
          if(box){let best:{id:string;text:string}|null=null;let distance=280;
            for(const message of messages.filter(m=>m.role==='assistant')){const node=Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('.message.assistant')||[]).find(el=>el.dataset.messageId===message.id);if(!node)continue;const r=node.getBoundingClientRect();const center=box.top+box.height/2;const d=Math.max(r.top-center,center-r.bottom,0);if(d<distance){distance=d;best={id:message.id,text:answerText(message.content as Block[]).slice(0,1200)};}}
            onReplyTarget(best);
          }
        }
        if(!next.trim())onReplyTarget(null);setInput(next);setCaret(event.target.selectionStart);setMenuDismissed(false);}} onSelect={event=>{const next=event.currentTarget.selectionStart;if(next!==caret){setCaret(next);setMenuDismissed(false);}}} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing&&(event.metaKey||event.ctrlKey||!event.shiftKey)){event.preventDefault();void submitCurrent();}if(event.key==='ArrowUp'&&!input&&!busy){event.preventDefault();onEditLastUser();}if(event.key==='Escape'&&slashMatches.length){event.preventDefault();setMenuDismissed(true);}if(event.key==='Backspace'&&!input&&slash){event.preventDefault();setSlash('');}if((event.key==='Tab'||event.key==='ArrowRight')&&!input&&suggestion){event.preventDefault();setInput(suggestion);}}} enterKeyHint="send" onDoubleClick={takeSuggestion} placeholder={busy?'Draft your next question while the answer finishes…':suggestion?suggestion+(TOUCH?'   Double-Tap to Use':'   ⇥ Tab'):slash?(COMMAND_PLACEHOLDERS[slash]||'Enter your chemistry question…'):'Ask anything chemistry…'} aria-description={suggestion?'Suggested next question: '+suggestion+'. Press Tab to use it.':undefined} rows={2}/>
      <div className="composer-footer">
        <div className="composer-tools"><button className="attach-button" type="button" disabled={busy||images.length>=4} onClick={()=>{const r=composerArea.current?.getBoundingClientRect();if(r){const above=r.top-16,below=window.innerHeight-r.bottom-16;const down=above<360&&below>above;setToolsPlacement({below:down,room:Math.max(80,Math.min(380,down?below:above))});}setComposerMenu(value=>!value);}} aria-label="Chat tools" aria-expanded={composerMenu} title="Commands and images"><i className="fas fa-plus" aria-hidden="true"/></button><select className="answer-style" aria-label="Answer style" title="Choose how the next answer is explained" disabled={busy} value={answerStyle} onChange={event=>onAnswerStyle(event.target.value as AnswerStyle)}><option value="concise">Quick answer</option><option value="balanced">Explain</option><option value="mechanism">Mechanism</option></select></div>
        <span className="send-stack">{!onWeb&&<button className={'voice-circle-btn'+(voiceState==='recording'?' recording':'')} type="button" disabled={busy||voiceState==='transcribing'} onClick={()=>void toggleVoice()} aria-label={voiceState==='recording'?'Stop recording':voiceState==='transcribing'?'Transcribing…':'Voice dictation'} aria-pressed={voiceState==='recording'} title="Offline voice dictation (Whisper tiny.en)"><i className={voiceState==='recording'?'fas fa-stop':voiceState==='transcribing'?'fas fa-circle-notch fa-spin':'fas fa-microphone'} aria-hidden="true"/></button>}{busy&&!here?<button className="send-button" type="button" disabled title="Another chat is still answering. You can send when it finishes." aria-label="Send question (waiting for the other chat)"><i className="fas fa-arrow-up" aria-hidden="true"/></button>:busy?<button className="send-button stop" type="button" onClick={()=>void window.chemez.cancel()} aria-label="Stop generation"><i className="fas fa-stop" aria-hidden="true"/></button>:<button className="send-button" type="submit" disabled={!input.trim()&&!images.length} aria-label="Send question"><i className="fas fa-arrow-up" aria-hidden="true"/></button>}</span>
      </div>
    </form>
    <div className="composer-caption"><span title={config.config?.model}>{config.config?.model||'Choose a model to begin'}</span>{trialLeft===null?<span>AI chemistry can be wrong. Check important details.</span>:<span className="trial-note"><b>{trialLeft?`${trialLeft} Free Question${trialLeft===1?'':'s'} Left Today`:'No Free Questions Left Today'}</b> · <button type="button" onClick={()=>onOpenSignIn(trialLeft?undefined:TRIAL_OVER)}>Sign In</button> · Do not include personal information. AI can be wrong.</span>}</div>
  </div>;
});

export default function App(){
  const [config,setConfig]=useState<ConfigState>(STARTING_CONFIG);
  const [settings,setSettings]=useState(false);
  const [conversations,setConversations]=useState<Conversation[]>([]);
  const [cid,setCid]=useState<string|null>(null);
  const cidRef=useRef<string|null>(null);
  const activity=useRef(0);
  const submission=useRef<UserContent|null>(null);
  const submissionStarted=useRef(false);
  const [messages,setMessages]=useState<Message[]>([]);
  const messagesRef=useRef<Message[]>(messages);
  messagesRef.current=messages;
  const [busy,setBusy]=useState(false);
  const busyRef=useRef(busy);
  busyRef.current=busy;
  // The chat whose answer is generating; other chats stay open to browse and start meanwhile.
  const [runCid,setRunCid]=useState<string|null>(null);
  const runActivity=useRef(0);
  // The running answer's chat and messages, kept while other chats are open so it can be shown again.
  const run=useRef<{cid:string|null;messages:Message[];receivedBlock:boolean;receivedDone:boolean}|null>(null);
  const viewingRun=()=>!!run.current&&(activity.current===runActivity.current||(run.current.cid!==null&&cidRef.current===run.current.cid));
  const updateRun=(change:(items:Message[])=>Message[])=>{if(!run.current)return;run.current.messages=change(run.current.messages);if(viewingRun())setMessages(run.current.messages);};
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [copied,setCopied]=useState('');
  const end=useRef<HTMLDivElement>(null);
  const composerHandle=useRef<ComposerHandle|null>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const restoreLatest=useRef(false);
  const topbar=useRef<HTMLElement>(null);
  // The centred title may only use the space both sides leave free, so it never runs into the model name or buttons.
  useEffect(()=>{const bar=topbar.current;if(!bar)return;const fit=()=>{const box=bar.getBoundingClientRect(),centre=box.left+box.width/2;let room=box.width/2;
    for(const item of Array.from(bar.children) as HTMLElement[]){if(item.classList.contains('conversation-title'))continue;const r=item.getBoundingClientRect();if(!r.width)continue;room=Math.min(room,r.right<=centre?centre-r.right:r.left>=centre?r.left-centre:0);}
    bar.style.setProperty('--title-room',Math.max(0,2*room-24)+'px');};
    fit();const observer=new ResizeObserver(fit);const watch=()=>{observer.disconnect();observer.observe(bar);for(const item of Array.from(bar.children))observer.observe(item);fit();};watch();
    // Buttons come and go with the open chat; re-measure when they do.
    const changes=new MutationObserver(watch);changes.observe(bar,{childList:true});return()=>{observer.disconnect();changes.disconnect();};},[]);
  const follows=useRef(false);
  const showJumpRef=useRef(false);
  const answerAnchor=useRef(false);
  const pinRelease=useRef<(()=>void)|null>(null);
  const [search,setSearch]=useState('');
  const [collapsed,setCollapsed]=useState(()=>localStorage.getItem('chemez-sidebar')==='collapsed');
  const [composerDocked,setComposerDocked]=useState(()=>localStorage.getItem('chemez-composer-docked')!=='off');
  const [replyTarget,setReplyTarget]=useState<{id:string;text:string}|null>(null);
  const replyTargetRef=useRef(replyTarget);
  replyTargetRef.current=replyTarget;
  useEffect(()=>{setReplyTarget(null);},[cid]);
  useEffect(()=>{localStorage.setItem('chemez-composer-docked',composerDocked?'on':'off');if(composerDocked)setReplyTarget(null);},[composerDocked]);

  // Passive scroll listener: tracks pinning without React state churn and temporarily strips
  // backdrop-filter during active scroll, restoring 200 ms after scroll settles.
  useEffect(()=>{
    const element=scroll.current;
    if(!element)return;
    let timer=0;
    const onScroll=()=>{
      const pinned=element.scrollHeight-element.scrollTop-element.clientHeight<100;
      follows.current=pinned;
      showJumpRef.current=!pinned;
      const anchor=pinned?'none':'auto';
      if(element.style.overflowAnchor!==anchor)element.style.overflowAnchor=anchor;
      if(!document.documentElement.classList.contains('is-scrolling')){
        document.documentElement.classList.add('is-scrolling');
      }
      clearTimeout(timer);
      timer=window.setTimeout(()=>{
        document.documentElement.classList.remove('is-scrolling');
      },200);
    };
    element.addEventListener('scroll',onScroll,{passive:true});
    return()=>{
      element.removeEventListener('scroll',onScroll);
      clearTimeout(timer);
      document.documentElement.classList.remove('is-scrolling');
    };
  },[]);

  const [nativeFullscreen,setNativeFullscreen]=useState(()=>localStorage.getItem('chemez-native-fullscreen')==='on');
  const [chatMenu,setChatMenu]=useState<string|null>(null);
  const [chatMenuPlace,setChatMenuPlace]=useState<CSSProperties>({});
  const chatMenuRef=useRef<HTMLDivElement>(null);
  // The chat list scrolls and the sidebar footer sits on top of it, so the actions menu is
  // drawn above everything at the trigger's position, opening upwards when space runs out.
  function openChatMenu(id:string,trigger:HTMLElement){
    if(chatMenu===id){setChatMenu(null);return;}
    const r=trigger.getBoundingClientRect(),height=190,left=Math.max(8,Math.min(r.right-190,window.innerWidth-198));
    setChatMenuPlace(r.bottom+height+8<window.innerHeight?{left,top:r.bottom+4}:{left,bottom:window.innerHeight-r.top+4});
    setChatMenu(id);
  }
  const [renaming,setRenaming]=useState<Conversation|null>(null);
  const [deleting,setDeleting]=useState<Conversation|null>(null);
  const [renameTitle,setRenameTitle]=useState('');
  // Background opacity 50-100%; older saved values are clamped into range.
  const [glass,setGlass]=useState(()=>Math.min(100,Math.max(50,Number(localStorage.getItem('chemez-glass')||85))));
  const [appearance,setAppearance]=useState(false);
  const [settingsTab,setSettingsTab]=useState<'general'|'appearance'|'diagrams'|'model'|'about'>('general');
  const [followupHints,setFollowupHints]=useState(()=>localStorage.getItem('chemez-followup-hints')!=='off');
  const [reducedTransparency,setReducedTransparency]=useState(false);
  const [archived,setArchived]=useState(false);
  const [searchOpen,setSearchOpen]=useState(false);
  const [results,setResults]=useState<Conversation[]>([]);
  const [searching,setSearching]=useState(false);
  const [searchError,setSearchError]=useState('');
  const [preview,setPreview]=useState<ImageAttachment|null>(null);
  const [library,setLibrary]=useState(false);
  const [study,setStudy]=useState<Study>({open:false,tab:'practice',mode:'review',topic:'',section:'flashcards',launchKey:0});
  const openStudy=(tab:StudyTab='practice',options:Partial<Pick<Study,'mode'|'topic'|'section'>>={})=>setStudy(current=>({open:true,tab,mode:'review',topic:'',section:'flashcards',...options,launchKey:current.launchKey+1}));
  const closeStudy=()=>setStudy(current=>({...current,open:false,mode:'review',topic:''}));
  // A previously chosen "Step-by-step tutor" style (removed) falls back to Explain.
  const [answerStyle,setAnswerStyle]=useState<AnswerStyle>(()=>{const value=localStorage.getItem('chemez-answer-style');return value==='balanced'||value==='mechanism'?value:'concise';});
  const answerStyleRef=useRef<AnswerStyle>(answerStyle);
  answerStyleRef.current=answerStyle;
  const [zoom,setZoom]=useState(100);
  const [editing,setEditing]=useState<Message|null>(null);
  const editingRef=useRef<Message|null>(editing);
  editingRef.current=editing;
  const [toast,setToast]=useState<{text:string;undo?:()=>void}|null>(null);
  const menuRef=useRef<HTMLElement>(null);
  const [folderData,setFolderData]=useState<FolderData>(()=>loadFolders(''));
  const {folders,chatFolders}=folderData;
  const setFolders=(update:(value:string[])=>string[])=>setFolderData(prev=>({...prev,folders:update(prev.folders)}));
  const setChatFolders=(update:(value:Record<string,string>)=>Record<string,string>)=>setFolderData(prev=>({...prev,chatFolders:update(prev.chatFolders)}));
  const [activeFolder,setActiveFolder]=useState('');
  const [foldersOpen,setFoldersOpen]=useState(true);
  const [folderDialogOpen,setFolderDialogOpen]=useState(false);
  const [newFolderName,setNewFolderName]=useState('');
  useEffect(()=>saveFolders(folderData),[folderData]);
  const accountKey=useRef('');
  const switchFolders=(key='')=>{if(key===accountKey.current)return;accountKey.current=key;setActiveFolder('');setFolderData(loadFolders(key));};
  const addFolder=(rawName:string)=>{const clean=rawName.trim().slice(0,32);if(!clean)return;if(!folders.includes(clean))setFolders(prev=>[...prev,clean]);setFoldersOpen(true);setNewFolderName('');setFolderDialogOpen(false);};
  const removeFolder=(name:string)=>{setFolders(prev=>prev.filter(f=>f!==name));setChatFolders(prev=>{const next={...prev};for(const [k,v] of Object.entries(next))if(v===name)delete next[k];return next;});if(activeFolder===name)setActiveFolder('');};
  const assignFolder=(chatId:string,folder:string)=>{setChatFolders(prev=>{const next={...prev};if(folder)next[chatId]=folder;else delete next[chatId];return next;});setChatMenu(null);};
  const [dictationOpen,setDictationOpen]=useState(false);
  const dictationNotice=useCallback((text:string)=>setToast({text}),[]);
  const visibleChats=conversations.filter(chat=>!!chat.archived===archived&&(!activeFolder||chatFolders[chat.id]===activeFolder));
  const refresh=useCallback(async()=>setConversations(await window.chemez.request('listConversations')),[]);
  useEffect(()=>{document.documentElement.dataset.theme='dark';applyDiagramPreferences();},[]);
  useEffect(()=>{void window.chemez?.appearance?.().then(state=>setReducedTransparency(state.reducedTransparency));},[]);
  useEffect(()=>{localStorage.setItem('chemez-sidebar',collapsed?'collapsed':'expanded');},[collapsed]);
  useEffect(()=>{localStorage.setItem('chemez-answer-style',answerStyle);},[answerStyle]);
  const [level,setLevel]=useState<Level|null>(storedLevel);
  const levelRef=useRef(level);
  levelRef.current=level;
  const [glassMode,setGlassMode]=useState<GlassMode>(storedGlassMode);
  useEffect(()=>{try{localStorage.setItem('chemez-glass-effects',glassMode);}catch{/* per session */}document.documentElement.dataset.glass=glassMode;},[glassMode]);
  const [levelOpen,setLevelOpen]=useState(()=>storedLevel()===null);
  // Sign-in comes first; browsers and test mocks without the bridge call count as signed in.
  const [googleReady,setGoogleReady]=useState(false);
  const googleReadyRef=useRef(googleReady);
  googleReadyRef.current=googleReady;
  const [signIn,setSignIn]=useState<{googleReady:boolean;canClose?:boolean;error?:string}|null>(null);
  const [accountMethod,setAccountMethod]=useState<'google'|'email'|'publik'|'test'|null>(null);
  const [accountEmail,setAccountEmail]=useState<string|undefined>(undefined);
  const [accountProfile,setAccountProfile]=useState<UserProfile|null>(null);
  const [accountOpen,setAccountOpen]=useState(false);
  const [sessionExpired,setSessionExpired]=useState(false);
  const [legalOpen,setLegalOpen]=useState<'terms'|'privacy'|null>(null);
  const [aboutYouOpen,setAboutYouOpen]=useState(false);
  const [aboutYouDismissible,setAboutYouDismissible]=useState(false);
  const [aboutYouName,setAboutYouName]=useState('');
  const [pendingConfig,setPendingConfig]=useState<ConfigState|undefined>(undefined);
  const [trialLeft,setTrialLeft]=useState<number|null>(null);
  const trialLeftRef=useRef<number|null>(null);trialLeftRef.current=trialLeft;
  const [serverWaking,setServerWaking]=useState(false);
  const configRef=useRef(config);
  configRef.current=config;

  const syncAccountInfo=()=>{
    void window.chemez.account?.().then(account=>{
      setGoogleReady(account.google_ready);
      setAccountMethod(account.method);
      setTrialLeft(account.trial?.left??null);
      switchFolders(account.account_key);
      setAccountEmail(account.email);
      if(account.name)setAboutYouName(account.name);
    }).catch(()=>{});
  };
  useEffect(()=>{let active=true;const wakeTimer=onWeb?window.setTimeout(()=>{if(active)setServerWaking(true);},2500):0;void window.chemez.account?.().then(account=>{if(!active)return;clearTimeout(wakeTimer);setServerWaking(false);setGoogleReady(account.google_ready);setAccountMethod(account.method);switchFolders(account.account_key);setAccountEmail(account.email);if(account.name)setAboutYouName(account.name);if(!account.method){const problem=account.problem?account.problem:account.offline?'ChemEZ needs internet to sign in. Check your connection and try again.':account.expired?'Your session expired. Please sign in again.':undefined;setTrialLeft(account.trial?.left??null);if(!account.trial||problem)setSignIn({googleReady:account.google_ready,error:problem,canClose:!!account.trial});}else{setTrialLeft(null);if(account.problem)setToast({text:account.problem});void window.chemez.getProfile?.().then(p=>{if(active)setAccountProfile(p);}).catch(()=>{});if(account.profile_complete===false&&account.method!=='test'){setAboutYouDismissible(false);setAboutYouOpen(true);}}},()=>{if(!active)return;clearTimeout(wakeTimer);setServerWaking(false);setSignIn({googleReady:false,error:'Your sign-in could not be checked. Try signing in again.'});});return()=>{active=false;clearTimeout(wakeTimer);};},[]);
  // The sign-in dialog stays up until the profile is known, so nothing can be used before About you and its consent.
  const signedIn=async(state?:ConfigState)=>{
    setTrialLeft(null);
    const profile=window.chemez.getProfile?await window.chemez.getProfile().catch(()=>null):undefined;
    // An unsent draft belongs to the person who typed it.
    if(signIn?.canClose)composerHandle.current?.clearAllDrafts();
    newChat();setConversations([]);void refresh().catch(e=>setError(errorMessage(e)));setSignIn(null);setAccountOpen(false);setSessionExpired(false);setAboutYouName('');syncAccountInfo();if(state)setConfig(state);
    if(profile===undefined){if(storedLevel()!==null&&!(state?.ready??state?.has_key))setSettings(true);return;}
    setAccountProfile(profile);
    if(!profile){setPendingConfig(state);setAboutYouDismissible(false);setAboutYouOpen(true);return;}
    setAboutYouName(profile.name);setLevel(profile.level);saveLevel(profile.level);setLevelOpen(false);if(!(state?.ready??state?.has_key))setSettings(true);
  };
  const signedOut=(message?:string)=>{composerHandle.current?.clearAllDrafts();newChat();setConversations([]);setSettings(false);setLibrary(false);setSessionExpired(false);setAccountOpen(false);setAboutYouOpen(false);setAccountMethod(null);switchFolders('');setAccountEmail(undefined);setAccountProfile(null);setAboutYouName('');setTrialLeft(null);setSignIn({googleReady,error:message});void window.chemez.account?.().then(account=>{if(!account.trial)return;setTrialLeft(account.trial.left);if(!message){setSignIn(null);void refresh().catch(e=>setError(errorMessage(e)));void window.chemez.request('getConfig').then(setConfig).catch(()=>{});}}).catch(()=>{});};
  const aboutYouDone=(profile:UserProfile)=>{setAccountProfile(profile);setAboutYouName(profile.name);setLevel(profile.level);saveLevel(profile.level);setLevelOpen(false);setAboutYouOpen(false);const wasEditing=aboutYouDismissible;setAboutYouDismissible(false);if(wasEditing)return;void refresh().catch(()=>{});const next=pendingConfig??config;setPendingConfig(undefined);if(!(next?.ready??next?.has_key))setSettings(true);};
  const setupPending=useRef(false);
  const chooseLevel=(value:Level)=>{if(level===null)setupPending.current=true;setLevel(value);saveLevel(value);setLevelOpen(false);};
  // After the first level choice, open the service setup, but only once it is known that none is connected (never for a signed-out trial guest).
  useEffect(()=>{if(!setupPending.current||config===STARTING_CONFIG)return;setupPending.current=false;if(trialLeftRef.current===null&&!(config.ready??config.has_key))setSettings(true);},[config,level]);
  const showingWelcome=messages.length===0;
  useEffect(()=>{visitedPage(signIn?'Sign In':settings?'Model & API':appearance?'Settings':library?'Structure Library':study.open?'Study':showingWelcome?'Home':'Chat');},[signIn,settings,appearance,library,study.open,showingWelcome]);
  useEffect(()=>{document.documentElement.style.setProperty('--glass-opacity',String(glass/100));document.documentElement.style.setProperty('--glass-blur',`${Math.round(8+(glass-50)*0.48)}px`);localStorage.setItem('chemez-glass',String(glass));},[glass]);
  useEffect(()=>{const key=(event:KeyboardEvent)=>{if(document.querySelector('dialog[data-required]')&&!((event.metaKey||event.ctrlKey)&&['=','+','-','0'].includes(event.key)))return;if((event.metaKey||event.ctrlKey)&&event.shiftKey&&event.key.toLowerCase()==='o'){event.preventDefault();newChat();}if(event.key==='Escape'){setChatMenu(null);setAppearance(false);}if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'){event.preventDefault();setSearchOpen(true);}if(onWeb)return;if((event.metaKey||event.ctrlKey)&&(event.key==='='||event.key==='+')){event.preventDefault();void window.chemez.zoom?.('in');}if((event.metaKey||event.ctrlKey)&&event.key==='-'){event.preventDefault();void window.chemez.zoom?.('out');}if((event.metaKey||event.ctrlKey)&&event.key==='0'){event.preventDefault();void window.chemez.zoom?.('reset');}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[busy]);
  useEffect(()=>window.chemez.onShellAction?.(action=>{if(action==='session-expired'){setSessionExpired(true);setToast({text:'Your sign-in has expired. New chats are saved on this computer. Open Account to sign in again.'});}else if(action==='new-chat'){newChat();}else if(action==='quick-ask'){composerHandle.current?.expandAndFocus();}}),[]);
  useEffect(()=>{if(!chatMenu)return;const close=(event:PointerEvent)=>{if(!menuRef.current?.contains(event.target as Node)&&!chatMenuRef.current?.contains(event.target as Node))setChatMenu(null);};const dismiss=()=>setChatMenu(null);document.addEventListener('pointerdown',close);window.addEventListener('resize',dismiss);document.querySelector('.sidebar nav')?.addEventListener('scroll',dismiss);return()=>{document.removeEventListener('pointerdown',close);window.removeEventListener('resize',dismiss);document.querySelector('.sidebar nav')?.removeEventListener('scroll',dismiss);};},[chatMenu]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(null),6000);return()=>clearTimeout(timer);},[toast]);
  useEffect(()=>{
    if(!searchOpen)return;let current=true;
    if(!search.trim()){setResults([]);setSearching(false);setSearchError('');return;}
    setSearching(true);setSearchError('');
    const timer=setTimeout(()=>{void window.chemez.request('searchConversations',search.trim()).then(items=>{if(current)setResults(items);}).catch(e=>{if(current)setSearchError(errorMessage(e));}).finally(()=>{if(current)setSearching(false);});},180);
    return()=>{current=false;clearTimeout(timer);};
  },[search,searchOpen]);
  // Loads the model setup and history. Only the newest load counts: one started before the engine was ready may still fail late.
  const startupLoad=useRef(0);
  const loadStartup=useCallback((again=false)=>{
    const load=++startupLoad.current,initialActivity=activity.current;
    const current=()=>startupLoad.current===load;
    const read=<T,>(key:string,get:()=>Promise<T>)=>again?get():sharedRead(key,get);
    if(again)setError('');
    void Promise.all([
      read('config',()=>window.chemez.request('getConfig')).then(value=>{if(current())setConfig(value);}),
      read('startup-history',()=>window.chemez.request('listConversations')).then(items=>{if(current()&&activity.current===initialActivity)setConversations(items);})
    ]).catch(e=>{if(current())setError(errorMessage(e));});
  },[]);
  useEffect(()=>{
    if(!window.chemez){setError('Open ChemEZ in Electron with npm run dev. The browser preview cannot access desktop services.');return;}
    let active=true;
    loadStartup();
    const unsubscribe=window.chemez.onEvent(event=>{
      if(!active)return;
      if(event.type==='start'){
        submissionStarted.current=true;
        setRunCid(event.conversation_id!);
        if(run.current)run.current.cid=event.conversation_id!;
        if(activity.current===runActivity.current){cidRef.current=event.conversation_id!;setCid(event.conversation_id!);}
        updateRun(items=>items.map(m=>m.id==='pending-user'?{...m,id:event.user_id!}:m));
        // A new chat belongs in the history as soon as it exists, not when its answer ends.
        void refresh().catch(()=>{});
      }else if(event.type==='status')setStatus(event.message||'');
      else if(event.type==='draft_delta'&&event.delta)streamStore.pushDelta(event.delta);
      else if(event.type==='draft'&&event.text)streamStore.setText(event.text);
      else if(event.type==='block'&&event.block){
        streamStore.clear();
        if(run.current)run.current.receivedBlock=true;
        updateRun(items=>items.map(m=>m.id==='pending-assistant'?{...m,draft:undefined,content:[...(m.content as Block[]),event.block!]}:m));
      }else if(event.type==='done'){
        streamStore.clear();
        if(run.current)run.current.receivedDone=true;
        updateRun(items=>items.map(message=>message.id==='pending-assistant'?{...message,id:event.message_id||message.id,...(event.follow_ups?.length?{follow_ups:event.follow_ups}:{})}:message));
      }else if(event.type==='error'){if(viewingRun())setError(event.message||'The request failed.');}
      else if(event.type==='finished'){
        streamStore.clear();
        const showing=viewingRun(),completedId=run.current?.cid??null;
        const alreadyCommitted=!!(run.current?.receivedBlock&&run.current?.receivedDone);
        run.current=null;setRunCid(null);
        if(!submissionStarted.current&&submission.current&&activity.current===runActivity.current){const draft=submission.current;composerHandle.current?.restoreIfEmpty(draft.text,draft.images);setMessages(items=>items.filter(message=>!message.id.startsWith('pending-')));}
        submission.current=null;
        setBusy(false);setStatus('');
        if(trialLeftRef.current!==null)void window.chemez.account?.().then(account=>{const left=account.trial?.left??null;setTrialLeft(left);if(left===0)setSignIn({googleReady:account.google_ready,canClose:true,error:TRIAL_OVER});}).catch(()=>{});
        void refresh().catch(e=>setError(errorMessage(e)));
        const completedActivity=activity.current;
        // Skip redundant full-chat getConversation() refetch (and RDKit restore_many freeze) when blocks + done already committed in place.
        if(showing&&completedId&&!alreadyCommitted)void window.chemez.request('getConversation',completedId).then(data=>{if(cidRef.current===completedId&&activity.current===completedActivity)setMessages(data.messages);}).catch(e=>setError(errorMessage(e)));
      }
    });
    return()=>{active=false;startupLoad.current++;unsubscribe();};
  },[refresh,loadStartup]);
  // Restore the latest saved turn, including lazy diagrams, until the user takes control.
  useEffect(()=>{
    if(!restoreLatest.current)return;
    restoreLatest.current=false;
    const viewport=scroll.current,content=viewport?.firstElementChild;
    if(!viewport||!content)return;
    // The pin outlives later message updates (titles, follow-ups): it lets go 4 s after the last
    // size change (12 s at most, since late parts can take seconds on a slow computer), or as soon as the learner scrolls, clicks or types anywhere.
    pinRelease.current?.();
    const bottom=()=>{viewport.scrollTop=viewport.scrollHeight;};
    let timer=0;
    const release=()=>{observer.disconnect();clearTimeout(timer);clearTimeout(cap);pinRelease.current=null;viewport.removeEventListener('wheel',release);window.removeEventListener('pointerdown',release);window.removeEventListener('keydown',release);};
    const settle=()=>{clearTimeout(timer);timer=window.setTimeout(release,4000);};
    const observer=new ResizeObserver(()=>{bottom();settle();});observer.observe(content);observer.observe(viewport);
    const cap=window.setTimeout(release,12000);
    viewport.addEventListener('wheel',release,{passive:true});window.addEventListener('pointerdown',release);window.addEventListener('keydown',release);
    pinRelease.current=release;bottom();settle();
  },[messages]);
  // Anchor once at a new answer's beginning. Streaming never takes over scrolling.
  useEffect(()=>{if(answerAnchor.current){const pending=scroll.current?.querySelector('[data-pending-answer=true]');if(pending){answerAnchor.current=false;pending.scrollIntoView({block:'start',behavior:'auto'});}}},[messages]);

  const send=useCallback(async(
    text:string,
    attached:ImageAttachment[],
    slashArg='',
    fromComposer=false,
    branchQuestion:Message|null=editingRef.current,
    retry?:{command:string|null;style:AnswerStyle},
    onAccepted?:()=>void
  ):Promise<boolean>=>{
    if(busyRef.current||submission.current||(!text.trim()&&!attached.length))return false;
    const currentConfig=configRef.current;
    const responseStyle=retry?.style??answerStyleRef.current;
    // A command typed in full at the start ("/stepbystep benzene") counts the same as one picked from the menu.
    const typed=/^\/\w+/.exec(text.trim())?.[0].toLowerCase();
    const selected=retry?(retry.command?'/'+retry.command:''):fromComposer&&slashArg?slashArg:typed&&COMMAND_NAMES[typed]?typed:'';
    if(selected)text=selected+' '+text.trim().replace(/^\/\w+\s*/,'');
    if(attached.length&&currentConfig.image_support==='unsupported'){setError('This model accepts text only. Add an Image reader or choose a vision-capable chat model in Model & API. Your attachments are still here.');return false;}
    if(trialLeftRef.current===0){setSignIn({googleReady:googleReadyRef.current,canClose:true,error:TRIAL_OVER});return false;}
    if(!(currentConfig.ready??currentConfig.has_key)||!currentConfig.config){
      if(trialLeftRef.current!==null)setSignIn({googleReady:googleReadyRef.current,canClose:true});
      else setSettings(true);
      return false;
    }
    activity.current++;
    runActivity.current=activity.current;setRunCid(cidRef.current);
    setBusy(true);setError('');setStatus('Preparing your answer…');follows.current=false;answerAnchor.current=true;
    const activeReply=replyTargetRef.current;
    if(activeReply&&fromComposer)text='Replying to the earlier message "'+activeReply.text+'":\n'+text;
    const userContent:UserContent={text:text.trim(),images:attached,command:selected?selected.slice(1):null};
    setReplyTarget(null);
    submission.current=userContent;submissionStarted.current=false;
    // Clear composer synchronously before streaming starts so a next draft typed during generation is never wiped.
    if(fromComposer){setEditing(null);onAccepted?.();}
    streamStore.clear();
    try{
      let previous=messagesRef.current;
      if(branchQuestion&&cidRef.current){const rewound=await window.chemez.request('rewindConversation',{id:cidRef.current,before_message_id:branchQuestion.id});previous=rewound.messages;}
      run.current={cid:cidRef.current,messages:[...previous,{id:'pending-user',role:'user',content:userContent},{id:'pending-assistant',role:'assistant',content:[],response_style:responseStyle}],receivedBlock:false,receivedDone:false};
      setMessages(run.current.messages);
      await window.chemez.chat({text:text.trim(),images:attached.map(({name,mime,data})=>({name,mime,data})),conversation_id:cidRef.current,response_style:responseStyle,level:levelRef.current||'undergraduate',command:selected?selected.slice(1):null});
      return true;
    }catch(e){
      streamStore.clear();
      run.current=null;setRunCid(null);setError(errorMessage(e));setBusy(false);setStatus('');submission.current=null;
      composerHandle.current?.restoreIfEmpty(text,attached);
      setMessages(items=>items.filter(m=>!m.id.startsWith('pending-')));
      return false;
    }
  },[]);

  async function open(id:string){const requested=++activity.current;try{const data=await window.chemez.request('getConversation',id);if(requested!==activity.current)return;cidRef.current=id;setCid(id);setArchived(!!conversations.find(chat=>chat.id===id)?.archived);restoreLatest.current=true;setMessages(run.current?.cid===id?run.current.messages:data.messages);composerHandle.current?.restoreChatDraft(id,false);setEditing(null);setError('');setChatMenu(null);setSearchOpen(false);setSearch('');follows.current=false;}catch(e){setError(errorMessage(e));}}
  async function remove(id:string){setDeleting(null);try{await window.chemez.request('deleteConversation',id);if(cid===id)newChat();await refresh();}catch(e){setError(errorMessage(e));}}
  // The history can change in the background, such as after the saved session is restored; show it in the list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>window.chemez.onHistoryChanged?.(()=>void refresh()),[]);
  function newChat(){closeStudy();setReplyTarget(null);activity.current++;setSearch('');setArchived(false);setSearchOpen(false);setEditing(null);setChatMenu(null);cidRef.current=null;setCid(null);setMessages([]);setError('');composerHandle.current?.restoreChatDraft('new',true);}

  const copy=useCallback(async(message:Message)=>{try{await navigator.clipboard.writeText(answerText(message.content as Block[]));setCopied(message.id);setTimeout(()=>setCopied(''),1600);}catch{setError('Clipboard access failed. Select and copy the answer text.');}},[]);
  async function updateChat(chat:Conversation,title=chat.title,pinned=!!chat.pinned,archive=!!chat.archived){try{await window.chemez.request('updateConversation',{id:chat.id,title,pinned,archived:archive});await refresh();setChatMenu(null);setRenaming(null);return true;}catch(e){setError(errorMessage(e));return false;}}
  async function archiveChat(chat:Conversation){if(!await updateChat(chat,chat.title,!!chat.pinned,!chat.archived))return;setToast({text:chat.archived?'Chat restored':'Chat archived',undo:()=>void updateChat(chat,chat.title,!!chat.pinned,!!chat.archived)});}
  const reuse=useCallback((message:Message)=>{const content=typeof message.content==='string'?{text:message.content,images:[]}:message.content as UserContent;const parts=splitReply(content.text);setReplyTarget(parts.quote?{id:message.id,text:parts.fullQuote}:null);composerHandle.current?.setDraft(parts.text,content.images||[],true);},[]);
  const editQuestion=useCallback((message:Message)=>{reuse(message);setEditing(message);},[reuse]);
  const editPrevious=useCallback((index:number)=>{const previous=messagesRef.current.slice(0,index).reverse().find(m=>m.role==='user');if(previous)editQuestion(previous);},[editQuestion]);
  const editLastUser=useCallback(()=>{const previous=messagesRef.current.slice().reverse().find(m=>m.role==='user');if(previous)editQuestion(previous);},[editQuestion]);
  const retryAnswer=useCallback((index:number)=>{const currentMessages=messagesRef.current;const previous=currentMessages.slice(0,index).reverse().find(message=>message.role==='user');if(previous){const content=userContent(previous);void send(content.text,content.images,'',false,previous,{command:content.command??null,style:currentMessages[index].response_style==='tutor'?'balanced':currentMessages[index].response_style??answerStyleRef.current});}},[send]);
  async function exportChat(){try{await window.chemez.saveText(messages.map(message=>`## ${message.role==='user'?'You':'ChemEZ'}\n\n${message.role==='assistant'?answerText(message.content as Block[]):typeof message.content==='string'?message.content:(message.content as UserContent).text}`).join('\n\n---\n\n'));}catch(e){setError(errorMessage(e));}}
  const choose=useCallback((text:string)=>{composerHandle.current?.setText(text,true);},[]);
  const replyTo=useCallback((message:Message)=>{const text=message.role==='user'?userContent(message).text:answerText(message.content as Block[]);setReplyTarget({id:message.id,text:text.slice(0,1200)});composerHandle.current?.expandAndFocus();},[]);
  const onPreview=useCallback((image:ImageAttachment)=>{setPreview(image);setZoom(100);},[]);
  const onOpenSettings=useCallback(()=>{
    if(trialLeftRef.current!==null){
      setSignIn({googleReady:googleReadyRef.current,canClose:true,error:trialLeftRef.current===0?TRIAL_OVER:undefined});
      return;
    }
    setSettings(true);
  },[]);
  const onPublikOwnKey=useCallback(()=>setSignIn({googleReady:googleReadyRef.current,canClose:true,error:'To use your own key, sign in with Google or email.'}),[]);
  const onOpenSignIn=useCallback((err?:string)=>setSignIn({googleReady:googleReadyRef.current,canClose:true,error:err}),[]);
  const onOpenDictation=useCallback(()=>setDictationOpen(true),[]);
  const onCancelEdit=useCallback(()=>setEditing(null),[]);
  const onLatest=useCallback(()=>{
    follows.current=true;
    showJumpRef.current=false;
    const element=scroll.current;
    if(element){
      element.style.overflowAnchor='none';
      element.scrollTo({top:element.scrollHeight,behavior:'instant'});
    }
  },[]);

  // True when the answer being generated belongs to the chat on screen.
  const here=busy&&(runCid!==null?runCid===cid:activity.current===runActivity.current);

  const onFreshHome=onWeb&&showingWelcome&&cid===null&&!library&&!study.open&&!searchOpen&&!settings&&!appearance&&!accountOpen&&!signIn&&!aboutYouOpen&&!levelOpen;

  return <>
    <div className="ambient" aria-hidden="true"/>
    <GlassEdges mode={glassMode}/>
    <UpdateCard/>
    <div className={'app-shell'+(collapsed?' sidebar-collapsed':'')}>
      <aside className="sidebar" ref={menuRef}>
        <a className="brand" href={onFreshHome?'https://researchbyayan.github.io/ChemEZ/':'#'} aria-label="ChemEZ home" title={onFreshHome?'Visit ChemEZ website':'New conversation'} onClick={event=>{if(onFreshHome){const main=event.currentTarget.closest('.app-shell')?.querySelector('main');if(main&&main.scrollTop>4){event.preventDefault();main.scrollTo({top:0,behavior:'smooth'});return;}return;}event.preventDefault();newChat();}}>
          <Logo mini/><Wordmark/>
        </a>
        <button className="new-chat" aria-label="New conversation" title="New conversation" onClick={newChat}><i className="fas fa-plus" aria-hidden="true"/><span className="new-chat-label">New conversation</span></button>
        <button className="navigation-action" aria-label="Search all chats" title="Search messages and structures · ⌘/Ctrl K" onClick={()=>setSearchOpen(true)}><i className="fas fa-search" aria-hidden="true"/><span>Search chats</span><kbd>⌘ K</kbd></button>
        <button className="navigation-action" aria-pressed={library} onClick={()=>setLibrary(!library)} title="Browse saved chemistry diagrams"><i className="fas fa-atom" aria-hidden="true"/><span>Structure library</span></button>
        <button className="navigation-action" aria-pressed={study.open} onClick={()=>openStudy()} title="Flashcards, quizzes, step-by-step help and your progress"><i className="fas fa-graduation-cap" aria-hidden="true"/><span>Study</span></button>
        {(conversations.length>0||folders.length>0)&&<div className="sidebar-folders" aria-label="Folders">
          <div className="sidebar-folders-head">
            <button type="button" className="sidebar-folders-toggle" aria-expanded={foldersOpen} onClick={()=>setFoldersOpen(v=>!v)}>
              <span>Folders</span>
              <i className={'fas '+(foldersOpen?'fa-chevron-down':'fa-chevron-right')} aria-hidden="true"/>
            </button>
            <button type="button" className="sidebar-folders-add" aria-label="New folder" title="New folder" onClick={()=>setFolderDialogOpen(true)}>
              <i className="fas fa-plus" aria-hidden="true"/>
            </button>
          </div>
          {foldersOpen&&folders.map(folder=><div key={folder} className={'sidebar-folder-row'+(activeFolder===folder?' selected':'')}>
            <button type="button" className="sidebar-folder-btn" onClick={()=>setActiveFolder(activeFolder===folder?'':folder)}>
              <i className={activeFolder===folder?'fas fa-folder-open':'far fa-folder'} aria-hidden="true"/>
              <span>{folder}</span>
            </button>
            <button type="button" className="sidebar-folder-del" aria-label={`Remove folder ${folder}`} onClick={()=>removeFolder(folder)}>×</button>
          </div>)}
        </div>}
        <nav aria-label="Conversation history" className="history">
          {visibleChats.map((conversation,index)=><Fragment key={conversation.id}>{(index===0||historyGroup(visibleChats[index-1])!==historyGroup(conversation))&&<h2>{historyGroup(conversation)}</h2>}<div className={'history-item '+(cid===conversation.id?'selected':'')}>
            <button onClick={()=>void open(conversation.id)} title={conversation.title}><span>{conversation.pinned&&<i className="fas fa-thumbtack" aria-label="Pinned"/>}{busy&&conversation.id===runCid&&<span className="running-dot" role="status" aria-label="Answer in progress"/>}{conversation.title}</span></button>
            <button className="chat-menu-trigger" aria-label={`Actions for ${conversation.title}`} aria-expanded={chatMenu===conversation.id} onClick={event=>openChatMenu(conversation.id,event.currentTarget)}><i className="fas fa-ellipsis-h" aria-hidden="true"/></button>
            {chatMenu===conversation.id&&createPortal(<div ref={chatMenuRef} className="chat-menu floating" style={chatMenuPlace} role="menu" aria-label="Chat actions"><button role="menuitem" onClick={()=>{setRenaming(conversation);setRenameTitle(conversation.title);setChatMenu(null);}}><i className="fas fa-pen" aria-hidden="true"/>Rename</button><button role="menuitem" onClick={()=>void updateChat(conversation,conversation.title,!conversation.pinned)}><i className="fas fa-thumbtack" aria-hidden="true"/>{conversation.pinned?'Unpin':'Pin'}</button><button role="menuitem" disabled={busy} onClick={()=>void archiveChat(conversation)}><i className={'fas '+(conversation.archived?'fa-undo':'fa-archive')} aria-hidden="true"/>{conversation.archived?'Restore':'Archive'}</button>{folders.length>0&&<div className="chat-menu-folders" role="group" aria-label="Move to folder">{folders.map(f=><button key={f} role="menuitem" onClick={()=>assignFolder(conversation.id,chatFolders[conversation.id]===f?'':f)}><i className={chatFolders[conversation.id]===f?'fas fa-folder-open':'far fa-folder'} aria-hidden="true"/>{chatFolders[conversation.id]===f?`Remove from ${f}`:`Move to ${f}`}</button>)}</div>}<button role="menuitem" className="danger-action" aria-label={`Delete ${conversation.title}`} disabled={busy} onClick={()=>setDeleting(conversation)}><i className="fas fa-trash-alt" aria-hidden="true"/>Delete</button></div>,document.querySelector('.app-shell')||document.body)}
          </div></Fragment>)}
          {conversations.length===0&&<p className="history-empty">Your conversations will appear here.</p>}
          {conversations.length>0&&visibleChats.length===0&&<p className="history-empty">{search?'No matching chats.':archived?'No archived chats.':'No recent chats. Check Archived chats below.'}</p>}
        </nav>
        {(archived||conversations.some(chat=>chat.archived))&&<button className="navigation-action" aria-pressed={archived} onClick={()=>{setArchived(!archived);setSearch('');setChatMenu(null);}}><i className="fas fa-archive" aria-hidden="true"/><span>{archived?'Back to chats':'Archived chats'}</span></button>}
        <button className="navigation-action account-entry" aria-label="Account" title="Account settings" onClick={()=>{if(accountMethod&&accountMethod!=='test')setAccountOpen(true);else setSignIn({googleReady,canClose:true});}}><i className="far fa-user-circle" aria-hidden="true"/><span>{accountProfile?.name||aboutYouName||(trialLeft!==null?'Sign In':'Account')}</span></button>
        <button className="appearance-trigger" aria-label="Settings" title="Settings" onClick={()=>setAppearance(true)}><i className="fas fa-cog" aria-hidden="true"/><span>Settings</span></button>
      </aside>
      <main>
        <header ref={topbar} className="topbar">
          <button className="sidebar-toggle" aria-label={collapsed?'Expand sidebar':'Collapse sidebar'} title={collapsed?'Expand sidebar':'Collapse sidebar'} onClick={()=>setCollapsed(!collapsed)}><i className="fas fa-columns" aria-hidden="true"/></button>
          <span className="conversation-title">{conversations.find(conversation=>conversation.id===cid)?.title||'New conversation'}</span>
          <button className="mobile-search icon-action" aria-label="Find a chat" onClick={()=>setSearchOpen(true)}><i className="fas fa-search" aria-hidden="true"/></button>
          {cid&&messages.length>0&&<button className="export-chat study-from-chat" aria-label="Make flashcards from this chat" title="Make flashcards or a quiz from this chat" disabled={busy} onClick={()=>openStudy('practice',{mode:'generate'})}><i className="fas fa-layer-group" aria-hidden="true"/><span>Study this chat</span></button>}
          {messages.length>0&&<button className="export-chat" aria-label="Export conversation" title="Export conversation as Markdown" disabled={busy} onClick={()=>void exportChat()}><i className="fas fa-file-export" aria-hidden="true"/></button>}
          <button className="settings-trigger" aria-label="Model settings" title={config.config?`${config.config.model} · Manage model and API`:'Connect your API'} disabled={busy} onClick={onOpenSettings}>
            <span>{config.config?.model.split('/').pop()||'Choose a model'}</span>
            <i className="fas fa-chevron-down" aria-hidden="true"/>
          </button>
          <BugButton/>
          {!['darwin','web'].includes(window.chemez?.platform||'')&&<div className="window-controls" aria-label="Window controls">
            <button aria-label="Minimize window" title="Minimize" onClick={()=>void window.chemez.windowAction('minimize')}><i className="fas fa-minus" aria-hidden="true"/></button>
            <button aria-label="Maximize or restore window" title="Maximize or restore" onClick={()=>void window.chemez.windowAction(nativeFullscreen?'toggle-fullscreen':'toggle-maximize')}><i className="far fa-square" aria-hidden="true"/></button>
            <button className="window-close" aria-label="Close window" title="Close" onClick={()=>void window.chemez.windowAction('close')}><i className="fas fa-times" aria-hidden="true"/></button>
          </div>}
        </header>
        <DesktopPromo show={onWeb&&!signIn&&!aboutYouOpen&&!settings&&!appearance&&!accountOpen&&!levelOpen}/>
        <div ref={scroll} className="conversation-scroll">
          {messages.length===0?<section className="welcome">
            <div className="hero-mark"><Logo/></div>
            <h1 aria-label="Chemistry, clearer.">Chemistry, <HeroWord/></h1>
            <p>Structures, reactions, and step-by-step explanations.</p>
          </section>:<MessageList
            messages={messages}
            busy={busy}
            status={status}
            copied={copied}
            endRef={end}
            onEdit={editQuestion}
            onPreview={onPreview}
            onChoose={choose}
            onOpenSettings={onOpenSettings}
            onPublikOwnKey={onPublikOwnKey}
            onEditPrevious={editPrevious}
            onRetry={retryAnswer}
            onReply={replyTo}
            onCopy={copy}
          />}
        </div>
        {messages.length>0&&<ChatScrollbar target={scroll} onLatest={onLatest}/>}
        <ChatComposer
          handleRef={composerHandle}
          cid={cid}
          messages={messages}
          showingWelcome={showingWelcome}
          busy={busy}
          here={here}
          config={config}
          answerStyle={answerStyle}
          onAnswerStyle={setAnswerStyle}
          composerDocked={composerDocked}
          editing={editing}
          onCancelEdit={onCancelEdit}
          replyTarget={replyTarget}
          onReplyTarget={setReplyTarget}
          followupHints={followupHints}
          trialLeft={trialLeft}
          error={error}
          onError={setError}
          onToast={dictationNotice}
          onOpenSettings={onOpenSettings}
          onOpenSignIn={onOpenSignIn}
          onOpenDictation={onOpenDictation}
          onEditLastUser={editLastUser}
          scrollRef={scroll}
          showJumpRef={showJumpRef}
          onSend={send}
        />
        {showingWelcome&&<HomeStart needsService={config!==STARTING_CONFIG&&!(config.ready??config.has_key)} paused={study.open||settings||appearance||!!signIn} onConnect={onOpenSettings} onStudy={(tab,section='flashcards')=>openStudy(tab,{section})}/>}
      </main>
      {library&&<Suspense fallback={null}><StructureLibrary onClose={()=>setLibrary(false)} onOpen={id=>{void open(id);if(window.innerWidth<1200)setLibrary(false);}} onUse={text=>{choose(text);if(window.innerWidth<1200)setLibrary(false);}} busy={busy} revision={`${busy}-${messages.length}-${conversations.map(chat=>chat.id+chat.updated).join(',')}`}/></Suspense>}
      {study.open&&<Suspense fallback={null}><StudyWindow tab={study.tab} onTab={tab=>setStudy(current=>({...current,tab,mode:'review',topic:''}))} mode={study.mode} topic={study.topic} section={study.section} launchKey={study.launchKey} conversationId={cid} connected={!!(config.ready??config.has_key)} busy={busy} level={level||'undergraduate'} onClose={closeStudy} onConnect={onOpenSettings}/></Suspense>}
      {appearance&&<Dialog title="Settings" className="settings-window" onClose={()=>setAppearance(false)}><div className="settings-layout">
        <nav className="settings-tabs" aria-label="Settings sections">{([['general','General','fa-graduation-cap'],['appearance','Appearance','fa-adjust'],['diagrams','Diagrams','fa-project-diagram'],['model','Model & API','fa-key'],['about','About','fa-info-circle']] as const).map(([id,label,icon])=><button type="button" key={id} aria-current={settingsTab===id?'page':undefined} onClick={()=>setSettingsTab(id)}><i className={'fas '+icon} aria-hidden="true"/>{label}</button>)}</nav>
        <div className="settings-pane">
          {settingsTab==='general'&&<section aria-label="General"><div className="setting-row"><div><b>Chemistry level</b><small>Sets vocabulary and depth of every answer.</small></div><button type="button" className="setting-value" onClick={()=>setLevelOpen(true)}>{LEVELS[level||'undergraduate'].short}<i className="fas fa-chevron-right" aria-hidden="true"/></button></div><div className="setting-row"><div><b id="followup-hints-label">Follow Up</b><small>Suggest a likely next question in the message box (Tab to use it).</small></div><button type="button" role="switch" aria-checked={followupHints} aria-labelledby="followup-hints-label" className="toggle-switch" onClick={()=>{const next=!followupHints;setFollowupHints(next);localStorage.setItem('chemez-followup-hints',next?'on':'off');}}><span className="toggle-knob"/><span className="toggle-text">{followupHints?'On':'Off'}</span></button></div><div className="setting-row"><div><b>Report a Bug</b><small>Share feedback or report a problem with ChemEZ.</small></div><button type="button" className="setting-value" onClick={()=>{setAppearance(false);window.setTimeout(openBugReport,0);}}>Report a Bug<i className="fas fa-chevron-right" aria-hidden="true"/></button></div></section>}
          {settingsTab==='appearance'&&<section aria-label="Appearance"><div className="setting-row"><div><b id="composer-dock-label">Dock chatbox at bottom</b><small>Turn off to float the chatbox over answers and reply near an earlier question.</small></div><button type="button" role="switch" aria-checked={composerDocked} aria-labelledby="composer-dock-label" className="toggle-switch" onClick={()=>setComposerDocked(value=>!value)}><span className="toggle-knob"/><span className="toggle-text">{composerDocked?'On':'Off'}</span></button></div>{!onWeb&&<div className="setting-row"><div><b id="native-fullscreen-label">Windowed maximize</b><small>Fill the desktop while keeping the menu bar and taskbar. Turn off to use native fullscreen.</small></div><button type="button" role="switch" aria-checked={!nativeFullscreen} aria-labelledby="native-fullscreen-label" className="toggle-switch" onClick={()=>{const next=!nativeFullscreen;setNativeFullscreen(next);localStorage.setItem('chemez-native-fullscreen',next?'on':'off');}}><span className="toggle-knob"/><span className="toggle-text">{nativeFullscreen?'Off':'On'}</span></button></div>}<div className="setting-row"><div><b id="glass-effects-label">Glass effects</b><small>Glass edges and highlights on cards and panels.</small></div><button type="button" role="switch" aria-checked={glassMode==='on'} aria-labelledby="glass-effects-label" className="toggle-switch" onClick={()=>setGlassMode(glassMode==='on'?'off':'on')}><span className="toggle-knob"/><span className="toggle-text">{glassMode==='on'?'On':'Off'}</span></button></div>{!onWeb&&<div className="setting-row stacked"><label htmlFor="glass"><b>Background opacity</b><span>{glass}%</span></label><input id="glass" type="range" min="50" max="100" value={glass} onChange={event=>setGlass(Number(event.target.value))}/><small>{reducedTransparency?'System Reduce Transparency is enabled. Translucency works; desktop blur is disabled.':'Desktop blur uses your system’s transparency settings.'}</small></div>}</section>}
          {settingsTab==='diagrams'&&<section aria-label="Diagrams"><DiagramPreferences inline/></section>}
          {settingsTab==='model'&&<section aria-label="Model and API"><div className="setting-row"><div><b>Model</b><small>{config.config?config.config.model:'Not connected'}</small></div><button type="button" className="setting-value" disabled={busy} onClick={()=>{setAppearance(false);onOpenSettings();}}>Manage model &amp; API key<i className="fas fa-chevron-right" aria-hidden="true"/></button></div></section>}
          {settingsTab==='about'&&<Suspense fallback={<p role="status">Loading About…</p>}><About onReportBug={()=>{setAppearance(false);window.setTimeout(openBugReport,0);}}/></Suspense>}
        </div>
      </div></Dialog>}
      {settings&&<Suspense fallback={null}><Settings publikOnly={accountMethod==='publik'} level={level||'undergraduate'} onLevel={chooseLevel} initial={config} onClose={()=>setSettings(false)} onSave={setConfig}/></Suspense>}
      {folderDialogOpen&&<Dialog title="New folder" onClose={()=>{setFolderDialogOpen(false);setNewFolderName('');}}><form className="rename-form" onSubmit={event=>{event.preventDefault();addFolder(newFolderName);}}><input autoFocus aria-label="Folder name" maxLength={32} placeholder="e.g. Organic I, Gen Chem, Exam Prep" value={newFolderName} onChange={event=>setNewFolderName(event.target.value)}/><div><button type="button" onClick={()=>{setFolderDialogOpen(false);setNewFolderName('');}}>Cancel</button><button type="submit" disabled={!newFolderName.trim()}>Create</button></div></form></Dialog>}
      {renaming&&<Dialog title="Rename conversation" onClose={()=>setRenaming(null)}><form className="rename-form" onSubmit={event=>{event.preventDefault();void updateChat(renaming,renameTitle.trim());}}><input autoFocus aria-label="Conversation name" maxLength={80} value={renameTitle} onChange={event=>setRenameTitle(event.target.value)}/><div><button type="button" onClick={()=>setRenaming(null)}>Cancel</button><button type="submit" disabled={!renameTitle.trim()}>Save</button></div></form></Dialog>}
      {deleting&&<Dialog title="Delete chat?" className="confirm-dialog" onClose={()=>setDeleting(null)}><p className="confirm-text">“{deleting.title}” and its saved diagrams will be {onWeb?'permanently removed':'removed from this Mac'}. This can’t be undone.</p><div className="confirm-actions"><button type="button" autoFocus onClick={()=>setDeleting(null)}>Cancel</button><button type="button" className="danger" onClick={()=>void remove(deleting.id)}>Delete</button></div></Dialog>}
      {searchOpen&&<Dialog title="Search chats" className="search-dialog" onClose={()=>{setSearchOpen(false);setSearch('');}}><label className="search-field"><i className="fas fa-search" aria-hidden="true"/><input autoFocus aria-label="Search messages and structures" maxLength={200} placeholder="Find explanations, molecules, or SMILES…" value={search} onChange={event=>setSearch(event.target.value)}/></label><p className="muted">Search includes messages, structures and archived conversations.</p><div className="search-results" aria-busy={searching}>{searchError?<p role="alert">{searchError}</p>:searching?<p role="status">Searching…</p>:search.trim()&&results.length===0?<p>No matching messages.</p>:(search.trim()?results:conversations.slice(0,12)).map(chat=><button key={chat.id} disabled={busy} onClick={()=>void open(chat.id)}><i className={'fas '+(chat.archived?'fa-archive':'fa-comment-alt')} aria-hidden="true"/><span><strong>{chat.title}</strong><small>{chat.snippet||new Date(chat.updated).toLocaleDateString()}</small></span>{chat.archived&&<em>Archived</em>}</button>)}</div></Dialog>}
      {accountOpen&&!signIn&&!aboutYouOpen&&<AccountDialog method={accountMethod} name={aboutYouName} email={accountEmail} profile={accountProfile} level={level||'undergraduate'} onEditProfile={()=>{setAccountOpen(false);setAboutYouDismissible(true);setAboutYouOpen(true);}} onSwitchMethod={()=>{setAccountOpen(false);setSignIn({googleReady,canClose:true});}} onOpenLegal={kind=>setLegalOpen(kind)} onSignOut={()=>{void window.chemez.signOut?.().then(()=>signedOut()).catch(e=>setError(errorMessage(e)));}} sessionExpired={sessionExpired} onChatsDeleted={()=>{newChat();void refresh().catch(e=>setError(errorMessage(e)));}} onAccountDeleted={message=>{const deleted=accountKey.current;signedOut(message);if(deleted)forgetFolders(deleted);}} onClose={()=>setAccountOpen(false)}/>}
      {signIn&&<SignIn googleReady={signIn.googleReady} onDone={signedIn} onSignedOut={signedOut} onOpenLegal={kind=>setLegalOpen(kind)} onSignOut={signIn.canClose&&accountMethod&&window.chemez.signOut?async()=>{await window.chemez.signOut?.();signedOut();}:undefined} initialError={signIn.error} onClose={signIn.canClose?()=>setSignIn(null):undefined}/>}
      {aboutYouOpen&&!signIn&&<AboutYou initialName={aboutYouName} initialLevel={level||'undergraduate'} initialProfile={aboutYouDismissible?accountProfile:null} onDone={aboutYouDone} onBlocked={signedOut} onOpenLegal={kind=>setLegalOpen(kind)} onClose={aboutYouDismissible?()=>setAboutYouOpen(false):undefined} onSignOut={window.chemez.signOut?()=>{void window.chemez.signOut?.().then(()=>signedOut()).catch(e=>setError(errorMessage(e)));}:undefined}/>}
      {accountProfile&&accountProfile.consent_version!==LEGAL_VERSION&&!signIn&&!aboutYouOpen&&!accountOpen&&<Dialog title="We updated our Terms & Privacy Policy" onClose={()=>{}} dismissible={false} className="legal-dialog">
        <p className="level-intro">Please review and accept version {LEGAL_VERSION} to keep using ChemEZ.</p>
        <div className="account-actions">
          <button type="button" className="account-action-btn" onClick={()=>setLegalOpen('terms')}><i className="fas fa-file-contract account-action-icon" aria-hidden="true"/><span>Read Terms of Use</span><i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/></button>
          <button type="button" className="account-action-btn" onClick={()=>setLegalOpen('privacy')}><i className="fas fa-shield-alt account-action-icon" aria-hidden="true"/><span>Read Privacy Policy</span><i className="fas fa-chevron-right account-action-chevron" aria-hidden="true"/></button>
        </div>
        <div className="account-actions account-actions-footer">
          <button type="button" className="sign-in-pill-primary" onClick={()=>{const updated={...accountProfile,consent_version:LEGAL_VERSION,consent_at:new Date().toISOString()};void window.chemez.saveProfile?.(updated).then(saved=>{if(saved.ok)setAccountProfile(updated);else setToast({text:saved.message||'Your choice could not be saved. Try again.'});}).catch(e=>setToast({text:errorMessage(e)}));}}>Accept and continue</button>
          <button type="button" className="account-action-btn" onClick={()=>{void window.chemez.signOut?.().then(()=>signedOut()).catch(e=>setError(errorMessage(e)));}}>Log out</button>
        </div>
      </Dialog>}
      {legalOpen&&<LegalModal kind={legalOpen} onClose={()=>setLegalOpen(null)}/>}
      {levelOpen&&!signIn&&!aboutYouOpen&&<LevelChooser current={level} onChoose={chooseLevel} onClose={()=>{if(!level)chooseLevel('undergraduate');else setLevelOpen(false);}}/>}
      {preview&&<Dialog title="Image preview" className="image-dialog" onClose={()=>setPreview(null)}><div className="image-viewer"><img style={{width:`${zoom}%`}} src={preview.dataUrl||`data:${preview.mime};base64,${preview.data}`} alt="Attached image"/></div><label className="zoom-control">Zoom <input type="range" aria-label="Image zoom" min="50" max="200" step="10" value={zoom} onChange={event=>setZoom(Number(event.target.value))}/><span>{zoom}%</span></label></Dialog>}
      <EngineSetup onReady={()=>loadStartup(true)}/>
      <DictationSetup open={dictationOpen} onOpenChange={setDictationOpen} onNotice={dictationNotice}/>
      {onWeb&&serverWaking&&<div className="toast server-waking" role="status"><i className="fas fa-circle-notch fa-spin" aria-hidden="true"/><span>Waking up the server…</span></div>}
      {toast&&<div className="toast" role="status"><span>{toast.text}</span>{toast.undo&&<button onClick={()=>{toast.undo?.();setToast(null);}}>Undo</button>}<button aria-label="Dismiss notification" onClick={()=>setToast(null)}><i className="fas fa-times" aria-hidden="true"/></button></div>}
    </div>
  </>;
}
