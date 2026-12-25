import time

import pytest

from chemez.study_checks import check_item, equation, expected, grade, judge, species


@pytest.mark.parametrize('prompt,text', [
    ('What is the molar mass of H₂SO₄?', '98.08 g/mol'),
    ('Calculate the molar mass of water in g/mol.', '18.02 g/mol'),
    ('What is the molecular formula of ethanol?', 'C₂H₆O'),
    ('What is the SMILES string for acetone?', 'CC(C)=O'),
    ('Convert 25 °C to K', '298.15 K'),
    ('Convert 250 cm³ to dm³.', '0.25 dm³'),
    ('Balance the equation: Fe + O₂ → Fe₂O₃', '4 Fe + 3 O₂ → 2 Fe₂O₃'),
    ('Balance \\ce{C3H8 + O2 -> CO2 + H2O}', 'C₃H₈ + 5 O₂ → 3 CO₂ + 4 H₂O'),
    ('What is the coefficient of O2 when C3H8 + O2 → CO2 + H2O is balanced?', '5'),
    ('What is the atomic number of iron?', '26'),
    ('What is the chemical symbol for sodium?', 'Na'),
])
def test_expected_values_are_worked_out_locally(prompt, text):
    assert expected(prompt)['text'] == text


@pytest.mark.parametrize('prompt', [
    'Why must equations be balanced?', 'What is the molar mass of NaCl used for?',
    'Using the molar mass of water, how many moles are in 18 g?', 'What is 5 M in the context of acids?',
    'What is the molar mass of unobtainium?', 'Explain the mass defect.', '',
])
def test_questions_that_cannot_be_checked_are_left_alone(prompt):
    assert expected(prompt) is None
    assert grade(prompt, '42') == {'verdict': None, 'expected': ''}


@pytest.mark.parametrize('prompt,answer,verdict', [
    ('What is the molar mass of H₂SO₄?', '98', True),
    ('What is the molar mass of H₂SO₄?', '98.1 g mol⁻¹', True),
    ('What is the molar mass of H₂SO₄?', '2(1.008) + 32.06 + 4(16.00) = 98.08 g/mol', True),
    ('What is the molar mass of H₂SO₄?', '96 g/mol', False),
    ('What is the molar mass of H₂SO₄?', 'It is 98.08 g/mol or 49 g/mol', None),
    ('What is the molar mass of H₂SO₄?', 'I am not sure', None),
    ('What is the molecular formula of ethanol?', 'C₂H₅OH', True),
    ('What is the molecular formula of ethanol?', 'CH3OH', False),
    ('What is the chemical formula for sodium hydroxide?', 'NaOH', True),
    ('What is the SMILES string for acetone?', 'CC(=O)C', True),
    ('What is the SMILES string for acetone?', 'CCO', False),
    ('Convert 25 °C to K', '298 K', True),
    ('Convert 25 °C to K', '25', False),
    ('Convert 250 cm³ to dm³.', '250 mL', True),
    ('Balance: Fe + O₂ → Fe₂O₃', '4Fe+3O2=2Fe2O3', True),
    ('Balance: Fe + O₂ → Fe₂O₃', '2Fe + O2 → Fe2O3', False),
    ('Balance: Fe + O₂ → Fe₂O₃', '4, 3, 2', True),
    ('Balance: Fe + O₂ → Fe₂O₃', '8Fe + 6O2 → 4Fe2O3', None),
    ('Balance Fe³⁺ + Cu → Fe²⁺ + Cu²⁺', '2Fe³⁺ + Cu → 2Fe²⁺ + Cu²⁺', True),
    ('Balance Fe³⁺ + Cu → Fe²⁺ + Cu²⁺', 'Fe³⁺ + Cu → Fe²⁺ + Cu²⁺', False),
    ('What is the chemical symbol for cobalt?', 'CO', False),
])
def test_learner_answers(prompt, answer, verdict):
    assert grade(prompt, answer)['verdict'] is verdict


def test_generated_items_with_wrong_or_ambiguous_answers_are_refused():
    assert check_item('What is the molar mass of CO2?', '28.01 g/mol')['expected'] == '44.01 g/mol'
    assert 'more than one' in check_item('What is the molar mass of CO2?', '44.01 g/mol', ['28 g/mol', '44 g/mol'])['problem']
    assert check_item('What is the molar mass of CO2?', '44.01 g/mol', ['28.01 g/mol'])['problem'] == ''
    assert check_item('Write the balanced equation for burning methane.', 'CH₄ + O₂ → CO₂ + H₂O')['problem']
    assert not check_item('Write the balanced equation for burning methane.', 'CH₄ + 2 O₂ → CO₂ + 2 H₂O')['problem']
    # Organic schemes leave out by-products, so only equations said to be balanced are held to it.
    assert not check_item('What does ethene give with bromine?', 'C2H4 → C2H4Br2')['problem']


def test_ambiguous_charges_are_not_guessed():
    assert species('Fe2+') == ((('Fe', 1),), 2)
    assert species('SO4^2-')[1] == -2
    assert species('MnO4-')[1] == -1
    assert species('SO42-') is None and species('O2-') is None and species('water') is None


def test_hostile_text_stays_fast():
    started = time.perf_counter()
    for text in ('A111' * 1000 + '!', '(' * 4000, 'H2 + ' * 800 + '-> x', '1' * 4000, 'C' * 3999 + '->'):
        equation(text)
        grade('Balance: Fe + O2 → Fe2O3', text)
        grade('What is the molar mass of water?', text)
        expected('What is the molar mass of ' + text[:990])
    assert time.perf_counter() - started < 10
