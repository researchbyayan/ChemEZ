"""Bounded, offline calculations. Heavy helpers load only for matching requests."""
import math
import re
from fractions import Fraction
from functools import lru_cache


def significant(value, digits=4):
    """A number written the way a chemist would: 253.3 kPa, 0.25 g, never 253.3125 or 2.5e+02."""
    if value == 0 or not math.isfinite(value):
        return f'{value:g}'
    places = digits - 1 - math.floor(math.log10(abs(value)))
    if not -4 < places < 12:
        return f'{value:.{digits}g}'
    text = f'{round(value, places):.{max(places, 0)}f}'
    return text.rstrip('0').rstrip('.') if '.' in text else text


def formula_info(text):
    if len(text)>100 or not re.fullmatch(r'[A-Za-z0-9()[\].]+',text):
        raise ValueError('Use a neutral molecular formula of at most 100 characters.')
    if any(int(number)>10000 for number in re.findall(r'\d+',text)):
        raise ValueError('Formula atom counts are too large.')
    from molmass import Formula
    f=Formula(text)
    composition=f.composition().asdict()
    return {'formula':f.formula,'mass':f.mass,'exact_mass':f.isotope.mass,'composition':{symbol:int(row[0]) for symbol,row in composition.items()}}


# Exact conversion factors to base unit per dimension (verified against pint / SI definitions).
# Bare single letters with ambiguous SI meanings (C=coulomb, F=farad, S=siemens) stay in pint.
_LINEAR_UNITS: dict[str, tuple[str, float]] = {
    # Mass (base: kg)
    'kg': ('mass', 1.0), 'kilogram': ('mass', 1.0), 'kilograms': ('mass', 1.0),
    'g': ('mass', 1e-3), 'gram': ('mass', 1e-3), 'grams': ('mass', 1e-3),
    'mg': ('mass', 1e-6), 'milligram': ('mass', 1e-6), 'milligrams': ('mass', 1e-6),
    'ug': ('mass', 1e-9), 'µg': ('mass', 1e-9), 'μg': ('mass', 1e-9),
    'microgram': ('mass', 1e-9), 'micrograms': ('mass', 1e-9),
    'ng': ('mass', 1e-12), 'nanogram': ('mass', 1e-12), 'nanograms': ('mass', 1e-12),
    'pg': ('mass', 1e-15), 'picogram': ('mass', 1e-15), 'picograms': ('mass', 1e-15),
    't': ('mass', 1e3), 'tonne': ('mass', 1e3), 'tonnes': ('mass', 1e3),
    'lb': ('mass', 0.45359237), 'lbs': ('mass', 0.45359237),
    'pound': ('mass', 0.45359237), 'pounds': ('mass', 0.45359237),
    'oz': ('mass', 0.028349523125), 'ounce': ('mass', 0.028349523125), 'ounces': ('mass', 0.028349523125),
    'amu': ('mass', 1.6605390666e-27), 'Da': ('mass', 1.6605390666e-27),
    'dalton': ('mass', 1.6605390666e-27), 'daltons': ('mass', 1.6605390666e-27),
    'kDa': ('mass', 1.6605390666e-24),
    # Volume (base: L)
    'L': ('volume', 1.0), 'l': ('volume', 1.0),
    'liter': ('volume', 1.0), 'liters': ('volume', 1.0), 'litre': ('volume', 1.0), 'litres': ('volume', 1.0),
    'mL': ('volume', 1e-3), 'ml': ('volume', 1e-3),
    'milliliter': ('volume', 1e-3), 'milliliters': ('volume', 1e-3),
    'millilitre': ('volume', 1e-3), 'millilitres': ('volume', 1e-3),
    'uL': ('volume', 1e-6), 'ul': ('volume', 1e-6), 'µL': ('volume', 1e-6), 'µl': ('volume', 1e-6),
    'μL': ('volume', 1e-6), 'μl': ('volume', 1e-6),
    'microliter': ('volume', 1e-6), 'microliters': ('volume', 1e-6),
    'microlitre': ('volume', 1e-6), 'microlitres': ('volume', 1e-6),
    'nL': ('volume', 1e-9), 'nl': ('volume', 1e-9), 'nanoliter': ('volume', 1e-9), 'nanoliters': ('volume', 1e-9),
    'dL': ('volume', 1e-1), 'dl': ('volume', 1e-1), 'deciliter': ('volume', 1e-1), 'deciliters': ('volume', 1e-1),
    'cL': ('volume', 1e-2), 'cl': ('volume', 1e-2),
    'm3': ('volume', 1e3), 'm^3': ('volume', 1e3), 'm**3': ('volume', 1e3),
    'dm3': ('volume', 1.0), 'dm^3': ('volume', 1.0), 'dm**3': ('volume', 1.0),
    'cm3': ('volume', 1e-3), 'cm^3': ('volume', 1e-3), 'cm**3': ('volume', 1e-3), 'cc': ('volume', 1e-3),
    'mm3': ('volume', 1e-6), 'mm^3': ('volume', 1e-6), 'mm**3': ('volume', 1e-6),
    # Amount of substance (base: mol)
    'kmol': ('amount', 1e3), 'mol': ('amount', 1.0), 'mole': ('amount', 1.0), 'moles': ('amount', 1.0),
    'mmol': ('amount', 1e-3), 'millimole': ('amount', 1e-3), 'millimoles': ('amount', 1e-3),
    'umol': ('amount', 1e-6), 'µmol': ('amount', 1e-6), 'μmol': ('amount', 1e-6),
    'micromole': ('amount', 1e-6), 'micromoles': ('amount', 1e-6),
    'nmol': ('amount', 1e-9), 'nanomole': ('amount', 1e-9), 'nanomoles': ('amount', 1e-9),
    'pmol': ('amount', 1e-12), 'picomole': ('amount', 1e-12), 'picomoles': ('amount', 1e-12),
    'fmol': ('amount', 1e-15), 'femtomole': ('amount', 1e-15), 'femtomoles': ('amount', 1e-15),
    # Molarity (base: mol/L)
    'M': ('molarity', 1.0), 'mol/L': ('molarity', 1.0), 'mol/l': ('molarity', 1.0), 'molar': ('molarity', 1.0),
    'mM': ('molarity', 1e-3), 'mmol/L': ('molarity', 1e-3), 'mmol/l': ('molarity', 1e-3), 'millimolar': ('molarity', 1e-3),
    'uM': ('molarity', 1e-6), 'µM': ('molarity', 1e-6), 'μM': ('molarity', 1e-6),
    'umol/L': ('molarity', 1e-6), 'µmol/L': ('molarity', 1e-6), 'μmol/L': ('molarity', 1e-6), 'micromolar': ('molarity', 1e-6),
    'nM': ('molarity', 1e-9), 'nmol/L': ('molarity', 1e-9), 'nanomolar': ('molarity', 1e-9),
    'pM': ('molarity', 1e-12), 'pmol/L': ('molarity', 1e-12), 'picomolar': ('molarity', 1e-12),
    'fM': ('molarity', 1e-15),
    # Length (base: m)
    'km': ('length', 1e3), 'kilometer': ('length', 1e3), 'kilometers': ('length', 1e3),
    'kilometre': ('length', 1e3), 'kilometres': ('length', 1e3),
    'm': ('length', 1.0), 'meter': ('length', 1.0), 'meters': ('length', 1.0),
    'metre': ('length', 1.0), 'metres': ('length', 1.0),
    'dm': ('length', 1e-1), 'cm': ('length', 1e-2), 'centimeter': ('length', 1e-2), 'centimeters': ('length', 1e-2),
    'mm': ('length', 1e-3), 'millimeter': ('length', 1e-3), 'millimeters': ('length', 1e-3),
    'um': ('length', 1e-6), 'µm': ('length', 1e-6), 'μm': ('length', 1e-6),
    'micrometer': ('length', 1e-6), 'micrometers': ('length', 1e-6), 'micron': ('length', 1e-6), 'microns': ('length', 1e-6),
    'nm': ('length', 1e-9), 'nanometer': ('length', 1e-9), 'nanometers': ('length', 1e-9),
    'pm': ('length', 1e-12), 'picometer': ('length', 1e-12), 'picometers': ('length', 1e-12),
    'angstrom': ('length', 1e-10), 'angstroms': ('length', 1e-10), 'Å': ('length', 1e-10),
    'in': ('length', 0.0254), 'inch': ('length', 0.0254), 'inches': ('length', 0.0254),
    'ft': ('length', 0.3048), 'foot': ('length', 0.3048), 'feet': ('length', 0.3048),
    'yd': ('length', 0.9144), 'yard': ('length', 0.9144), 'yards': ('length', 0.9144),
    'mi': ('length', 1609.344), 'mile': ('length', 1609.344), 'miles': ('length', 1609.344),
    # Pressure (base: Pa)
    'Pa': ('pressure', 1.0), 'pascal': ('pressure', 1.0), 'pascals': ('pressure', 1.0),
    'kPa': ('pressure', 1e3), 'kilopascal': ('pressure', 1e3), 'kilopascals': ('pressure', 1e3),
    'MPa': ('pressure', 1e6), 'megapascal': ('pressure', 1e6),
    'bar': ('pressure', 1e5), 'mbar': ('pressure', 1e2), 'millibar': ('pressure', 1e2),
    'atm': ('pressure', 101325.0), 'atmosphere': ('pressure', 101325.0), 'atmospheres': ('pressure', 101325.0),
    'torr': ('pressure', 101325.0 / 760.0), 'Torr': ('pressure', 101325.0 / 760.0),
    'mmHg': ('pressure', 101325.0 / 760.0),
    'psi': ('pressure', 6894.757293168361),
    # Energy (base: J)
    'J': ('energy', 1.0), 'joule': ('energy', 1.0), 'joules': ('energy', 1.0),
    'kJ': ('energy', 1e3), 'kilojoule': ('energy', 1e3), 'kilojoules': ('energy', 1e3),
    'MJ': ('energy', 1e6), 'mJ': ('energy', 1e-3),
    'cal': ('energy', 4.184), 'calorie': ('energy', 4.184), 'calories': ('energy', 4.184),
    'kcal': ('energy', 4184.0), 'kilocalorie': ('energy', 4184.0), 'kilocalories': ('energy', 4184.0),
    'eV': ('energy', 1.602176634e-19), 'electronvolt': ('energy', 1.602176634e-19),
    'keV': ('energy', 1.602176634e-16), 'MeV': ('energy', 1.602176634e-13),
    'Wh': ('energy', 3600.0), 'kWh': ('energy', 3.6e6),
    # Time (base: s)
    's': ('time', 1.0), 'sec': ('time', 1.0), 'second': ('time', 1.0), 'seconds': ('time', 1.0),
    'ms': ('time', 1e-3), 'millisecond': ('time', 1e-3), 'milliseconds': ('time', 1e-3),
    'us': ('time', 1e-6), 'µs': ('time', 1e-6), 'μs': ('time', 1e-6),
    'microsecond': ('time', 1e-6), 'microseconds': ('time', 1e-6),
    'ns': ('time', 1e-9), 'nanosecond': ('time', 1e-9), 'nanoseconds': ('time', 1e-9),
    'ps': ('time', 1e-12), 'fs': ('time', 1e-15),
    'min': ('time', 60.0), 'minute': ('time', 60.0), 'minutes': ('time', 60.0),
    'h': ('time', 3600.0), 'hr': ('time', 3600.0), 'hour': ('time', 3600.0), 'hours': ('time', 3600.0),
    'd': ('time', 86400.0), 'day': ('time', 86400.0), 'days': ('time', 86400.0),
}
_TEMP_UNITS: dict[str, str] = {
    'K': 'K', 'kelvin': 'K', 'kelvins': 'K',
    'degC': 'C', '°C': 'C', 'celsius': 'C',
    'degF': 'F', '°F': 'F', 'fahrenheit': 'F',
}
_WORD_LOWER_LINEAR = {k.lower(): v for k, v in _LINEAR_UNITS.items() if len(k) >= 4 and k.isalpha()}
_WORD_LOWER_TEMP = {k.lower(): v for k, v in _TEMP_UNITS.items() if len(k) >= 4}


def _fast_lookup(unit: str):
    key = unit.strip()
    if key in _LINEAR_UNITS:
        return _LINEAR_UNITS[key]
    if key in _TEMP_UNITS:
        return ('temperature', _TEMP_UNITS[key])
    low = key.lower()
    if low in _WORD_LOWER_LINEAR:
        return _WORD_LOWER_LINEAR[low]
    if low in _WORD_LOWER_TEMP:
        return ('temperature', _WORD_LOWER_TEMP[low])
    return None


def _fast_convert(value: float, source: str, target: str) -> float | None:
    src = _fast_lookup(source)
    dst = _fast_lookup(target)
    if src is None or dst is None:
        return None
    if src[0] != dst[0]:
        raise ValueError(f'Cannot convert between incompatible dimensions ({source} and {target}).')
    if src[0] == 'temperature':
        s_scale, d_scale = src[1], dst[1]
        if s_scale == d_scale:
            return float(value)
        kelvin = value + 273.15 if s_scale == 'C' else (value + 459.67) * (5.0 / 9.0) if s_scale == 'F' else value
        if d_scale == 'K':
            return float(kelvin)
        if d_scale == 'C':
            return float(kelvin - 273.15)
        return float(kelvin * 9.0 / 5.0 - 459.67)
    return float(value * (src[1] / dst[1]))


@lru_cache(maxsize=1)
def _units():
    from pint import UnitRegistry
    return UnitRegistry(cache_folder=None)


def convert(value,source,target):
    if not math.isfinite(value) or abs(value)>1e100:
        raise ValueError('Value is outside the supported range.')
    for unit in (source,target):
        if len(unit)>60 or not re.fullmatch(r'[A-Za-zµμ°Å0-9 /*^.-]+',unit):
            raise ValueError('Unsupported unit expression.')
        if any(abs(int(n))>12 for n in re.findall(r'[-+]?\d+',unit)):
            raise ValueError('Unit exponents are too large.')
    fast=_fast_convert(value,source,target)
    if fast is not None:
        if not math.isfinite(fast):raise ValueError('Conversion is not finite.')
        return fast
    u=_units()
    converted=u.Quantity(value,source).to(target)
    result=float(converted.magnitude)
    if not math.isfinite(result):raise ValueError('Conversion is not finite.')
    return result


def balance(equation):
    """Unique neutral-species balance using exact rational elimination, not an ML solver."""
    sides=re.split(r'\s*(?:->|→|=)\s*',equation)
    if len(sides)!=2:raise ValueError('Use reactants -> products.')
    species=[side.split('+') for side in sides]
    species=[[re.sub(r'^\d+\s*','',part.strip()) for part in side] for side in species]
    left,right=species;names=left+right
    if not left or not right or not 2<=len(names)<=12:raise ValueError('Use 2 to 12 neutral species.')
    inventory=[formula_info(name)['composition'] for name in names]
    elements=sorted(set().union(*inventory));n=len(names)
    matrix=[[Fraction(counts.get(element,0)*(1 if i<len(left) else -1)) for i,counts in enumerate(inventory)] for element in elements]
    row=0;pivots=[]
    for col in range(n):
        pivot=next((i for i in range(row,len(matrix)) if matrix[i][col]),None)
        if pivot is None:continue
        matrix[row],matrix[pivot]=matrix[pivot],matrix[row]
        divisor=matrix[row][col];matrix[row]=[x/divisor for x in matrix[row]]
        for i in range(len(matrix)):
            if i!=row:
                factor=matrix[i][col];matrix[i]=[a-factor*b for a,b in zip(matrix[i],matrix[row])]
        pivots.append(col);row+=1
        if row==len(matrix):break
    free=[i for i in range(n) if i not in pivots]
    if len(free)!=1:raise ValueError('This equation has no unique balance with the supplied species.')
    values=[Fraction(0)]*n;values[free[0]]=Fraction(1)
    for i,col in reversed(list(enumerate(pivots))):values[col]=-sum(matrix[i][j]*values[j] for j in free)
    scale=math.lcm(*(v.denominator for v in values));coefficients=[int(v*scale) for v in values]
    if all(c<0 for c in coefficients):coefficients=[-c for c in coefficients]
    if any(c<=0 for c in coefficients):raise ValueError('The supplied reactant/product sides cannot be balanced as written.')
    divisor=math.gcd(*coefficients);coefficients=[c//divisor for c in coefficients]
    terms=[(str(c)+' ' if c!=1 else '')+name for c,name in zip(coefficients,names)]
    return ' + '.join(terms[:len(left)])+' → '+' + '.join(terms[len(left):])


def answer(question):
    """Only intercept unambiguous standalone tool requests; leave other tutoring to the model."""
    text=re.sub(r'^\s*/calc\s+','',question,flags=re.I).strip().rstrip('?.')
    if len(text)>350:return None
    # Both units must look like units. ".+?" once swallowed a whole van der Waals problem
    # ("2.00 mol of a gas (a = 1.36 ...) is in 5.00 L at 300 K. Find the pressure in bar"),
    # so the model never saw the question and the learner got a refusal instead of an answer.
    unit=r'[A-Za-zµμ°][A-Za-zµμ°0-9 /*^.-]{0,30}'
    match=re.fullmatch(rf'(?:convert\s+)?([-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s+({unit}?)\s+(?:to|in)\s+({unit})',text,re.I)
    element=re.fullmatch(r'(?:atomic|element) properties (?:of\s+)?([A-Za-z]+)',text,re.I)
    mass=re.fullmatch(r'(?:molar|molecular|exact) mass (?:of\s+)?([A-Z][A-Za-z0-9()[\].]*)',text)
    equation=re.fullmatch(r'(?:balance|balance the equation)\s+([A-Za-z0-9()[\].+ =→>-]+)',text,re.I)
    if not (match or mass or equation or element):return None
    try:
        if element:
            from molmass.elements import ELEMENTS
            name=element[1].lower()
            item=next((e for e in ELEMENTS if e.symbol.lower()==name or e.name.lower()==name),None)
            if item is None:return None
            return (f'**{item.name} ({item.symbol})**. Offline elemental reference from Molmass.\n\n'
                    f'| Property | Value |\n|---|---|\n| Atomic number | {item.number} |\n| Standard atomic weight | {item.mass} |\n| Group / period | {item.group} / {item.period} |\n| Electron configuration | {item.eleconfig} |\n| Electronegativity (Pauling) | {item.eleneg or "Not available"} |')
        if match:
            value=float(match[1]);result=convert(value,match[2],match[3])
            # Keep the figures the learner gave: 2.5 atm is 253 kPa, not 253.3125 kPa.
            return f'Converted locally.\n\n**Answer:** {value:g} {match[2]} = **{significant(result)} {match[3]}**.'
        if mass:
            facts=formula_info(mass[1]);exact=text.startswith('exact')
            value=facts['exact_mass'] if exact else facts['mass']
            shown=f'{value:.4f}' if exact else f'{value:.2f}'
            return f'Calculated locally from the elemental composition of {mass[1]}.\n\n**Answer:** {shown} {"Da (monoisotopic mass)" if exact else "g/mol (average molar mass)"}.'
        result=balance(equation[1])
        return f'Balanced locally by conserving every element with positive integer coefficients:\n\n**Answer:** {result}\n\nAtom balance alone does not establish that a reaction occurs.'
    except Exception:
        return 'This local calculation could not be completed reliably. Check the formula, compatible units, or reactant/product sides. Ionic and underdetermined balances require a more specific question.'


def isotope_table(formula):
    """Natural-abundance singly charged molecular-ion envelope, not fragmentation."""
    facts=formula_info(formula)
    if sum(facts['composition'].values())>200:return None
    from molmass import Formula
    rows=sorted(Formula(formula).spectrum().asdict().values(),key=lambda entry:-entry[2])[:20]
    rows=sorted((row for row in rows if row[2]>=.1),key=lambda row:row[0])
    return ('**MS isotope envelope (calculated)**\n\n'
            '| m/z | Relative intensity (%) | Assignment |\n|---|---|---|\n'
            +'\n'.join(f'| {mass-0.00054858:.4f} | {intensity:.2f} | Natural-abundance molecular ion, z = +1 |' for mass,fraction,intensity,mz in rows)
            +'\n\nCalculated locally from natural isotope abundances using Molmass. Assumes a singly charged molecular ion; it does not predict ion formation, fragmentation, or experimental detector response.')
