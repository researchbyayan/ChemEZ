import katex from 'katex';
import 'katex/contrib/mhchem';
import {typedCharge} from './chemText';
// Plain-text sub/superscripts the model writes ("S_N2", "H_2O", "Br^-", "Fe^{3+}") become inline math,
// so they render as real subscripts and superscripts. Code and existing math are left alone.
const PROTECTED=/(```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/;
const SUB=/(^|[^\w\\$])([A-Za-z]{1,2})\\?_(\{[^{}\n]{1,8}\}|[A-Za-z](?![a-z])|\d+)/g;
// Bases: a symbol or short unit ("Br", "mol", "cm"), a plain number ("10^-10", "2^3"), or a
// closing bracket. Exponents may lead with their sign ("10^-34") or trail it ("Fe^3+").
const SUP=/(^|[^\w\\$])([A-Za-z]{1,6}\d*|\d+(?:\.\d+)?|\))\^(\{[^{}\n]{1,8}\}|[+\-−]\d+(?![\w])|\d*[+\-−](?![\w])|\d+)/g;
const group=(value:string)=>value.startsWith('{')?value:'{'+value.replace('−','-')+'}';
// S_N1/S_N2/S_NAr however the model spelled them ("S N2", "S$_N$2", "S_{N}2") reach one form first.
const MECHANISM=/\bS\s?(?:\$\s*)?(?:\\?_\s*)?(?:\{\s*)?(?:\\mathrm\{)?N(?:\})?(?:\s*\})?(?:\s*\$)?\s?(1|2|Ar|i)\b/g;
// Plain chemical formulas in prose ("CH3Cl", "AlCl₃", "NaCl", "SO₄²⁻") are typeset with mhchem.
// A token counts only when every symbol is a real element and it has a count, a charge, or a
// two-letter element among several (so "OK", "CO" in a sentence's caps, or "I" stay as text).
const ELEMENTS=new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu'.split(' '));
const SUBSCRIPT='₀₁₂₃₄₅₆₇₈₉',SUPERSCRIPT='⁰¹²³⁴⁵⁶⁷⁸⁹';
// A leading number is the coefficient in an equation ("5Fe2+", "4H2O") and stays outside the formula.
const FORMULA=/(?<![\w$\\{])(\d{1,3})?((?:\((?:[A-Z][a-z]?[0-9₀-₉]*)+\)[0-9₀-₉]*|[A-Z][a-z]?[0-9₀-₉]*){1,8})([⁰-⁹¹²³]*[⁺⁻]|[+\-−](?![\w+\-−]))?(?![\w])/g;
function formula(token:string,charge:string|undefined){
  if(charge)[token,charge]=typedCharge(token,charge);
  const symbols=token.match(/[A-Z][a-z]?/g)||[];
  if(!symbols.length||!symbols.every(symbol=>ELEMENTS.has(symbol))||/[a-z]{2}/.test(token.replace(/[A-Z][a-z]/g,'X')))return null;
  const counted=/[0-9₀-₉]/.test(token),twoLetter=symbols.some(symbol=>symbol.length===2);
  if(!counted&&!charge&&!(twoLetter&&symbols.length>=2))return null;
  const plain=token.replace(/[₀-₉]/g,d=>String(SUBSCRIPT.indexOf(d)));
  const sign=charge?charge.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g,d=>String(SUPERSCRIPT.indexOf(d))).replace('⁺','+').replace('⁻','-').replace('−','-').replace('^',''):'';
  return `$\\ce{${plain}${sign?'^{'+sign+'}':''}}$`;
}
// "Cr2O7^2-", "CH3COO^-": a caret charge after a whole formula. Single symbols ("Br^-") are left to SUP.
const CARET=/(?<![\w$\\{])(\d{1,3})?((?:[A-Z][a-z]?\d*){2,8}|[A-Z][a-z]?\d+)\^(?:\{(\d*[+\-−])\}|(\d*[+\-−])(?![\w]))/g;
// Models mismatch LaTeX delimiters ("\\[E=1.16\\ V\\)") and wrap maths that is already maths
// ("\\($\\ce{CH3COOH -> CH3COO^-}$\\)"). KaTeX then shows a red error instead of the equation,
// so the line a learner most needs is the one that fails to render. Both are repaired here.
const WRAPPED=/\\([[(])\s*(\$[^$]+\$)\s*\\[\])]/g;
const MISMATCHED=/\\\[([\s\S]{1,400}?)\\\)|\\\(([\s\S]{1,400}?)\\\]/g;
// An empty pair is left when the model opens maths and writes nothing in it. Shown as "$ $" it
// would print two stray dollars, so it goes entirely.
// "\\[4pt]" is a line break with spacing inside an aligned block, not an opening delimiter, so
// every delimiter below is matched only when it is not itself preceded by a backslash.
const EMPTY=/(?<!\\)\\\(\s*\\\)|(?<!\\)\\\[\s*\\\]/g;
// A stray opener or closer left over from maths the model delimited inconsistently. Inside the
// dollars it would be a parse error, and KaTeX prints those in red where the working should be.
const ORPHAN=/(?<!\\)\\[[\]()]/g;
// This app renders maths with remark-math, which reads only dollar delimiters. LaTeX written
// with \( \) or \[ \] is therefore printed as its own source, backslashes and all, and that is
// exactly the line a learner needs. Rewrite both into the dollars the renderer understands.
const DISPLAY=/(?<!\\)\\\[([\s\S]{1,2000}?)(?<!\\)\\\]/g;
const INLINE=/(?<!\\)\\\(([\s\S]{1,2000}?)(?<!\\)\\\)/g;
export function mathDelimiters(text:string){
  return text.replace(WRAPPED,(_m,_open,inner)=>inner)
    .replace(MISMATCHED,(_m,display,inline)=>display===undefined?`\\(${inline}\\)`:`\\[${display}\\]`)
    .replace(EMPTY,'')
    .replace(DISPLAY,(_m,inner)=>`$$${inner.trim()}$$`)
    .replace(INLINE,(_m,inner)=>`$${inner.trim()}$`)
    .replace(ORPHAN,'');
}
// Models sometimes write maths that cannot parse: a brace too many, a backslash left at the end.
// KaTeX prints those in red where the working should be, which is worse than showing nothing
// clever. Each expression is checked here, repaired where the repair is obvious, and otherwise
// shown as plain text. The page never carries a parse error.
const MATH=/\$\$([\s\S]+?)\$\$|\$([^$\n]+)\$/g;
const checked=new Map<string,string|null>();
function balanced(tex:string){
  let depth=0,out='';
  for(let i=0;i<tex.length;i++){
    const character=tex[i],escaped=tex[i-1]==='\\'&&tex[i-2]!=='\\';
    if(character==='{'&&!escaped)depth++;
    else if(character==='}'&&!escaped){if(!depth)continue;depth--;}  // a closer with no opener
    out+=character;
  }
  return out+'}'.repeat(depth);
}
function usable(tex:string){
  if(checked.has(tex))return checked.get(tex)!;
  let result:string|null=null;
  for(const candidate of [tex,balanced(tex.replace(/\\+$/,'').trim())]){
    try{katex.renderToString(candidate,{throwOnError:true,strict:false});result=candidate;break;}catch{/* try the repair */}
  }
  if(checked.size>500)checked.clear();
  checked.set(tex,result);
  return result;
}
export function safeMath(text:string){
  return text.replace(MATH,(whole,display,inline)=>{
    const tex=display??inline,fixed=usable(tex);
    if(fixed!==null)return display===undefined?`$${fixed}$`:`$$${fixed}$$`;
    // Only unwrap what was meant to be maths: a pair of dollars around ordinary words or a
    // price is left as the writer typed it.
    return /\\/.test(tex)?tex:whole;
  });
}
export function chemScripts(text:string){
  // Code keeps its backslashes, so the delimiters are rewritten outside it only.
  text=text.split(PROTECTED).map((part,index)=>index%2?part:mathDelimiters(part)).join('');
  text=text.replace(MECHANISM,'S_N$1');
  text=text.split(PROTECTED).map((part,index)=>index%2?part:part.replace(CARET,(whole,count,token,braced,bare)=>{const math=formula(token,'^'+(braced||bare));return math?(count||'')+math:whole;})).join('');
  return text.split(PROTECTED).map((part,index)=>index%2?part:part
    .replace(SUB,(_m,before,base,sub)=>`${before}$\\mathrm{${base}_${group(sub)}}$`)
    .replace(SUP,(_m,before,base,sup)=>{
      const body=/^\d+(?:\.\d+)?$/.test(base)?`${base}^${group(sup)}`  // a power of ten, not a species
        :/\d/.test(base)?`\\ce{${base}^${group(sup)}}`:`\\mathrm{${base}^${group(sup)}}`;
      return `${before}$${body}$`;
    })).join('')
    // Second pass, outside any math just produced: plain formulas.
    .split(PROTECTED).map((part,index)=>index%2?part:part.replace(FORMULA,(whole,count,token,charge)=>{const math=formula(token,charge);return math?(count||'')+math:whole;})).join('')
    .split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part,index)=>index%2?part:safeMath(part)).join('');
}
