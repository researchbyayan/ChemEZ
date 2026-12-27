"""Predictive follow-up questions shown under the latest answer.

The model may propose some ("follow_ups" beside "blocks"); otherwise they are built from
what the answer drew, so small models still get useful, specific next steps.
"""
import re

def _name(item):
    # "How is caffeine made?" beats "How is 1,3,7-trimethylpurine-2,6-dione made?".
    label, systematic = (item.get('label') or '').strip(), (item.get('iupac_name') or '').strip()
    return label or systematic

def _clean(text):
    text = re.sub(r'\s+', ' ', str(text)).strip()
    if not 6 <= len(text) <= 120 or re.search(r'[<>{}$\\]', text):
        return None
    return text if text.endswith('?') else text.rstrip('.') + '?'

# Element symbols in a SMILES, ignoring charges, brackets and bond characters.
_ELEMENT = re.compile(r'(?:Cl|Br|[BCNOPSFIbcnops])')


def _incidental(block, blocks):
    """True when a molecule is scenery rather than the answer's subject.

    A lone atom or two-atom species, a card the model marked as a stand-in, or any molecule in
    an answer whose real content is a scheme or a page of several structures. Asking "what
    functional groups does the lithium atom have?" after a periodic-trends answer is noise.
    """
    label = _name(block).lower()
    if re.search(r'\b(?:fragment|repeat unit|lattice|node|representative|scaffold|motif|contributor)\b', label):
        return True
    if len(_ELEMENT.findall(re.sub(r'\[[^\]]*\]', 'X', block.get('smiles', '')))) + block.get('smiles', '').count('[') < 3:
        return True
    molecules = [b for b in blocks if b.get('type') == 'molecule']
    return any(b.get('type') in ('reaction', 'mechanism', 'resonance') for b in blocks) or len(molecules) > 2


def _is_calculation(blocks):
    """True when the answer is worked arithmetic rather than a discussion of a structure.

    After "find the concentration from the absorbance", a learner's next question is about the
    assumptions or the units, not about the functional groups of the compound that was drawn.
    """
    prose = '\n'.join(b.get('text', '') for b in blocks if b.get('type') == 'markdown')
    working = [line for line in prose.split('\n') if re.search(r'=', line) and re.search(r'\d', line)]
    return len(working) >= 3


def suggest_followups(blocks, proposed=None, limit=3):
    options = []
    calculation = _is_calculation(blocks)
    answered = ' '.join(b.get('text', '') for b in blocks if b.get('type') == 'markdown')
    for item in proposed if isinstance(proposed, list) else []:
        cleaned = _clean(item)
        if cleaned and cleaned.lower() not in {o.lower() for o in options}:
            options.append(cleaned)
    local = []
    for block in blocks:
        kind = block.get('type')
        if kind == 'reaction':
            product = next((_name(p) for p in block.get('products', []) if _name(p)), '')
            local += [f'What is the mechanism of {block.get("caption") or "this reaction"}?'.replace('of The ', 'of the '),
                      'Why are these reagents and conditions needed?',
                      f'What side products could form besides {product}?' if product else 'What side products could form?']
        elif kind == 'mechanism':
            local += ['Which step is rate-determining, and why?', 'How would the mechanism change under different conditions?']
        elif kind == 'resonance':
            local += ['Which resonance contributor matters most, and why?', 'How does resonance make this species more stable?']
        elif kind == 'molecule' and _name(block) and not calculation and not _incidental(block, blocks):
            # "Identify the functional groups in paracetamol" must not be followed by
            # "What functional groups does paracetamol have?".
            if not re.search(r'functional group', answered, re.I):
                local.append(f'What functional groups does {_name(block)} have?')
            local.append(f'How is {_name(block)} made?')
    if calculation and len(local) < limit:
        local += ['What assumptions does this calculation rely on?',
                  'How would the answer change if the temperature were different?',
                  'How do I check the units and significant figures here?']
    for item in local:
        cleaned = _clean(item)
        if cleaned and len(options) < limit and cleaned.lower() not in {o.lower() for o in options}:
            options.append(cleaned)
    return options[:limit]


def clean_next_question(reply):
    """A composer hint is a short message, never a serialized answer block."""
    import json
    if not isinstance(reply,str):
        return ''
    text=reply.strip()
    if text.startswith(('"','{','[')):
        try:
            value=json.loads(text)
        except (ValueError,TypeError):
            return ''
        if isinstance(value,dict) and set(value)=={'question'}:
            value=value['question']
        if not isinstance(value,str):
            return ''
        text=value.strip()
    text=re.sub(r'^/\w+\s*','',text.strip("\"'"))
    if len(text.splitlines())!=1 or not 6<=len(text)<=140 or len(text.split())>24 or re.search(r'[{}<>`$\\]',text) or text.startswith('['):
        return ''
    return text
