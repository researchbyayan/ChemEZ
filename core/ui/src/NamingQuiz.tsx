import {useEffect, useRef, useState} from 'react';
import {studyRequest, type StudyRequest} from './TutorBar';
import './naming.css';

type Group = {id:string; label:string; count:number};
type Question = {id:string; svg:string; formula:string; options:string[] | null};
type Style = 'choose' | 'type';
type Quiz = {id:string; label:string; style:Style; questions:Question[]};
type Result = {question_id:string; correct:boolean; answer:string; correct_index:number|null;
  also:string[]; common:string[]; reason:string; note:string};
type Score = {correct:number; total:number; score:number};
type Props = {active:boolean; initialTopic?:string; request?:StudyRequest; onResultsChanged?:()=>void};

export function topicGroup(groups:Group[], topic='') {
  const label = topic.replace(/^IUPAC naming:\s*/i,'').trim().toLowerCase();
  return groups.find(g=>g.label.toLowerCase()===label)?.id ?? 'all';
}

export function Structure({svg,formula,scale=2}:Pick<Question,'svg'|'formula'> & {scale?:number}) {
  const width = Number(svg.match(/<svg[^>]*?\swidth=['"]([\d.]+)(?:px)?['"]/)?.[1]);
  return <figure className="naming-picture">
    <img style={width ? {width:width*scale} : undefined} alt="Structure of the compound to name" src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)}/>
    <figcaption>{formula}</figcaption>
  </figure>;
}

export default function NamingQuiz({active, initialTopic, request=studyRequest, onResultsChanged}:Props) {
  const [groups,setGroups] = useState<Group[]>();
  const [reload,setReload] = useState(0);
  const [group,setGroup] = useState('all');
  const [style,setStyle] = useState<Style>('choose');
  const [count,setCount] = useState(5);
  const [quiz,setQuiz] = useState<Quiz>();
  const [index,setIndex] = useState(0);
  const [results,setResults] = useState<Result[]>([]);
  const [score,setScore] = useState<Score>();
  const [answer,setAnswer] = useState('');
  const [choice,setChoice] = useState<number>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const question = quiz?.questions[index];
  const result = results[index];
  const expired = /this quiz is no longer open/i.test(error);

  useEffect(()=>{
    let current = true;
    setError('');
    request<{groups:Group[]}>('listNaming').then(data=>{
      if (current) setGroups(data.groups ?? []);
    }).catch(()=>{if(current) setError('The groups could not load. Try again.');});
    return ()=>{current=false;};
  },[request,reload]);

  useEffect(()=>{if(groups) setGroup(topicGroup(groups,initialTopic));},[groups,initialTopic]);

  useEffect(()=>{
    if(!active || busy || !root.current) return;
    const target = root.current.querySelector<HTMLElement>('[data-focus]');
    if(question || error) target?.focus({preventScroll:true});
    if((result || error) && !score) target?.scrollIntoView({block:'nearest'});
    else if(question) root.current.closest('.study-body')?.scrollTo({top:0});
  },[active,busy,question,result,score,error]);

  async function run(action:()=>Promise<void>, message:string) {
    if(lock.current) return;
    lock.current=true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch(e) {
      setError(/this quiz is no longer open/i.test(String(e))
        ? 'This quiz is no longer open. Start a new one.' : message);
    } finally {lock.current=false; setBusy(false);}
  }

  function reset(next?:Quiz) {
    setQuiz(next);
    setScore(undefined);
    setResults([]);
    setIndex(0);
    setAnswer('');
    setChoice(undefined);
    setError('');
  }

  function start() {
    void run(async()=>{
      const next = await request<Quiz>('startNaming',{group,style,count});
      if(!next.questions.length) throw new Error();
      reset(next);
    },'The quiz could not start. Try again.');
  }

  function check(selected=choice) {
    if(!quiz || !question || result || expired || lock.current) return;
    if(question.options ? selected===undefined : !answer.trim()) return;
    setChoice(selected);
    void run(async()=>{
      const grade = await request<Result>('answerNaming',{
        id:quiz.id, question_id:question.id,
        ...(question.options ? {selected_index:selected} : {answer:answer.trim()})
      });
      setResults(previous=>[...previous,grade]);
    },'Your answer could not be checked. Try again.');
  }

  function advance() {
    if(!quiz || !result || score || lock.current || expired) return;
    if(index+1<quiz.questions.length) {
      setIndex(index+1);
      setAnswer('');
      setChoice(undefined);
    } else void run(async()=>{
      setScore(await request<Score>('completeNaming',{id:quiz.id}));
      onResultsChanged?.();
    },'Your score could not be saved. Try again.');
  }

  useEffect(()=>{
    if(!active || !question || score || expired) return;
    function key(event:KeyboardEvent) {
      if(event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement;
      if(target.closest?.('input,textarea,select,[contenteditable]')) return;
      if(event.key==='Enter' && root.current?.contains(target) && target.closest('button')) {
        if(event.repeat) event.preventDefault();
        return;
      }
      if(!result && question?.options && /^[1-4]$/.test(event.key)) {
        event.preventDefault();
        if(!event.repeat && !error) check(Number(event.key)-1);
      }
    }
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });

  const all = {id:'all',label:'All Groups',count:groups?.reduce((sum,g)=>sum+g.count,0)};
  return <div className="study-review naming" ref={root} hidden={!active}>
    <header className="study-header"><h3>Diagram Quiz</h3></header>
    {error && <div role="alert">{error}</div>}
    {expired ? <button data-focus className="study-primary" disabled={busy} onClick={start}>Start a New Quiz</button>
    : !groups?.length ? error || groups ?
      <div>{groups && <p>Sign in to ChemEZ to load the groups.</p>}
        <button data-focus className="study-primary" onClick={()=>{setGroups(undefined);setReload(reload+1);}}>Try Again</button></div>
      : <div role="status">Loading groups…</div>
    : !quiz ? <div className="naming-setup">
      <fieldset disabled={busy}><legend>Group</legend>
        {[all,...groups].map(g=><button key={g.id} className="study-pill" aria-pressed={group===g.id}
          onClick={()=>setGroup(g.id)}>{g.label} <span>{g.count}</span></button>)}
      </fieldset>
      <fieldset disabled={busy}><legend>Answer format</legend>
        {(['choose','type'] as const).map(s=><button key={s} className="study-pill" aria-pressed={style===s}
          onClick={()=>setStyle(s)}>{s==='choose'?'Choose the Name':'Type the Name'}</button>)}
      </fieldset>
      <fieldset disabled={busy}><legend>Number of questions</legend>
        {[5,10,15].map(n=><button key={n} className="study-pill" aria-pressed={count===n} onClick={()=>setCount(n)}>{n}</button>)}
      </fieldset>
      <div className="study-actions"><button data-focus className="study-primary" disabled={busy} onClick={start}>{busy?'Drawing structures…':error?'Try Again':'Start'}</button></div>
    </div>
    : score ? <>
      <div data-focus tabIndex={-1} role="status" className="study-score">
        <strong>{Math.round(score.score*100)}%</strong>
        <span>{score.correct} of {score.total} correct. Saved to your progress.</span>
      </div>
      {score.correct===score.total ? <p>You got every name right.</p> : <h4>Names to Review</h4>}
      {results.map((r,i)=>!r.correct && <div className="naming-miss" key={r.question_id}>
        <Structure {...quiz.questions[i]} scale={0.9}/>
        <div><strong>{r.answer}</strong><p>{r.reason}</p></div>
      </div>)}
      <div className="study-actions">
        <button className="study-ghost" disabled={busy} onClick={()=>reset()}>Choose Another Group</button>
        <button className="study-primary" disabled={busy} onClick={start}>Try Again</button>
      </div>
    </> : question && <>
      <div className="study-card-meta" role="status" tabIndex={-1} data-focus={!!question.options && !result && !error || undefined}>
        <span>Question {index+1} of {quiz.questions.length}</span><span>{quiz.label}</span>
      </div>
      <div className="study-progress-bar" role="progressbar" aria-label="Quiz progress"
        aria-valuenow={index+1} aria-valuemin={0} aria-valuemax={quiz.questions.length}>
        <div className="study-progress-fill" style={{width:(index+1)*100/quiz.questions.length+'%'}}/>
      </div>
      <Structure {...question}/>
      {question.options ? <>
        <div className="study-options">
          {question.options.map((name,i)=>{
            const right = result?.correct_index===i;
            const wrong = !!result && !right && choice===i;
            const locked = busy || !!result || !!error;
            return <button key={i} className={'study-option'+(right?' correct':wrong?' wrong':'')}
              aria-disabled={locked} tabIndex={locked?-1:0} onClick={()=>{if(!locked) check(i);}}>
              <span className="study-letter">{'ABCD'[i]}</span>
              <span>{name}</span>
              {right && <span className="study-option-note"><i className="fas fa-check" aria-hidden="true"/> Correct answer</span>}
              {(wrong || (error && !result && choice===i)) && <span className="study-option-note">Your answer</span>}
            </button>;
          })}
        </div>
        {error && !result && <div className="study-actions">
          <button data-focus className="study-primary" onClick={()=>check()}>Try Again</button>
        </div>}
      </> : <form onSubmit={e=>{e.preventDefault();check();}}>
        <label>IUPAC name<input data-focus={!result || undefined} value={answer} maxLength={200} autoComplete="off"
          spellCheck={false} readOnly={busy || !!result || !!error} onChange={e=>setAnswer(e.target.value)}/></label>
        {!result && <button className="study-primary" disabled={busy || !answer.trim()}>{error?'Try Again':'Check'}</button>}
      </form>}
      <div role="status" aria-atomic="true">{result &&
        <div className={'study-feedback '+(result.correct?'correct':'wrong')}>
          <strong>{result.correct?'Correct':'Not quite'}</strong>
          {result.note && <div>{result.note}</div>}
          <strong>{result.answer}</strong>
          {!!result.also.length && <div>Also accepted: {result.also.join(', ')}</div>}
          <div>{result.reason}</div>
          {!!result.common.length && <div>Everyday name: {result.common.join(', ')}</div>}
        </div>}
      </div>
      {result && <div className="study-actions">
        <button data-focus className="study-primary" disabled={busy} onClick={advance}>
          {error?'Try Again':index+1===quiz.questions.length?'Finish':'Next'}</button>
      </div>}
    </>}
  </div>;
}
