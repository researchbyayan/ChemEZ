import {describe,it,expect} from 'vitest';
import {chemScripts,mathDelimiters,safeMath} from './scripts';
describe('plain-text sub and superscripts',()=>{
  it('turns mechanism names, formulas and charges into math',()=>{
    expect(chemScripts('a typical S_N2 reaction')).toBe('a typical $\\mathrm{S_{N}}$2 reaction');
    expect(chemScripts('S\\_N1 and H_2O')).toBe('$\\mathrm{S_{N}}$1 and $\\mathrm{H_{2}}$O');
    expect(chemScripts('the Br^- ion and Fe^{3+}')).toBe('the $\\mathrm{Br^{-}}$ ion and $\\mathrm{Fe^{3+}}$');
  });
  it('joins mechanism names however they were spelled',()=>{
    for(const text of ['S N2','S$_N$2','S_{N}2','S_N2'])expect(chemScripts(text)).toBe('$\\mathrm{S_{N}}$2');
  });
  it('leaves code, existing math and ordinary words alone',()=>{
    for(const text of ['`snake_case`','$S_N2$','file_name and x_value','see section 2^nd'])expect(chemScripts(text)).toBe(text);
  });
});

describe('plain formulas in prose',()=>{
  it('typesets real formulas with mhchem',()=>{
    expect(chemScripts('an alkyl halide (e.g., CH₃Cl) and AlCl₃.')).toBe('an alkyl halide (e.g., $\\ce{CH3Cl}$) and $\\ce{AlCl3}$.');
    expect(chemScripts('With only HCl, nothing happens')).toBe('With only $\\ce{HCl}$, nothing happens');
    expect(chemScripts('sulfate SO₄²⁻ ions')).toBe('sulfate $\\ce{SO4^{2-}}$ ions');
    expect(chemScripts('44 | CO₂− |')).toBe('44 | $\\ce{CO2^{-}}$ |');
    expect(chemScripts('the H2O+ ion and NH4+')).toBe('the $\\ce{H2O^{+}}$ ion and $\\ce{NH4^{+}}$');
  });
  it('leaves words, abbreviations and existing math alone',()=>{
    for(const text of ['OK, I see','Use CO and NO carefully? No.','NMR and IR spectra','$\\ce{H2O}$','Benzene does not react'])expect(chemScripts(text)).toBe(text);
  });
});

describe('charges written as plain + or −',()=>{
  it('lifts a trailing sign after a formula into a superscript charge',()=>{
    expect(chemScripts('44 | CO₂− |')).toBe('44 | $\\ce{CO2^{-}}$ |');
    expect(chemScripts('the H2O+ ion and NH4+')).toBe('the $\\ce{H2O^{+}}$ ion and $\\ce{NH4^{+}}$');
  });
  it('leaves molecular-ion notation and hyphenated words alone',()=>{
    for(const text of ['62 (M+)','C=C double bond'])expect(chemScripts(text)).toBe(text);
    expect(chemScripts('a H2O-soluble salt')).toBe('a $\\ce{H2O}$-soluble salt');
  });
});

describe('charges typed without a caret',()=>{
  it('reads the last digit of a common ion as its charge',()=>{
    const ions={'Fe2+':'Fe^{2+}','Fe3+':'Fe^{3+}','Ca2+':'Ca^{2+}','Al3+':'Al^{3+}','Pb4+':'Pb^{4+}','SO42-':'SO4^{2-}','CO32−':'CO3^{2-}','PO43-':'PO4^{3-}','Cr2O72-':'Cr2O7^{2-}','S2-':'S^{2-}','Se2-':'Se^{2-}','P3-':'P^{3-}','Fe2⁺':'Fe^{2+}','SO42⁻':'SO4^{2-}','Cr2O7^2-':'Cr2O7^{2-}','C2O4^{2-}':'C2O4^{2-}','CH3COO^-':'CH3COO^{-}','SO4^2-':'SO4^{2-}','MnO4-':'MnO4^{-}','NH4+':'NH4^{+}','H3O+':'H3O^{+}'};
    for(const [typed,tex] of Object.entries(ions))expect(chemScripts(`the ${typed} ion`),typed).toBe(`the $\\ce{${tex}}$ ion`);
    expect(chemScripts('Fe2+/Fe3+')).toBe('$\\ce{Fe^{2+}}$/$\\ce{Fe^{3+}}$');
  });
  it('keeps atom counts in molecules, molecular ions and written subscripts',()=>{
    const kept={'H2+':'H2^{+}','O2-':'O2^{-}','I3-':'I3^{-}','N3-':'N3^{-}','N2+':'N2^{+}','NO2-':'NO2^{-}','NO3-':'NO3^{-}','Fe₂⁺':'Fe2^{+}','SO4':'SO4','Fe2O3':'Fe2O3'};
    for(const [typed,tex] of Object.entries(kept))expect(chemScripts(`the ${typed} one`),typed).toBe(`the $\\ce{${tex}}$ one`);
  });
});

describe('formulas with a coefficient',()=>{
  it('typesets every species of an ionic equation',()=>{
    expect(chemScripts('MnO4- + 8H+ + 5Fe2+ -> Mn2+ + 5Fe3+ + 4H2O')).toBe('$\\ce{MnO4^{-}}$ + 8$\\ce{H^{+}}$ + 5$\\ce{Fe^{2+}}$ -> $\\ce{Mn^{2+}}$ + 5$\\ce{Fe^{3+}}$ + 4$\\ce{H2O}$');
    expect(chemScripts('2Cr2O7^2-')).toBe('2$\\ce{Cr2O7^{2-}}$');
  });
  it('leaves spectra, orbitals and other numbers alone',()=>{
    for(const text of ['¹H NMR 3.7 (3H, s), 1H-NMR','13C NMR','a 4N+2 rule','3D and 2p6','CAS 50-78-2'])expect(chemScripts(text)).toBe(text);
    // A power of ten is a number, not a species: no \ce, which would set it as a formula.
    expect(chemScripts('10^-3 mol')).toBe('$10^{-3}$ mol');
  });
});

describe('maths delimiters',()=>{
  it('rewrites LaTeX delimiters as the dollars this renderer reads',()=>{
    // remark-math parses only dollars, so \( \) and \[ \] reached the page as their own source.
    expect(mathDelimiters('\\(x = 2\\)')).toBe('$x = 2$');
    expect(mathDelimiters('\\[E = 1.16\\]')).toBe('$$E = 1.16$$');
    expect(mathDelimiters('1. Moles: \\(n = MV = 0.00500\\,\\text{mol}\\)')).toBe('1. Moles: $n = MV = 0.00500\\,\\text{mol}$');
  });
  it('repairs mismatched and doubled delimiters',()=>{
    // Real answers: a Nernst result and an acid-base equation that both failed to render.
    expect(mathDelimiters('4. Result:\n\\[E=1.16\\ \\text{V}\\)')).toBe('4. Result:\n$$E=1.16\\ \\text{V}$$');
    expect(mathDelimiters('\\(x = 2\\]')).toBe('$x = 2$');
    expect(mathDelimiters('\\($\\ce{CH3COOH + OH^- -> CH3COO^- + H2O}$\\)')).toBe('$\\ce{CH3COOH + OH^- -> CH3COO^- + H2O}$');
    expect(mathDelimiters('\\[$\\ce{N2 + 3H2 <=> 2NH3}$\\]')).toBe('$\\ce{N2 + 3H2 <=> 2NH3}$');
  });
  it('drops an empty pair instead of printing stray dollars',()=>{
    // "3. Neutralisation: \( \)" appeared in real answers; "$ $" would show the dollars.
    expect(mathDelimiters('3. Neutralisation: \\( \\)')).toBe('3. Neutralisation: ');
    expect(mathDelimiters('Cold dilute NaOH: \\[ \\]')).toBe('Cold dilute NaOH: ');
  });
  it('leaves text without maths, and code, untouched',()=>{
    for(const text of ['$\\ce{H2O}$','no maths at all'])expect(mathDelimiters(text)).toBe(text);
    expect(chemScripts('`\\(not maths\\)`')).toBe('`\\(not maths\\)`');
  });
});

describe('what the renderer finally receives',()=>{
  // The earlier repair produced valid LaTeX that this renderer silently ignored, so the check
  // that matters is not the string but whether every piece of maths reaches KaTeX and renders.
  const mathIn=(text:string)=>[...text.matchAll(/\$\$([\s\S]+?)\$\$|\$([^$\n]+)\$/g)].map(m=>m[1]??m[2]);
  it('leaves no LaTeX delimiter behind and renders what it produces',async()=>{
    const katex=(await import('katex')).default;
    await import('katex/contrib/mhchem');
    const answers=[
      '1. Moles of AgNO3: \\(n = MV = 0.200\\,\\text{mol L}^{-1} \\times 0.0250\\,\\text{L}\\)',
      '4. Substitution: \\[T = \\frac{-92.2}{-0.1987} = 464.0\\ \\text{K}\\]',
      'Cell reaction: \\[\\text{Zn}(s)+\\text{Cu}^{2+}(aq)\\rightarrow\\text{Zn}^{2+}(aq)\\]',
      'epsilon = 9200 L mol^-1 cm^-1, lambda = 9.0×10^-10 m',
      'the Br^- ion, Fe^{3+}, and a typical S_N2 reaction',
    ];
    for(const answer of answers){
      const out=chemScripts(answer);
      expect(out,answer).not.toMatch(/\\[[(\])]/);
      const pieces=mathIn(out);
      expect(pieces.length,answer).toBeGreaterThan(0);
      for(const piece of pieces)expect(()=>katex.renderToString(piece,{throwOnError:true,strict:false}),piece).not.toThrow();
    }
  });
});

describe('maths that cannot parse',()=>{
  it('repairs an extra brace and a trailing backslash',()=>{
    // Both from real answers: a rate expression and a Hammett constant.
    expect(safeMath('$\\text{Rate} \\approx k_1[\\text{R-X}] }$')).toBe('$\\text{Rate} \\approx k_1[\\text{R-X}] $');
    expect(safeMath('$\\rho\\$')).toBe('$\\rho$');
  });
  it('closes a brace the model left open',()=>{
    expect(safeMath('$\\frac{1}{2$')).toBe('$\\frac{1}{2}$');
  });
  it('shows the working as text rather than a red parse error',()=>{
    // Nothing can be done with an invented command, so the learner reads it instead of an error.
    expect(safeMath('$\\notacommand{x}$')).toBe('\\notacommand{x}');
  });
  it('leaves sound maths and ordinary dollars alone',()=>{
    for(const text of ['$\\ce{H2O}$','$$E = mc^2$$','it costs $5 and $7 each'])expect(safeMath(text)).toBe(text);
  });
});
