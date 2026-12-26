import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from rdkit import Chem

from chemez import naming
from chemez.common_names import COMMON
from chemez.naming import GROUPS, accepted, check_name, create_naming_router, draw_structures
from chemez.storage import Store

BANK = [(group, item) for group, (_, items) in GROUPS.items() for item in items]
BY_NAME = {item.name: item for _, item in BANK}


def canonical(smiles):
    return Chem.MolToSmiles(Chem.MolFromSmiles(smiles))


def test_every_group_is_well_stocked_and_every_structure_is_different():
    assert len(BANK) >= 120
    assert all(len(items) >= 15 for _, items in GROUPS.values())
    assert len({canonical(item.smiles) for _, item in BANK}) == len(BANK)
    assert all(item.reason.endswith('.') and '|' not in item.reason for _, item in BANK)


def test_no_name_belongs_to_two_compounds():
    seen = {}
    for _, item in BANK:
        for name in {naming._key(name) for name in [*accepted(item), *item.common]}:
            assert seen.setdefault(name, item) is item, name


def test_names_agree_with_the_compound_reference():
    checked = 0
    for _, item in BANK:
        for name in [*accepted(item), *item.common]:
            known = COMMON.get(name.lower())
            if known:
                checked += 1
                if '/' not in item.smiles:  # drawn without a left or right form, as in 2-hydroxypropanoic acid
                    known = Chem.MolToSmiles(Chem.MolFromSmiles(known), isomericSmiles=False)
                assert canonical(known) == canonical(item.smiles), name
    assert checked > 100


def test_double_bond_names_say_which_side():
    from rdkit.Chem import FindPotentialStereo
    for _, item in BANK:
        mol = Chem.MolFromSmiles(item.smiles)
        double = [s for s in FindPotentialStereo(mol) if s.type == Chem.StereoType.Bond_Double]
        assert bool(double) == item.name.startswith(('(E)-', '(Z)-')), item.name
        if double:
            label = {Chem.BondStereo.STEREOE: '(E)', Chem.BondStereo.STEREOZ: '(Z)'}
            assert item.name.startswith(next(label[b.GetStereo()] for b in mol.GetBonds() if b.GetStereo() in label))


@pytest.mark.parametrize('name, typed', [
    ('propan-2-ol', 'propan-2-ol'), ('propan-2-ol', ' Propan 2 ol '), ('propan-2-ol', '2-propanol'), ('propan-2-ol', 'propan–2–ol'),
    ('3-methylbutan-1-ol', '3-methyl-1-butanol'), ('buta-1,3-diene', '1,3-butadiene'), ('(E)-but-2-ene', 'trans-2-butene'),
    ('(E)-but-2-ene', 'E-but-2-ene'), ('N,N-dimethylmethanamide', 'n,n-dimethylformamide'), ('propan-2-one', 'acetone'), ('toluene', 'methylbenzene'),
    ('ethanol', 'ethyl alcohol'), ('propan-2-one', 'dimethyl ketone'), ('methoxybenzene', 'methyl phenyl ether'),
])
def test_right_names_are_accepted(name, typed):
    assert check_name(BY_NAME[name], typed) == (True, '')


@pytest.mark.parametrize('name, typed, hint', [
    ('propan-2-ol', 'propan-1-ol', 'numbers'), ('propan-2-ol', '1-propanol', 'numbers'), ('propan-2-ol', 'propanol', 'missing'),
    ('propan-2-ol', 'isopropanol', 'everyday'), ('(E)-but-2-ene', 'but-2-ene', '(E) or (Z)'), ('(E)-but-2-ene', '(Z)-but-2-ene', 'which side'),
    ('(E)-but-2-ene', 'cis-2-butene', 'which side'), ('butane', 'pentane', ''), ('butane', '2-methylpropane', ''), ('butane', '???', ''), ('butane', 'x' * 200, ''),
])
def test_wrong_names_are_refused_with_a_hint(name, typed, hint):
    correct, note = check_name(BY_NAME[name], typed)
    assert not correct and (hint in note if hint else note == '')


def test_no_other_compound_in_the_bank_passes_for_this_one():
    for _, item in BANK:
        for _, other in BANK:
            if other is not item:
                assert not any(check_name(item, name)[0] for name in [other.name, *other.also, *other.common]), (item.name, other.name)


def test_drawings_never_give_the_answer_away():
    drawn = draw_structures([item.smiles for _, item in BANK])
    for (_, item), picture in zip(BANK, drawn, strict=True):
        assert picture['svg'].count('<svg') == 1 and picture['formula']
        assert item.name.lower() not in picture['svg'].lower() and '<title' not in picture['svg'] and '<metadata' not in picture['svg']


def client(ref):
    app = FastAPI()
    app.include_router(create_naming_router(lambda: ref['store']))
    return AsyncClient(transport=ASGITransport(app=app), base_url='http://test')


@pytest.mark.asyncio
async def test_a_quiz_from_start_to_score(tmp_path):
    ref = {'store': Store(tmp_path / 'one')}
    async with client(ref) as http:
        groups = (await http.get('/study/naming')).json()['groups']
        assert [g['id'] for g in groups] == list(GROUPS) and all(g['count'] for g in groups)
        quiz = (await http.post('/study/naming/start', json={'group': 'alcohols', 'count': 5, 'style': 'choose'})).json()
        assert len(quiz['questions']) == 5
        for number, question in enumerate(quiz['questions']):
            assert set(question) == {'id', 'svg', 'formula', 'options'}
            assert len(set(question['options'])) == 4
            url = f"/study/naming/{quiz['id']}/answer"
            result = (await http.post(url, json={'question_id': question['id'], 'selected_index': 0})).json()
            assert question['options'][result['correct_index']] == result['answer']
            assert result['correct'] == (result['correct_index'] == 0)
            again = (await http.post(url, json={'question_id': question['id'], 'selected_index': result['correct_index']})).json()
            assert again == result  # only the first answer counts
        first = (await http.post(f"/study/naming/{quiz['id']}/complete")).json()
        assert (await http.post(f"/study/naming/{quiz['id']}/complete")).json() == first
        rows = ref['store'].db.execute('SELECT topic, source, total, correct FROM quiz_results').fetchall()
        assert [tuple(row) for row in rows] == [('IUPAC naming: alcohols and ethers', 'quiz', 5, first['correct'])]


@pytest.mark.asyncio
async def test_typed_quiz_bad_requests_and_account_switch(tmp_path):
    ref = {'store': Store(tmp_path / 'one')}
    async with client(ref) as http:
        assert (await http.post('/study/naming/start', json={'group': 'rocks', 'count': 5})).status_code == 400
        assert (await http.post('/study/naming/start', json={'group': 'all', 'count': 7})).status_code == 422
        quiz = (await http.post('/study/naming/start', json={'group': 'all', 'count': 15, 'style': 'type'})).json()
        assert len(quiz['questions']) == 15 and all(q['options'] is None for q in quiz['questions'])
        base, question = f"/study/naming/{quiz['id']}", quiz['questions'][0]['id']
        assert (await http.post(f'{base}/complete')).status_code == 400
        assert (await http.post(f'{base}/answer', json={'question_id': question, 'answer': '  '})).status_code == 400
        assert (await http.post(f'{base}/answer', json={'question_id': 'nope', 'answer': 'butane'})).status_code == 404
        result = (await http.post(f'{base}/answer', json={'question_id': question, 'answer': 'not a name'})).json()
        assert result['correct'] is False and result['answer'] and result['reason']
        ref['store'] = Store(tmp_path / 'two')
        assert (await http.post(f'{base}/answer', json={'question_id': question, 'answer': 'butane'})).status_code == 404
        assert (await http.post(f'{base}/complete')).status_code == 404


@pytest.mark.asyncio
async def test_only_the_newest_quizzes_stay_open(tmp_path):
    ref = {'store': Store(tmp_path / 'one')}
    async with client(ref) as http:
        ids = [(await http.post('/study/naming/start', json={'group': 'alkanes', 'count': 5, 'style': 'type'})).json()['id'] for _ in range(naming.MAX_OPEN + 1)]
        assert (await http.post(f'/study/naming/{ids[0]}/complete')).status_code == 404
        assert (await http.post(f'/study/naming/{ids[-1]}/complete')).status_code == 400
