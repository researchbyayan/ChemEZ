import {useEffect,useState} from 'react';
import './home.css';

type Tab='practice'|'guide'|'progress';
type Section='flashcards'|'quizzes'|'naming';

/* The pictures are drawn at 180 x 120 and rest in their finished state, so they also read well with Reduce Motion on. */

/** Phenol on the front, its name on the back. */
const Flashcard=()=><span className="home-flip">
  <span className="home-face"><svg viewBox="0 0 108 88" fill="none">
    <g className="home-bonds"><path d="M47 14 64.3 24V44L47 54 29.7 44V24ZM64.3 24 77 16.7"/><path d="M47.6 19.2 59.4 26M59.4 42 47.6 48.8M34.2 40.6V27.4"/></g>
    <text x="78.5" y="18.5" className="home-atom">OH</text><text x="54" y="76" textAnchor="middle" className="home-note">What is this?</text>
  </svg></span>
  <span className="home-face is-back"><svg viewBox="0 0 108 88">
    <text x="54" y="42" textAnchor="middle" className="home-name">Phenol</text><text x="54" y="59" textAnchor="middle" className="home-note">C₆H₅OH</text>
  </svg></span>
</span>;

const OPTIONS=[['A','CH₃CHO'],['B','CH₃OH'],['C','CH₃OCH₃']] as const;
/** Ethanal, methanol and methoxymethane: only B is an alcohol. */
const Quiz=()=><svg viewBox="0 0 180 120" fill="none">
  <text x="90" y="21" textAnchor="middle" className="home-ask">Which is an alcohol?</text>
  {OPTIONS.map(([letter,formula],index)=><g key={letter} transform={`translate(28 ${31+index*27})`}>
    <rect width="124" height="22" rx="7" className="home-option"/>
    {letter==='B'&&<g className="home-right"><rect width="124" height="22" rx="7"/><path d="m104 11.5 3.6 3.6 6.4-7.2"/></g>}
    <text x="12" y="15" className="home-letter">{letter}</text><text x="30" y="15" className="home-formula">{formula}</text>
  </g>)}
</svg>;

/** SN1: 2-bromo-2-methylpropane, the tert-butyl cation, then 2-methylpropan-2-ol. */
const Steps=()=><svg viewBox="0 0 180 120" fill="none">
  <g className="home-step s1"><path className="home-bonds" d="M31 51V34M31 51H14M31 51H48M31 51V68"/><text x="31" y="30" textAnchor="middle" className="home-atom">Br</text></g>
  <g className="home-step s2"><path className="home-bonds" d="M90 51V34M90 51 75.3 59.5M90 51 104.7 59.5"/><circle cx="100" cy="42" r="5.2" className="home-charge"/><path className="home-plus" d="M97.4 42h5.2M100 39.4v5.2"/></g>
  <g className="home-step s3"><path className="home-bonds" d="M149 51V34M149 51H132M149 51H166M149 51V68"/><text x="145" y="30" className="home-atom">OH</text></g>
  <path className="home-arrow" d="M55 51h11m-4-3.5 4 3.5-4 3.5M113 51h11m-4-3.5 4 3.5-4 3.5"/>
  <path className="home-track" d="M31 94H149"/><path className="home-line" d="M31 94H149"/>
  {[31,90,149].map((x,index)=><g key={x}><circle cx={x} cy="94" r="9" className="home-dot"/><circle cx={x} cy="94" r="9" className={'home-dot-lit d'+(index+1)}/><text x={x} y="97.6" textAnchor="middle" className={'home-number n'+(index+1)}>{index+1}</text></g>)}
</svg>;

const TOPICS=[['Acids and bases',118],['Bonding',88],['Kinetics',40]] as const;
const Bars=()=><svg viewBox="0 0 180 120" fill="none">{TOPICS.map(([topic,width],index)=><g key={topic} transform={`translate(22 ${16+index*32})`}>
  <text y="9" className="home-topic">{topic}</text><rect y="15" width="136" height="8" rx="4" className="home-track-bar"/>
  <rect y="15" width={width} height="8" rx="4" className={'home-bar b'+(index+1)}/>
</g>)}</svg>;

const Naming=()=><svg viewBox="0 0 180 120" fill="none">
  <path className="home-bonds" d="M45 69 75 52 105 69 135 52 M75 52V18"/>
  <g className="home-right">
    <rect x="34" y="82" width="112" height="22" rx="8"/>
    <text className="home-formula" x="90" y="97" textAnchor="middle">2-methylbutane</text>
  </g>
</svg>;

const CARDS:{id:string;title:string;about:string;tab:Tab;section?:Section;Picture:()=>React.JSX.Element}[]=[
  {id:'flashcards',title:'Flashcards',about:'Learn any topic and review it on time',tab:'practice',section:'flashcards',Picture:Flashcard},
  {id:'quizzes',title:'Quizzes',about:'Test yourself on any topic',tab:'practice',section:'quizzes',Picture:Quiz},
  {id:'naming',title:'IUPAC Quiz',about:'Name the structure you see',tab:'practice',section:'naming',Picture:Naming},
  {id:'guide',title:'Guide Me',about:'Work through a problem step by step',tab:'guide',Picture:Steps},
  {id:'progress',title:'Progress',about:'See which topics need more work',tab:'progress',Picture:Bars},
];

/** Study, one click away on the empty home screen. `paused` stops the pictures while a window covers them. */
export default function HomeStart({needsService,paused,onConnect,onStudy}:{needsService:boolean;paused:boolean;onConnect:()=>void;onStudy:(tab:Tab,section?:Section)=>void}){
  const [hidden,setHidden]=useState(()=>document.hidden);
  useEffect(()=>{const change=()=>setHidden(document.hidden);document.addEventListener('visibilitychange',change);return()=>document.removeEventListener('visibilitychange',change);},[]);
  return <section className={'home-start'+(paused||hidden?' is-paused':'')} aria-label="Study">
    {needsService&&<div className="home-connect"><i className="fas fa-plug" aria-hidden="true"/><p>Connect an AI service to ask questions and make new cards. Saved cards work without one.</p><button type="button" onClick={onConnect}>Connect a service</button></div>}
    <div className="home-cards">{CARDS.map(({id,title,about,tab,section,Picture})=><button type="button" key={id} className="home-card" onClick={()=>onStudy(tab,section)}>
      <span className={'home-picture is-'+id} aria-hidden="true"><Picture/></span>
      <span className="home-text"><b>{title}</b><small>{about}</small></span>
    </button>)}</div>
  </section>;
}
