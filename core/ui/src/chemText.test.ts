import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import {ChemText,Formula} from './Blocks';
import {caretCharges,formulaText,plainChem,spectralAssignment} from './chemText';
const reagent=(text:string)=>renderToStaticMarkup(createElement(ChemText,{text})).replace(/<\/?span>/g,'');
const formula=(value:string)=>renderToStaticMarkup(createElement(Formula,{value}));
describe('charges in reaction cards',()=>{
  it('raises the whole charge of a common ion',()=>{
    expect(reagent('Fe2+')).toBe('Fe<sup>2+</sup>');
    expect(reagent('SO42-')).toBe('SO<sub>4</sub><sup>2−</sup>');
    expect(reagent('5Fe2+, H2SO4')).toBe('5Fe<sup>2+</sup>, H<sub>2</sub>SO<sub>4</sub>');
    expect(reagent('Cr2O7^2-')).toBe('Cr<sub>2</sub>O<sub>7</sub><sup>2−</sup>');
  });
  it('keeps what was already right',()=>{
    expect(reagent('H3O+')).toBe('H<sub>3</sub>O<sup>+</sup>');
    expect(reagent('MnO4-')).toBe('MnO<sub>4</sub><sup>−</sup>');
    expect(reagent('Et2O')).toBe('Et<sub>2</sub>O');
    expect(reagent('E2 with NaOH')).toBe('E2 with NaOH');
  });
});
describe('formulas from RDKit',()=>{
  it('writes the number before the sign',()=>{
    expect(formula('Fe+2')).toBe('Fe<sup>2+</sup>');
    expect(formula('O4S-2')).toBe('O<sub>4</sub>S<sup>2−</sup>');
    expect(formula('C2H3O2-')).toBe('C<sub>2</sub>H<sub>3</sub>O<sub>2</sub><sup>−</sup>');
    expect(formula('C7H6O3')).toBe('C<sub>7</sub>H<sub>6</sub>O<sub>3</sub>');
  });
});
describe('plain text in drawings and copied answers',()=>{
  it('raises ion charges and leaves the rest as it was',()=>{
    expect(plainChem('Fe2+')).toBe('Fe²⁺');
    expect(plainChem('SO42-')).toBe('SO₄²⁻');
    expect(plainChem('$\\text{AlCl}_3$')).toBe('AlCl₃');
    expect(plainChem('CH3OH -> H2')).toBe('CH₃OH → H₂');
    expect(formulaText('CH4BrO-')).toBe('CH₄BrO⁻');
    expect(spectralAssignment('35Cl')).toBe('³⁵Cl');
    for(const text of ['H2+','O2-','C7H5O+','C2-C3','[M-H]-'])expect(caretCharges(text)).toBe(text);
  });
});
