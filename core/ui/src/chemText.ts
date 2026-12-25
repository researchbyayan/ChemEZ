// Plain-text chemistry formatting shared by the drawings, popovers and copied answers.
const subscripts='₀₁₂₃₄₅₆₇₈₉',superscripts='⁰¹²³⁴⁵⁶⁷⁸⁹';
const sub=(digits:string)=>digits.replace(/\d/g,d=>subscripts[Number(d)]);
const sup=(text:string)=>text.replace(/\d/g,d=>superscripts[Number(d)]).replace(/\+/g,'⁺').replace(/-/g,'⁻');
// IUPAC names start with a capital letter after locants and italic prefixes: "2-Acetyloxybenzoic acid", "tert-Butanol", "N,N-Dimethylformamide".
export const displayName=(name:string)=>name.replace(/^((?:[\d\s,'′]+-|\([^)]*\)-|[A-Z\d,'′]+-|(?:n|sec|tert|cis|trans|o|m|p|endo|exo)-)*)([a-z])/,(_,prefix:string,letter:string)=>prefix+letter.toUpperCase());
// Charges typed without a caret: in "Fe2+" and "SO42-" the last digit belongs to the charge, not the formula.
// Only charges these ions really have, so H2+, O2-, N3- and I3- keep their atom counts.
const METAL_CHARGES:Record<string,string>={
  2:' Be Mg Ca Sr Ba Ra Ti V Cr Mn Fe Co Ni Cu Zn Pd Cd Sn Pt Hg Pb ',
  3:' Al Sc Ti V Cr Mn Fe Co Ga Y Ru Rh In La Ce Au Tl Bi ',
  4:' Ti V Mn Zr Sn Ce Hf Pt Pb Th U ',
};
const NEGATIVE=/^(S|Se|Te|SO3|SO4|S2O3|CO3|C2O4|SiO3|CrO4|Cr2O7|HPO4|HPO3)(2)$|^(P|PO4|PO3|AsO4)(3)$/;
export function typedCharge(token:string,charge:string):[string,string]{
  const sign=/^[+⁺]$/.test(charge)?'+':/^[-−⁻]$/.test(charge)?'-':'';
  if(!sign)return [token,charge];
  const metal=sign==='+'&&token.match(/^([A-Z][a-z]?)([234])$/);
  if(metal&&METAL_CHARGES[metal[2]].includes(` ${metal[1]} `))return [metal[1],metal[2]+sign];
  const ion=sign==='-'&&token.match(NEGATIVE);
  return ion?[ion[1]||ion[3],(ion[2]||ion[4])+sign]:[token,charge];
}
// "5Fe2+ and SO42-" -> "5Fe^2+ and SO4^2-", so what follows can raise the whole charge.
export const caretCharges=(text:string)=>text.replace(/(?<![A-Za-z\\{])((?:[A-Z][a-z]?\d*)+)([+\-−⁺⁻])(?![\w+\-−])/g,(whole,token:string,charge:string)=>{
  const [body,value]=typedCharge(token,charge);
  return value===charge?whole:`${body}^${value}`;
});
// C7H6O3 -> C₇H₆O₃, CH4BrO- -> CH₄BrO⁻
export function formulaText(formula:string){
  const match=formula.match(/^(.*?)([+-])(\d*)$/);
  return match?sub(match[1])+sup(match[3]+match[2]):sub(formula);
}
// Reagent text without LaTeX: "$\text{AlCl}_3$" -> "AlCl₃", "CH3OH" -> "CH₃OH".
// Plain-text arrows and symbols, after markdown-simplechem (MIT): "<=>" ⇌, "<->" ↔ (resonance), "->" →, "hnu" hν.
const ARROWS:[RegExp,string][]=[[/<=>|<>/g,'⇌'],[/<->/g,'↔'],[/->/g,'→'],[/=>/g,'⇒'],[/\bhnu\b/g,'hν']];
export const chemArrows=(text:string)=>ARROWS.reduce((value,[pattern,glyph])=>value.replace(pattern,glyph),text);
export function plainChem(text:string){
  text=caretCharges(chemArrows(text));
  return text.replace(/\\(?:text|mathrm|ce|mathbf|textbf)\{([^{}]*)\}/g,'$1').replace(/_\{?([0-9]+)\}?/g,(_,d:string)=>sub(d)).replace(/\^\{?([0-9+-]+)\}?/g,(_,d:string)=>sup(d))
    .replace(/\\(?:rightarrow|to)\b/g,'→').replace(/\\Delta\b/g,'Δ').replace(/[$\\{}]/g,'').replace(/([A-Z][a-z]?|\))(\d+)/g,(_,atom:string,d:string)=>atom+sub(d));
}

// Resolve formula-only captions from exact, common diatomic structures; never infer isomers.
export function moleculeCaption(smiles:string,label:string,formula?:string){
  const known:Record<string,string>={ClCl:'Chlorine',BrBr:'Bromine',II:'Iodine',FF:'Fluorine','O=O':'Oxygen','N#N':'Nitrogen','[H][H]':'Hydrogen'};
  const normalize=(value:string)=>value.replace(/[₀-₉]/g,d=>String(subscripts.indexOf(d))).replace(/\s/g,'').toLowerCase();
  if(known[smiles]&&(!label||normalize(label)===normalize(formula||'')||normalize(label)===normalize(smiles)))return known[smiles];
  return formula&&normalize(label)===normalize(formula)?formulaText(formula):label;
}

export function spectralAssignment(text:string){
  return plainChem(text.replace(/(?<![A-Za-z0-9])(13|35|37|79|81)(C|Cl|Br)(?=\d|\b)/g,(_,mass:string,element:string)=>sup(mass)+element))
    .replace(/\]([+-])/g,(_,sign:string)=>']'+sup(sign));
}
