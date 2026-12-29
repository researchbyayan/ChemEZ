import json
import pytest
from chemez.stream_prose import StreamProseExtractor


def feed_all(text: str, step: int) -> str:
    ext = StreamProseExtractor()
    parts = [ext.feed(text[i:i + step]) for i in range(0, len(text), step)]
    parts.append(ext.flush())
    return ''.join(parts)


@pytest.mark.parametrize('step', [1, 2, 3, 7, 19, 100])
def test_extracts_markdown_prose_across_arbitrary_chunk_boundaries(step):
    raw = json.dumps({
        'blocks': [
            {'type': 'markdown', 'text': 'Ethanol ($\\ce{C2H6O}$) is polar.\n\tSee the drawing below: "ethanol".'},
            {'type': 'molecule', 'smiles': 'CCO', 'label': 'Ethanol', 'formula': 'C2H6O'},
            {'type': 'markdown', 'text': 'Hydrogen bonding raises its boiling point to 78.4 °C.'},
        ],
        'follow_ups': ['Why is ethanol soluble in water?'],
        'references': [{'title': 'Clayden'}],
    })
    extracted = feed_all(raw, step)
    assert extracted == (
        'Ethanol ($\\ce{C2H6O}$) is polar.\n\tSee the drawing below: "ethanol".'
        '\n\nHydrogen bonding raises its boiling point to 78.4 °C.'
    )
    assert 'CCO' not in extracted
    assert 'Clayden' not in extracted
    assert 'soluble in water' not in extracted


def test_emits_first_prose_character_immediately():
    ext = StreamProseExtractor()
    assert ext.feed('{"blocks":[{"type":"markdown","text":"') == ''
    assert ext.feed('B') == 'B'
    assert ext.feed('enzene') == 'enzene'
    assert ext.feed('"}]}') == ''
    assert ext.flush() == ''


@pytest.mark.parametrize('step', [1, 2, 5])
def test_handles_unicode_and_surrogate_pair_escapes(step):
    # \u03b4 = δ, \u2192 = →, \ud83e\uddea = 🧪 (test tube emoji via surrogate pair)
    raw = r'{"blocks":[{"type":"markdown","text":"Shift \u03b4 = 7.2 ppm \u2192 product \ud83e\uddea"}]}'
    assert feed_all(raw, step) == 'Shift δ = 7.2 ppm → product 🧪'


@pytest.mark.parametrize('step', [1, 3, 11])
def test_preserves_unescaped_latex_commands(step):
    raw = r'{"blocks":[{"type":"markdown","text":"Formula $\ce{H2O}$ and $\underbrace{x}$."}]}'
    assert feed_all(raw, step) == r'Formula $\ce{H2O}$ and $\underbrace{x}$.'


@pytest.mark.parametrize('step', [1, 4, 20])
def test_reversed_key_order_text_before_type(step):
    raw = json.dumps({
        'blocks': [
            {'text': 'First prose block.', 'type': 'markdown'},
            {'smiles': 'O', 'label': 'Water', 'type': 'molecule'},
            {'text': 'Second prose block.', 'type': 'markdown'},
        ]
    })
    assert feed_all(raw, step) == 'First prose block.\n\nSecond prose block.'


@pytest.mark.parametrize('step', [1, 2, 5, 50])
def test_fenced_json_block_extracts_prose_without_fence_noise(step):
    raw = '```json\n{"blocks":[{"type":"markdown","text":"Water is polar."}]}\n```'
    assert feed_all(raw, step) == 'Water is polar.'


@pytest.mark.parametrize('step', [1, 3, 25])
def test_top_level_block_array_extracts_markdown(step):
    raw = json.dumps([
        {'type': 'markdown', 'text': 'Line 1'},
        {'type': 'molecule', 'smiles': 'C', 'label': 'Methane'},
        {'type': 'markdown', 'text': 'Line 2'},
    ])
    assert feed_all(raw, step) == 'Line 1\n\nLine 2'


@pytest.mark.parametrize('step', [1, 4, 30])
def test_plain_prose_fallback_streams_without_json(step):
    prose = 'Benzene has six carbon atoms in a planar aromatic ring.'
    assert feed_all(prose, step) == prose


def test_nested_mechanism_and_reaction_fields_never_leak():
    raw = json.dumps({
        'blocks': [
            {
                'type': 'reaction',
                'reactants': [{'smiles': 'CCO', 'label': 'Ethanol'}],
                'products': [{'smiles': 'CC=O', 'label': 'Ethanal'}],
                'reagents': 'PCC',
                'caption': 'Oxidation',
            },
            {'type': 'markdown', 'text': 'PCC stops at the aldehyde.'},
        ]
    })
    assert feed_all(raw, 3) == 'PCC stops at the aldehyde.'


def test_unpaired_high_surrogate_does_not_crash():
    raw = r'{"blocks":[{"type":"markdown","text":"Bad \ud83d end"}]}'
    result = feed_all(raw, 2)
    assert 'Bad ' in result and ' end' in result
