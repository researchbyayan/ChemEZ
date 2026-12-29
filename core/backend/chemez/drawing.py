"""Decide the drawing from the answer, not the question.

After the model has answered, a short second call reads that answer and picks what ChemEZ
should draw: keep the diagrams it made, drop them, show only specific species, or show a
resonance series. ChemEZ then draws the choice with its own verified tools.
"""
import json, re

DIAGRAMS = ('molecule', 'reaction', 'mechanism', 'resonance', 'comparison')
CHOICES = ('keep', 'none', 'molecules', 'resonance')


def prompt(question, blocks):
    """The decision request: the question, the answer text and the diagrams it currently has."""
    prose = '\n'.join(b.get('text', '') for b in blocks if b.get('type') == 'markdown').strip()[:4000]
    shown = [f'{b["type"]}: ' + (b.get('label') or b.get('caption') or b.get('smiles') or '') for b in blocks if b.get('type') in DIAGRAMS]
    return ('A chemistry tutor answered a learner. Choose the diagram that best supports THIS answer.\n'
            f'Question: {question}\nAnswer:\n{prose}\nDiagrams in the answer: {"; ".join(shown) or "none"}\n\n'
            'Reply with JSON only: {"draw": "keep" | "none" | "molecules" | "resonance", "molecules": [{"name": "...", "smiles": "..."}]}\n'
            '- keep: the listed diagrams fit what the answer says.\n'
            '- none: nothing to draw (greeting, small talk, not about a specific chemical species, or a pure calculation).\n'
            '- molecules: draw only the species the answer is about, e.g. just the major resonance contributor, or the two compounds compared. Give each one\'s SMILES with charges. Never give the same structure twice, and never stand a small molecule in for a network solid, alloy or polymer (graphene, diamond, quartz, nylon): choose "none" instead and let the words describe it.\n'
            '- resonance: the answer explains delocalisation across several contributors; give the species in "molecules".')


def parse(text):
    """{'draw': choice, 'molecules': [{'name', 'smiles'}]} or None when the reply is unusable."""
    found = re.search(r'\{.*\}', text or '', re.S)
    try:
        data = json.loads(found.group(0)) if found else None
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get('draw') not in CHOICES:
        return None
    molecules = [m for m in data.get('molecules') or [] if isinstance(m, dict) and isinstance(m.get('smiles'), str) and m['smiles'].strip()][:4]
    if data['draw'] in ('molecules', 'resonance') and not molecules:
        return None
    return {'draw': data['draw'], 'molecules': molecules}


# A reaction or mechanism shows a change; separate cards of the same species cannot. Narrowing
# a resonance series to its major contributor is intentional, so resonance is not listed here.
SCHEMES = ('reaction', 'mechanism')


def wanted(decision, blocks=()):
    """Blocks for ChemEZ to draw for a decision, or None when the current diagrams stay."""
    if not decision or decision['draw'] == 'keep':
        return None
    if decision['draw'] == 'molecules' and any(b.get('type') in SCHEMES for b in blocks):
        return None
    if decision['draw'] == 'none':
        return []
    if decision['draw'] == 'resonance':
        first = decision['molecules'][0]
        from .chemistry import plain_compound_name
        name = plain_compound_name(first.get('name'))
        return [{'type': 'resonance', 'caption': f'Resonance in {name or "the species"}', 'hybrid': True,
                 'contributors': [{'smiles': first['smiles'], 'label': first.get('name', '')}]}]
    drawn, seen = [], set()
    for m in decision['molecules']:
        if m['smiles'] in seen:
            continue  # the same structure twice teaches nothing, whatever the two labels say
        seen.add(m['smiles'])
        name = m.get('name') or ''
        drawn.append({'type': 'molecule', 'smiles': m['smiles'], 'label': name[:1].upper() + name[1:]})
    return drawn


def apply(blocks, drawn):
    """The answer with its diagrams replaced by `drawn` (text and notes kept in place)."""
    text = [b for b in blocks if b.get('type') not in DIAGRAMS and b.get('type') != 'error']
    return text[:1] + drawn + text[1:]



# Common uppercase chemistry/technical acronyms and orbital/reaction labels that are NOT
# chemical formulas to draw (otherwise plain conceptual prose triggers a wasted 2nd LLM call).
_NON_FORMULA = frozenset({
    'SN1', 'SN2', 'E1', 'E2', 'E1CB', 'SE2', 'SR1', 'SNAR',
    'NMR', 'IR', 'UV', 'MS', 'GC', 'HPLC', 'TLC', 'XRD', 'DSC', 'TGA', 'SEM', 'TEM', 'AFM',
    'HOMO', 'LUMO', 'SOMO', 'MO', 'AO', 'LCAO', 'VSEPR', 'VB', 'DFT', 'SCF', 'CCSD', 'MP2',
    'IUPAC', 'CIP', 'SMILES', 'INCHI', 'MMFF', 'UFF', 'ETKDG', 'RDKIT',
    'DNA', 'RNA', 'MRNA', 'TRNA', 'RRNA', 'ATP', 'ADP', 'AMP', 'NAD', 'NADH', 'FAD', 'FADH', 'GTP', 'GDP', 'PCR',
    'STP', 'SATP', 'NTP', 'GHS', 'OSHA', 'EPA', 'FDA', 'WHO', 'NIST', 'ACS', 'RSC',
    'PH', 'PKA', 'PKB', 'KSP', 'KA', 'KB', 'KW', 'KP', 'KC', 'EA', 'DG', 'DH', 'DS',
    'OK', 'ID', 'AI', 'API', 'UI', 'UX', 'URL', 'HTTP', 'HTTPS', 'HTML', 'JSON', 'PDF', 'SVG', 'PNG', 'SQL', 'CPU', 'GPU', 'RAM',
    'USA', 'UK', 'EU', 'LED', 'AC', 'DC', 'AM', 'PM', 'CHEMEZ', 'BIOEZ',
})
_ELEMENTS = frozenset({
    'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne', 'Na', 'Mg', 'Al', 'Si', 'P', 'S', 'Cl', 'Ar',
    'K', 'Ca', 'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn', 'Ga', 'Ge', 'As', 'Se', 'Br', 'Kr',
    'Rb', 'Sr', 'Y', 'Zr', 'Nb', 'Mo', 'Tc', 'Ru', 'Rh', 'Pd', 'Ag', 'Cd', 'In', 'Sn', 'Sb', 'Te', 'I', 'Xe',
    'Cs', 'Ba', 'La', 'Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb', 'Lu',
    'Hf', 'Ta', 'W', 'Re', 'Os', 'Ir', 'Pt', 'Au', 'Hg', 'Tl', 'Pb', 'Bi', 'Po', 'At', 'Rn',
    'Fr', 'Ra', 'Ac', 'Th', 'Pa', 'U', 'Np', 'Pu',
})
_ELEMENT_TOKEN = re.compile(r'([A-Z][a-z]?)(\d*)')
_HOMONUCLEAR = frozenset({'H2', 'N2', 'O2', 'F2', 'Cl2', 'Br2', 'I2', 'O3', 'P4', 'S8'})
# A chemical formula or charged species in prose: Cl2, H2O, NaCl, COCl2, HCl, Fe3+, SO4^2-, \ce{...}.
FORMULA = re.compile(r'\\ce\{|\b(?:[A-Z][a-z]?\d*){2,}\b|\b[A-Z][a-z]?\d+\b|[A-Z][a-z]?\d*\s?\^?\d?[+-](?!\w)')
_RESONANCE_NARROW = re.compile(r'\b(?:major|dominant|most\s+(?:stable|important|significant)|matters?\s+most|single\s+contributor)\b', re.I)


def _has_formula(prose: str) -> bool:
    for match in FORMULA.finditer(prose):
        token = match.group(0)
        if token == r'\ce{':
            return True
        if token[-1] in '+-':
            head = _ELEMENT_TOKEN.match(token)
            if head and head.group(1) in _ELEMENTS:
                return True
            continue
        if token.upper() in _NON_FORMULA:
            continue
        parts = _ELEMENT_TOKEN.findall(token)
        if not parts or ''.join(el + cnt for el, cnt in parts) != token:
            continue
        if not all(el in _ELEMENTS for el, _ in parts):
            continue
        if len(parts) == 1:
            if token in _HOMONUCLEAR:
                return True
            continue
        # Two or more valid element symbols: require either a digit (H2O, COCl2, CH4) or
        # at least one two-letter element / standard binary formula (HCl, NaCl, NaOH, KOH, HBr, HI, HF, CO, NO).
        if any(cnt for _, cnt in parts) or any(len(el) == 2 for el, _ in parts) or token in {'HF', 'HI', 'CO', 'NO', 'OH', 'CN', 'SH', 'NH', 'HCN', 'KOH', 'HNO'}:
            return True
    return False


def _has_valid_diagram(block: dict) -> bool:
    kind = block.get('type')
    if kind in ('molecule', 'reaction', 'comparison'):
        return bool(block.get('svg'))
    if kind == 'mechanism':
        steps = block.get('steps') or []
        return bool(steps) and all(step.get('svg') for step in steps)
    if kind == 'resonance':
        contributors = block.get('contributors') or []
        return bool(contributors) and all(c.get('svg') and not c.get('limitation') for c in contributors)
    return False


def needed(raw, blocks):
    """Whether choosing a drawing is worth a second model call for this answer.

    Skip the extra LLM round-trip when the answer already has valid drawn diagrams (except a
    resonance series whose prose narrows to one major contributor) or when plain conceptual
    prose neither sets visual=true nor names an unrendered chemical formula.
    """
    prose = ' '.join(b.get('text', '') for b in blocks if b.get('type') == 'markdown')
    diagrams = [b for b in blocks if b.get('type') in DIAGRAMS]
    if diagrams:
        # Narrowing a resonance series down to its major contributor stays enabled.
        if any(b.get('type') == 'resonance' for b in diagrams) and _RESONANCE_NARROW.search(prose):
            return True
        # Already has valid rendered diagrams (molecule, reaction, mechanism, resonance, comparison):
        # no second LLM round-trip needed.
        if all(_has_valid_diagram(b) for b in diagrams):
            return False
        return False
    try:
        flag = json.loads(raw).get('visual') if isinstance(raw, str) else None
    except (ValueError, AttributeError):
        flag = None
    if isinstance(flag, bool):
        return flag
    return _has_formula(prose)
