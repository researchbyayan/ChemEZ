"""Checks study questions with ChemEZ's own chemistry instead of trusting the model.

Only questions that ask for one thing ChemEZ can work out are read: a molar mass, a formula, a SMILES
string, a unit conversion, a balanced equation, an atomic number or a symbol. Anything else, or any
answer whose meaning is unclear, gives "cannot tell" and is left to the model or the learner.
RDKit work runs in the chemistry worker process (see processing.py).
"""
import re

CHECKABLE = re.compile(r'balanc|coefficient|\bmass\b|\bweight\b|formula|smiles|atomic number|symbol|convert|\d[^?]*\b(?:in|to|into)\b', re.I)

_SUB = str.maketrans('₀₁₂₃₄₅₆₇₈₉', '0123456789')
_SUP = {**dict(zip('⁰¹²³⁴⁵⁶⁷⁸⁹', '0123456789')), '⁺': '+', '⁻': '-'}
_SUPERSCRIPT = re.compile('[' + ''.join(_SUP) + ']+')


def plain(text):
    """One ASCII spelling for LaTeX, Unicode and typed chemistry: superscripts become ^2+, arrows become ->."""
    text = re.sub(r'\\(?:ce|text|mathrm|mathbf|textbf)\s*\{', '{', text or '')
    text = re.sub(r'\\(?:rightarrow|longrightarrow|to)\b|→|⟶|⇒|=>|⇌|<=>|⇄', ' -> ', text)
    text = text.replace('\\times', '×').replace('\\circ', '°').replace('\\,', ' ').replace('−', '-').replace('–', '-')
    text = _SUPERSCRIPT.sub(lambda m: '^' + ''.join(_SUP[c] for c in m.group(0)), text.translate(_SUB))
    text = re.sub(r'[_{}$`*]', '', text)
    return ' '.join(re.sub(r'\s*->\s*', ' -> ', text.replace('<->', '->')).split())


# --- Formulas and equations -------------------------------------------------

# Each alternative starts with a different character, so matching stays linear on hostile input.
_FORMULA = r'(?=[A-Z(\[])(?:[A-Z][a-z]?|[()\[\]]|\d+(?!\d)|[.·](?=[\dA-Z(]))+'


def species(token):
    """(composition, charge) of one formula such as Fe2(SO4)3, SO4^2- or Fe2+; None when it is unclear."""
    if token in ('e-', 'e^-'):
        return (), -1
    match = re.fullmatch(rf'({_FORMULA})(?:(\^)?(\d*)([+-]))?', token)
    if not match:
        return None
    body, caret, digits, sign = match.groups()
    size = int(digits or 1) if sign else 0
    if sign and not caret:
        trailing = re.search(r'\d+$', body)
        if trailing:
            single = re.fullmatch(r'[A-Z][a-z]?\d', body)
            if single and sign == '+':
                body, size = body[:trailing.start()], int(trailing.group())  # Fe2+ is iron(2+)
            elif single or len(trailing.group()) > 1:
                return None  # O2- and SO42- can be read two ways
    from .local_tools import formula_info
    try:
        composition = formula_info(body.replace('·', '.'))['composition']
    except Exception:
        return None
    return tuple(sorted(composition.items())), (size if sign != '-' else -size)


def _side(tokens):
    """Read "2 H2 + O2" from a token list, stopping at the first word that is not part of it."""
    terms, index = [], 0
    while index < len(tokens):
        coefficient, token = 1, tokens[index]
        if re.fullmatch(r'\d+', token) and index + 1 < len(tokens):
            coefficient, index = int(token), index + 1
            token = tokens[index]
        elif joined := re.fullmatch(r'(\d+)(\D.*)', token):
            coefficient, token = int(joined[1]), joined[2]
        found = species(token.rstrip('.,;:?!"\''))
        if found is None:
            return terms, index
        terms.append((coefficient, *found))
        index += 1
        if index >= len(tokens) or tokens[index] != '+':
            return terms, index
        index += 1
    return terms, index


def equation(text, equals=False):
    """The first chemical equation in a text as (left, right) lists of (coefficient, composition, charge), or None."""
    text = re.sub(r'\((?:s|l|g|aq)\)', '', plain(text))
    if equals and '->' not in text:
        text = text.replace('=', ' -> ')
    text = re.sub(r'(?<=[A-Za-z0-9)\]])\+(?=\d*[A-Z(\[])', ' + ', text)
    before, arrow, after = text.partition('->')
    if not arrow:
        return None
    tokens = before.split()
    # The equation starts at the earliest word from which everything up to the arrow reads as formulas.
    for start in range(max(0, len(tokens) - 24), len(tokens)):
        left, used = _side(tokens[start:])
        if left and used == len(tokens) - start:
            right, _ = _side(after.split()[:24])
            return (left, right) if right else None
    return None


def _total(side):
    atoms, charge = {}, 0
    for coefficient, composition, ion in side:
        charge += coefficient * ion
        for symbol, count in composition:
            atoms[symbol] = atoms.get(symbol, 0) + coefficient * count
    return atoms, charge


def is_balanced(found):
    return _total(found[0]) == _total(found[1])


def _simplest(found):
    import math
    return math.gcd(*(term[0] for side in found for term in side)) == 1


def _species_of(found):
    return tuple(sorted((term[1], term[2]) for term in side) for side in found)


def _solve(text):
    """The balanced equation for neutral species, worked out locally, or None."""
    from .local_tools import balance
    clean = re.sub(r'\((?:s|l|g|aq)\)', '', plain(text))
    # Only the equation itself reaches the balancer, never the words around it.
    match = re.search(rf'((?:\d*\s*{_FORMULA}\s*\+\s*)*\d*\s*{_FORMULA})\s*->\s*((?:\d*\s*{_FORMULA}\s*\+\s*)*\d*\s*{_FORMULA})', clean)
    if not match:
        return None
    try:
        return balance(f'{match[1].strip()} -> {match[2].strip()}')
    except Exception:
        return None


# --- Reading the question ---------------------------------------------------

_ASK = r'^(?:what (?:is|are)|which (?:of (?:the following|these)|value|option) is|calculate|compute|find|determine|state|give|work out|write)?\s*(?:the\s+)?(?:approximate |average |correct )?'
_END = r'(?:\s*,?\s+(?:in|to|rounded)\s[^?.]*)?\s*[?.:]*$'
_UNITS = {'celsius': 'degC', 'degrees celsius': 'degC', '°c': 'degC', 'degc': 'degC', 'fahrenheit': 'degF', 'degrees fahrenheit': 'degF',
          '°f': 'degF', 'kelvin': 'kelvin', 'k': 'kelvin', 'kelvins': 'kelvin'}


def _unit(text):
    text = text.strip().rstrip('.?')
    known = _UNITS.get(text.lower())
    return known or re.sub(r'(?<=[A-Za-z])([23])$', r'^\1', text)


def _molecule(name):
    """RDKit molecule for a name in ChemEZ's verified table, or None."""
    from .common_names import common_smiles
    smiles = common_smiles(re.sub(r'^(?:the compound|the molecule|a molecule of)\s+', '', name.strip().strip('"\'')))
    if not smiles:
        return None
    from rdkit import Chem
    return Chem.MolFromSmiles(smiles)


def _composition(name):
    """(composition, charge) for a formula or a known name."""
    named = re.fullmatch(rf'.*?\(({_FORMULA})\)', name)
    for text in (name, named[1] if named else ''):
        if text and (found := species(text.replace(' ', ''))):
            return found
    molecule = _molecule(name)
    if molecule is None:
        return None
    from collections import Counter
    from rdkit import Chem
    counts = Counter(atom.GetSymbol() for atom in Chem.AddHs(molecule).GetAtoms())
    return tuple(sorted(counts.items())), Chem.GetFormalCharge(molecule)


def _pretty(text):
    return re.sub(r'([A-Z][a-z]?|\))(\d+)', lambda m: m[1] + m[2].translate(str.maketrans('0123456789', '₀₁₂₃₄₅₆₇₈₉')), text)


def _hill(composition):
    counts = dict(composition)
    first = [s for s in ('C', 'H') if s in counts] if 'C' in counts else []
    return ''.join(s + (str(counts[s]) if counts[s] > 1 else '') for s in [*first, *sorted(set(counts) - set(first))])


def expected(prompt):
    """What the answer to a question must be, worked out locally, or None when ChemEZ cannot tell."""
    try:
        return _expected(plain(prompt))
    except Exception:
        return None


def _expected(text):
    if match := re.search(_ASK + r'(?:relative )?(?:molar|molecular|formula) (?:mass|weight) (?:of|for) (.+?)' + _END, text, re.I):
        found = _composition(match[1])
        if found is None:
            return None
        from .local_tools import formula_info
        mass = formula_info(_hill(found[0]))['mass']
        return {'kind': 'mass', 'value': mass, 'text': f'{mass:.2f} g/mol'}
    if match := re.search(_ASK + r'(?:(?:molecular|chemical) )?formula (?:of|for) (.+?)' + _END, text, re.I):
        molecule = _molecule(match[1])
        if molecule is None:
            return None
        composition, charge = _composition(match[1])
        ion = '' if not charge else '^' + (str(abs(charge)) if abs(charge) > 1 else '') + ('+' if charge > 0 else '-')
        # Only carbon compounds have one usual written order; NaOH must never be shown as HNaO.
        shown = _pretty(_hill(composition)) + ''.join({v: k for k, v in _SUP.items()}.get(c, '') for c in ion)
        return {'kind': 'formula', 'composition': composition, 'charge': charge, 'text': shown if 'C' in dict(composition) else ''}
    if match := re.search(_ASK + r'SMILES(?: string| notation| code)? (?:of|for) (.+?)' + _END, text, re.I):
        molecule = _molecule(match[1])
        if molecule is None:
            return None
        from rdkit import Chem
        return {'kind': 'smiles', 'text': Chem.MolToSmiles(molecule)}
    if match := re.search(_ASK + r'(atomic number|(?:chemical |element )?symbol) (?:of|for) (?:the element )?([A-Za-z]+)' + _END, text, re.I):
        from molmass.elements import ELEMENTS
        name = {'aluminum': 'aluminium', 'sulphur': 'sulfur', 'cesium': 'caesium'}.get(match[2].lower(), match[2].lower())
        spelling = {name, {'aluminium': 'aluminum', 'caesium': 'cesium'}.get(name, name)}
        element = next((e for e in ELEMENTS if e.name.lower() in spelling or e.symbol == match[2]), None)
        if element is None:
            return None
        if 'number' in match[1].lower():
            return {'kind': 'count', 'value': element.number, 'text': str(element.number)}
        return {'kind': 'symbol', 'text': element.symbol}
    if match := re.search(r'^(?:convert|what is|express)\s+(-?\d+(?:\.\d+)?)\s*([^\d\s][^?]*?)\s+(?:to|into|in)\s+([^?]+?)\s*[?.]*$', text, re.I):
        from .local_tools import convert
        target = _unit(match[3])
        value = convert(float(match[1]), _unit(match[2]), target)
        unit = match[3].strip().replace('^2', '²').replace('^3', '³')
        return {'kind': 'number', 'value': value, 'unit': target, 'text': f'{value:.6g} {unit}'}
    if re.search(r'\bbalanc|\bcoefficient', text, re.I) and (found := equation(text)):
        solved = _solve(text)
        if match := re.search(rf'coefficient (?:of|for|before|in front of) ({_FORMULA})', text):
            wanted, answer = species(match[1]), equation(solved) if solved else None
            values = [term[0] for side in answer or () for term in side if (term[1], term[2]) == wanted]
            return {'kind': 'count', 'value': values[0], 'text': str(values[0])} if len(values) == 1 else None
        if not re.search(r'^(?:balance|write the balanced|which|what is the (?:correctly )?balanced|what are the)', text, re.I):
            return None
        return {'kind': 'equation', 'species': _species_of(found), 'text': _pretty(solved) if solved else ''}
    return None


# --- Reading the answer -----------------------------------------------------

_NUMBER = r'(?<![A-Za-z0-9.^)])-?\d+(?:\.\d+)?(?:\s*[×x]\s*10\s*\^\s*-?\d+|e[+-]?\d+)?(?![\d.]*\d)'


def _value(text):
    text = re.sub(r'\s', '', text)
    return float(re.sub(r'[×x]10\^', 'e', text))


def _close(kind, value, target):
    if kind == 'count':
        return value == target
    if kind == 'mass':
        # Whole numbers come from rounded atomic masses; decimals must be nearer.
        return abs(value - target) <= (0.55 if value == int(value) else max(0.15, target * 0.003))
    return abs(value - target) <= max(abs(target) * 0.01, 1e-9)


def judge(fact, answer, strict=False):
    """True or False when the answer clearly states a value ChemEZ knows; None when it cannot tell.

    strict is for grading a learner: several different values are then never picked from.
    """
    try:
        return _judge(fact, answer, strict)
    except Exception:
        return None


def _judge(fact, answer, strict):
    kind, text = fact['kind'], re.sub(r'(?<=\d),(?=\d{3}\b)', '', plain(answer)).strip()
    if kind in ('mass', 'number', 'count'):
        lone = re.fullmatch(rf'(?:=|~|≈|about |approximately )?\s*({_NUMBER})\s*([A-Za-z°µμ][^=(),;]{{0,20}}?)?\.?', text)
        if lone:
            value, unit = _value(lone[1]), (lone[2] or '').strip()
            if kind == 'number' and unit and _unit(unit) != fact['unit']:
                from .local_tools import convert
                value = convert(value, _unit(unit), fact['unit'])
            elif kind == 'mass' and unit and not re.match(r'(?:g|grams?|u|amu|da)\b', unit, re.I):
                return None
            elif kind == 'count' and unit:
                return None
            return _close(kind, value, fact['value'])
        if kind == 'count':
            return None
        unit = r'g(?:rams)?\s*(?:/|per|mol)' if kind == 'mass' else re.escape(fact['unit']) + r'\b'
        values = {_value(m) for m in re.findall(rf'({_NUMBER})\s*(?={unit})', text)}
        if not values or (strict and len(values) > 1):
            return None
        return any(_close(kind, value, fact['value']) for value in values)
    if kind == 'formula':
        single = species(text.rstrip('.').replace(' ', ''))
        if single:
            return single == (tuple(fact['composition']), fact['charge'])
        found = [s for s in (species(t.strip('.,;:()')) for t in text.split()) if s and len(s[0]) > 1]
        if any(s == (tuple(fact['composition']), fact['charge']) for s in found):
            return None if strict and len(set(found)) > 1 else True
        return False if found and not strict else None
    if kind == 'smiles':
        candidate = re.sub(r'^SMILES\s*:?\s*', '', (answer or '').strip().strip('`').strip(), flags=re.I)
        if not candidate or len(candidate) > 2000 or ' ' in candidate:
            return None
        from rdkit import Chem
        from .chemistry import same_compound
        molecule = Chem.MolFromSmiles(candidate)
        return bool(molecule and molecule.GetNumAtoms() and same_compound(molecule, Chem.MolFromSmiles(fact['text'])))
    if kind == 'symbol':
        return text == fact['text'] if re.fullmatch(r'[A-Za-z]{1,2}', text) else None
    if kind == 'equation':
        found = equation(answer, equals=True)
        if found is None:
            numbers = re.fullmatch(r'\d+(?:\s*[,:]\s*\d+)+', text)
            solved = equation(fact['text']) if fact['text'] else None
            return [int(n) for n in re.findall(r'\d+', text)] == [t[0] for side in solved for t in side] if numbers and solved else None
        if not is_balanced(found):
            return False
        same = _species_of(found) == fact['species']
        return True if same and _simplest(found) else None
    return None


# --- Entry points for the worker process ------------------------------------

def check_item(prompt, answer, distractors=()):
    """{'problem', 'expected'} for one generated question; an empty problem means nothing wrong was found."""
    fact = expected(prompt)
    if fact:
        if judge(fact, answer) is False:
            return {'problem': 'the stated answer does not agree with a direct calculation', 'expected': fact['text']}
        if any(judge(fact, other) for other in distractors):
            return {'problem': 'more than one option is correct', 'expected': fact['text']}
    # "Write the balanced equation for the combustion of methane": the products are not known here, but the atoms must balance.
    elif re.search(r'\bbalanced\b', prompt, re.I) and not re.search(r'\bun|not\b|why', prompt, re.I) and (found := equation(answer)):
        if not is_balanced(found):
            return {'problem': 'the equation given as balanced is not balanced', 'expected': ''}
        species_wanted = _species_of(found)
        for other in map(equation, distractors):
            if other and is_balanced(other) and _simplest(other) and _species_of(other) == species_wanted:
                return {'problem': 'more than one option is correct', 'expected': ''}
    return {'problem': '', 'expected': fact['text'] if fact else ''}


def check_items(items):
    return [check_item(item['prompt'], item['answer'], item.get('distractors', ())) for item in items]


def grade(prompt, answer):
    """{'verdict': True | False | None, 'expected'} for a learner's answer."""
    fact = expected(prompt)
    return {'verdict': judge(fact, answer, strict=True) if fact else None, 'expected': fact['text'] if fact else ''}
