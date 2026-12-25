import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from chemez.providers import SYSTEM as CHAT_SYSTEM, ProviderError
from chemez.storage import Store
from chemez.study import (
    FLASHCARD_SYSTEM_PROMPT,
    FsrsStatePayload,
    QUIZ_SYSTEM_PROMPT,
    SHORT_ANSWER_GRADER_SYSTEM_PROMPT,
    clear_study_data,
    create_study_router,
    export_study_data,
    extract_json_object,
    grade_mcq,
    list_flashcards,
    get_flashcard,
    save_flashcard,
    save_quiz,
    study_text,
)


class MockModel:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    async def __call__(self, messages, system):
        self.calls.append({'messages': messages, 'system': system})
        if not self.responses:
            raise AssertionError('Unexpected extra model call')
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item if isinstance(item, str) else json.dumps(item)


def make_test_app(store_ref, model):
    app = FastAPI()
    app.include_router(create_study_router(lambda: store_ref['store'], model))
    return app


def test_prompts_do_not_start_with_chat_system():
    # Ensures Gemini/NVIDIA do not apply the chat answer blocks JSON schema to study calls.
    for prompt in (FLASHCARD_SYSTEM_PROMPT, QUIZ_SYSTEM_PROMPT, SHORT_ANSWER_GRADER_SYSTEM_PROMPT):
        assert not prompt.startswith(CHAT_SYSTEM)


def test_extract_json_object_handles_fences_and_latex():
    fenced = '```json\n{"topic": "Moles", "cards": [{"front": "n for 18 g water?", "back": "1 mol"}]}\n```'
    assert extract_json_object(fenced)['topic'] == 'Moles'

    with_prose = 'Here is the JSON:\n{"correct": true, "score": 1.0, "feedback": "Great \\alpha explanation"}'
    parsed = extract_json_object(with_prose)
    assert parsed['correct'] is True
    assert parsed['score'] == 1.0

    with pytest.raises(ValueError):
        extract_json_object('not json at all')


def test_grade_mcq_helper():
    q = {
        'id': 'q1',
        'kind': 'mcq',
        'prompt': 'Which bond shares electrons?',
        'options': ['Ionic', 'Covalent', 'Metallic', 'Hydrogen'],
        'correct_index': 1,
        'explanation': 'Covalent bonds share electron pairs.',
    }
    right = grade_mcq(q, 1)
    assert right['correct'] is True
    assert right['score'] == 1.0
    assert right['correct_option'] == 'Covalent'

    wrong = grade_mcq(q, 0)
    assert wrong['correct'] is False
    assert wrong['score'] == 0.0
    assert wrong['correct_index'] == 1

    with pytest.raises(ValueError):
        grade_mcq(q, 5)


async def test_generate_flashcards_from_topic_and_retry_once(tmp_path):
    store = Store(tmp_path)
    model = MockModel([
        'Oops, invalid non-JSON text',
        {
            'topic': 'Electrochemistry',
            'cards': [
                {'front': 'Where does oxidation occur?', 'back': 'At the anode.', 'hint': 'An ox'},
                {'front': 'What happens at the cathode?', 'back': 'Reduction.', 'hint': 'Red cat'},
            ],
        },
    ])
    app = make_test_app({'store': store}, model)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        res = await client.post('/study/flashcards/generate', json={'topic': 'Electrochemistry', 'count': 2})
        assert res.status_code == 200
        data = res.json()
        assert data['topic'] == 'Electrochemistry'
        assert data['count'] == 2
        assert len(data['cards']) == 2
        assert data['cards'][0]['front'] == 'Where does oxidation occur?'
        assert data['cards'][0]['fsrs']['reps'] == 0
        # Retried once after invalid JSON on attempt 1
        assert len(model.calls) == 2

        listed = (await client.get('/study/flashcards')).json()
        assert listed['total_count'] == 2
        assert listed['due_count'] == 2
        assert listed['topics'] == ['Electrochemistry']


async def test_generate_flashcards_failure_after_retry_returns_502(tmp_path):
    store = Store(tmp_path)
    model = MockModel(['bad json 1', 'still bad json 2'])
    app = make_test_app({'store': store}, model)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        res = await client.post('/study/flashcards/generate', json={'topic': 'Moles', 'count': 3})
        assert res.status_code == 502
        assert len(model.calls) == 2


async def test_generate_flashcards_from_conversation_strips_svg_and_images(tmp_path):
    store = Store(tmp_path)
    cid = store.create('Buffers')
    store.add(cid, 'user', {'text': 'How does a buffer work?', 'images': [{'name': 'page.png', 'mime': 'image/png', 'data': 'SECRET_BASE64_BLOB'}]})
    store.add(cid, 'assistant', [
        {'id': 'b1', 'type': 'markdown', 'text': 'A buffer resists changes in pH.'},
        {'id': 'b2', 'type': 'molecule', 'label': 'Acetic acid', 'smiles': 'CC(=O)O', 'svg': '<svg>PRIVATE_SVG_DATA</svg>'},
    ])

    model = MockModel([
        {
            'topic': 'Buffers',
            'cards': [
                {'front': 'What does a buffer resist?', 'back': 'Changes in pH.', 'hint': 'Think acids'},
            ],
        },
    ])
    app = make_test_app({'store': store}, model)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        res = await client.post('/study/flashcards/generate', json={'conversation_id': cid, 'count': 1})
        assert res.status_code == 200
        body = res.json()
        assert body['topic'] == 'Buffers'
        assert body['cards'][0]['conversation_id'] == cid
        sent_prompt = model.calls[0]['messages'][0]['content']['text']
        assert 'buffer resists' in sent_prompt
        assert 'SECRET_BASE64_BLOB' not in sent_prompt
        assert 'PRIVATE_SVG_DATA' not in sent_prompt

        missing = await client.post('/study/flashcards/generate', json={'conversation_id': 'nonexistent-id', 'count': 2})
        assert missing.status_code == 404


async def test_flashcard_fsrs_review_persistence_due_filtering_and_quiz_results(tmp_path):
    store = Store(tmp_path)
    model = MockModel([])
    app = make_test_app({'store': store}, model)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        created = (await client.post('/study/flashcards', json={
            'topic': 'Rate Laws',
            'front': 'What is a half-life?',
            'back': 'Time for half the reactant to be used.',
            'hint': 't½',
        })).json()['card']
        card_id = created['id']

        future_due = (datetime.now(timezone.utc) + timedelta(days=4)).isoformat()
        now_iso = datetime.now(timezone.utc).isoformat()
        review_res = await client.post(f'/study/flashcards/{card_id}/review', json={
            'rating': 'good',
            'fsrs': {
                'due': future_due,
                'stability': 4.1,
                'difficulty': 4.8,
                'scheduled_days': 4,
                'learning_steps': 0,
                'reps': 1,
                'lapses': 0,
                'state': 2,
                'last_review': now_iso,
            },
        })
        assert review_res.status_code == 200
        reviewed = review_res.json()
        assert reviewed['card']['reps'] == 1
        assert reviewed['card']['state'] == 2
        assert reviewed['card']['due'] == future_due
        assert reviewed['result']['source'] == 'flashcard'
        assert reviewed['result']['topic'] == 'Rate Laws'
        assert reviewed['result']['correct'] == 1
        assert reviewed['result']['total'] == 1
        assert reviewed['result']['score'] == 1.0

        # Card scheduled 4 days in the future is no longer due now.
        due_list = (await client.get('/study/flashcards', params={'due_only': 'true'})).json()
        assert due_list['due_count'] == 0
        assert due_list['cards'] == []
        assert due_list['total_count'] == 1

        # An 'again' review brings due back to now and records 0/1 in quiz_results.
        again_due = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        again_res = await client.post(f'/study/flashcards/{card_id}/review', json={
            'rating': 'again',
            'fsrs': {
                'due': again_due,
                'stability': 0.5,
                'difficulty': 6.2,
                'scheduled_days': 0,
                'learning_steps': 0,
                'reps': 2,
                'lapses': 1,
                'state': 3,
                'last_review': now_iso,
            },
        })
        assert again_res.status_code == 200
        assert again_res.json()['result']['correct'] == 0
        assert again_res.json()['result']['score'] == 0.0
        assert (await client.get('/study/flashcards', params={'due_only': 'true'})).json()['due_count'] == 1

        # Verify shared quiz_results table rows directly
        rows = store.db.execute(
            'SELECT topic, source, score, total, correct FROM quiz_results ORDER BY rowid'
        ).fetchall()
        assert rows == [
            ('Rate Laws', 'flashcard', 1.0, 1, 1),
            ('Rate Laws', 'flashcard', 0.0, 1, 0),
        ]

        # Delete card
        assert (await client.delete(f'/study/flashcards/{card_id}')).status_code == 200
        assert (await client.delete(f'/study/flashcards/{card_id}')).status_code == 404


async def test_quiz_generation_mcq_short_answer_rubric_grading_and_completion(tmp_path):
    store = Store(tmp_path)
    model = MockModel([
        # 1. Generate mixed quiz
        {
            'topic': 'Ionic Bonding',
            'title': 'Buffers Check',
            'questions': [
                {
                    'kind': 'mcq',
                    'prompt': 'What does a metal atom lose?',
                    'options': ['Protons', 'Electrons', 'Neutrons', 'Nothing'],
                    'correct_index': 1,
                    'explanation': 'Metals form cations.',
                },
                {
                    'kind': 'short_answer',
                    'prompt': 'Explain why MgO melts at a high temperature.',
                    'model_answer': 'Strong attraction between 2+ and 2- ions in a giant lattice.',
                    'rubric': [
                        'Strong attraction between ions',
                        'Giant lattice',
                    ],
                    'explanation': 'Higher charges attract more strongly.',
                },
            ],
        },
        # 2. Grade short answer against rubric
        {
            'correct': True,
            'score': 0.9,
            'feedback': 'Accurate.',
            'matched_criteria': [
                'Strong attraction between ions',
                'Giant lattice',
            ],
            'missed_criteria': [],
            'rubric_breakdown': [
                {'criterion': 'Strong attraction between ions', 'met': True, 'note': 'Clearly stated'},
                {'criterion': 'Giant lattice', 'met': True, 'note': 'Yes'},
            ],
        },
    ])
    app = make_test_app({'store': store}, model)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        gen = await client.post('/study/quizzes/generate', json={
            'topic': 'Ionic Bonding',
            'count': 2,
            'question_types': 'mixed',
        })
        assert gen.status_code == 200
        quiz = gen.json()['quiz']
        qid = quiz['id']
        assert quiz['topic'] == 'Ionic Bonding'
        assert len(quiz['questions']) == 2
        mcq_q, sa_q = quiz['questions']
        assert mcq_q['kind'] == 'mcq'
        assert sa_q['kind'] == 'short_answer'

        # Grade MCQ automatically (no extra model call)
        mcq_grade = (await client.post(f'/study/quizzes/{qid}/grade-question', json={
            'question_id': mcq_q['id'],
            'selected_index': 1,
        })).json()
        assert mcq_grade['correct'] is True
        assert mcq_grade['score'] == 1.0
        assert len(model.calls) == 1

        # Grade short answer via model against rubric
        sa_grade = (await client.post(f'/study/quizzes/{qid}/grade-question', json={
            'question_id': sa_q['id'],
            'answer': 'Its ions attract strongly in a giant lattice.',
        })).json()
        assert sa_grade['correct'] is True
        assert sa_grade['score'] == 0.9
        assert sa_grade['grading_failed'] is False
        assert len(sa_grade['matched_criteria']) == 2
        assert len(model.calls) == 2

        # Complete quiz and verify quiz_results persistence
        completed = (await client.post(f'/study/quizzes/{qid}/complete', json={
            'results': [
                {'question_id': mcq_q['id'], 'selected_index': 1},
                {'question_id': sa_q['id'], 'answer': 'Its ions attract strongly.', 'correct': True, 'score': 0.9},
            ],
        })).json()
        assert completed['total'] == 2
        assert completed['correct'] == 2
        assert completed['score'] == 0.95
        assert completed['quiz_result']['source'] == 'quiz'
        assert completed['quiz_result']['topic'] == 'Ionic Bonding'

        quizzes = (await client.get('/study/quizzes')).json()['quizzes']
        assert len(quizzes) == 1
        assert quizzes[0]['last_score'] == 0.95
        assert quizzes[0]['completed_at'] is not None


async def test_short_answer_grading_failure_allows_learner_self_grade(tmp_path):
    store = Store(tmp_path)
    model = MockModel([
        {
            'topic': 'Bonding',
            'title': 'Bonding Check',
            'questions': [
                {
                    'kind': 'short_answer',
                    'prompt': 'Define electronegativity with an example.',
                    'model_answer': 'The pull of an atom on a shared pair, such as fluorine.',
                    'rubric': ['Pull on a shared pair', 'Valid example'],
                    'explanation': 'Fluorine is highest.',
                },
            ],
        },
        ProviderError('Rate limit reached'),
    ])
    app = make_test_app({'store': store}, model)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        quiz = (await client.post('/study/quizzes/generate', json={
            'topic': 'Bonding',
            'count': 1,
            'question_types': 'short_answer',
        })).json()['quiz']
        qid = quiz['id']
        sa_id = quiz['questions'][0]['id']

        # When model fails, endpoint gracefully returns grading_failed=True plus rubric & model answer
        failed = (await client.post(f'/study/quizzes/{qid}/grade-question', json={
            'question_id': sa_id,
            'answer': 'How much an atom pulls electrons, like F.',
        })).json()
        assert failed['grading_failed'] is True
        assert 'Rate limit' in failed['error']
        assert len(failed['rubric']) == 2
        assert 'fluorine' in failed['model_answer']

        # Learner self-rates as partial
        self_rated = (await client.post(f'/study/quizzes/{qid}/grade-question', json={
            'question_id': sa_id,
            'answer': 'How much an atom pulls electrons, like F.',
            'self_grade': 'partial',
        })).json()
        assert self_rated['self_graded'] is True
        assert self_rated['score'] == 0.5
        assert self_rated['correct'] is False


async def test_store_swap_isolation_export_and_clear(tmp_path):
    store_a = Store(tmp_path / 'acct_a')
    store_b = Store(tmp_path / 'acct_b')
    ref = {'store': store_a}
    app = make_test_app(ref, MockModel([]))

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        await client.post('/study/flashcards', json={
            'topic': 'Alkanes',
            'front': 'General formula?',
            'back': 'CnH2n+2',
        })
        assert (await client.get('/study/flashcards')).json()['total_count'] == 1

        # Swap store like /history/session does
        ref['store'] = store_b
        assert (await client.get('/study/flashcards')).json()['total_count'] == 0

    exported_a = export_study_data(store_a.db)
    assert len(exported_a['flashcards']) == 1
    assert exported_a['flashcards'][0]['topic'] == 'Alkanes'

    clear_study_data(store_a.db)
    assert list_flashcards(store_a.db)['total_count'] == 0


def client_for(store, model):
    return AsyncClient(transport=ASGITransport(app=make_test_app({'store': store}, model)), base_url='http://test')


def mcq(prompt, options, correct=0):
    return {'kind': 'mcq', 'prompt': prompt, 'options': options, 'correct_index': correct, 'explanation': ''}


async def test_chemically_wrong_items_are_sent_back_and_never_saved(tmp_path):
    good = mcq('What is an acid?', ['A proton donor', 'A proton acceptor', 'A salt'])
    wrong = mcq('What is the molar mass of CO2?', ['28.01 g/mol', '44.01 g/mol', '12.01 g/mol'])
    model = MockModel([{'topic': 'Moles', 'questions': [good, wrong]}, {'topic': 'Moles', 'questions': [good, {**wrong, 'correct_index': 1}]}])
    async with client_for(Store(tmp_path), model) as client:
        quiz = (await client.post('/study/quizzes/generate', json={'topic': 'Moles', 'count': 2})).json()['quiz']
        assert [q['prompt'] for q in quiz['questions']] == [good['prompt'], wrong['prompt']]
        assert quiz['questions'][1]['options'][quiz['questions'][1]['correct_index']] == '44.01 g/mol'
        assert 'the correct value is 44.01 g/mol' in model.calls[1]['messages'][-1]['content']['text']


async def test_an_item_still_wrong_after_one_retry_is_left_out(tmp_path):
    cards = {'cards': [{'front': 'Balance: H2 + O2 → H2O', 'back': 'H2 + O2 → H2O'}, {'front': 'Define pH.', 'back': '-log[H⁺]'}]}
    async with client_for(Store(tmp_path), MockModel([cards, cards])) as client:
        body = (await client.post('/study/flashcards/generate', json={'topic': 'Acids', 'count': 2})).json()
        assert [c['front'] for c in body['cards']] == ['Define pH.'] and body['count'] == 1


async def test_good_items_survive_a_failed_retry(tmp_path):
    cards = {'cards': [{'front': 'Define pH.', 'back': '-log[H⁺]'}, {'front': 'x' * 601, 'back': 'y'}]}
    async with client_for(Store(tmp_path), MockModel([cards, ProviderError('Rate limit')])) as client:
        assert (await client.post('/study/flashcards/generate', json={'topic': 'Acids', 'count': 2})).json()['count'] == 1


@pytest.mark.parametrize('bad', [
    mcq('Pick one', ['A', 'A', 'B']), mcq('Pick one', ['A', '', 'B', 'C'], 2), mcq('Pick one', ['A', 'B', 'C'], 3), mcq('Pick one', ['A', 'B']),
    {'kind': 'short_answer', 'prompt': 'Why?', 'model_answer': 'Because', 'rubric': []}, {'kind': 'essay', 'prompt': 'Why?'}, 'text', None,
])
async def test_malformed_questions_are_refused_in_plain_words(tmp_path, bad):
    reply = {'questions': [bad]}
    async with client_for(Store(tmp_path), MockModel([reply, reply])) as client:
        response = await client.post('/study/quizzes/generate', json={'topic': 'Moles', 'count': 1})
        assert response.status_code == 502
        assert response.json()['detail'].startswith('The AI model did not return usable study questions.')
        assert (await client.get('/study/quizzes')).json() == {'quizzes': []}


async def test_unexpected_provider_errors_do_not_reach_the_learner(tmp_path):
    async with client_for(Store(tmp_path), MockModel([RuntimeError('PRIVATE prompt text')])) as client:
        response = await client.post('/study/flashcards/generate', json={'topic': 'Moles'})
        assert response.status_code == 502 and 'PRIVATE' not in response.text


async def test_question_types_and_counts_are_enforced(tmp_path):
    items = [mcq(f'Question {n}?', ['A', 'B', 'C']) for n in range(6)]
    async with client_for(Store(tmp_path), MockModel([{'questions': items}, {'questions': items}, {'questions': items}])) as client:
        assert len((await client.post('/study/quizzes/generate', json={'topic': 'Moles', 'count': 3})).json()['quiz']['questions']) == 3
        assert (await client.post('/study/quizzes/generate', json={'topic': 'Moles', 'count': 3, 'question_types': 'short_answer'})).status_code == 502


async def test_calculations_are_graded_without_the_model(tmp_path):
    store = Store(tmp_path)
    quiz = save_quiz(store.db, 'Moles', 'Moles', [{'kind': 'short_answer', 'prompt': 'What is the molar mass of CO2?', 'model_answer': '44.01 g/mol', 'rubric': ['44.01 g/mol']}])
    async with client_for(store, MockModel([])) as client:
        async def grade(answer):
            return (await client.post(f"/study/quizzes/{quiz['id']}/grade-question", json={'question_id': quiz['questions'][0]['id'], 'answer': answer})).json()
        assert (await grade('44 g/mol'))['score'] == 1.0
        wrong = await grade('28 g/mol')
        assert wrong['correct'] is False and '44.01 g/mol' in wrong['feedback'] and wrong['missed_criteria'] == ['44.01 g/mol']
        assert (await grade('  '))['feedback'] == 'No answer was entered.'


async def test_the_score_decides_whether_a_graded_answer_is_right(tmp_path):
    store = Store(tmp_path)
    quiz = save_quiz(store.db, 'Acids', 'Acids', [{'kind': 'short_answer', 'prompt': 'Define an acid.', 'model_answer': 'Proton donor', 'rubric': ['Proton donor']}])
    async with client_for(store, MockModel([{'correct': True, 'score': 0.2, 'feedback': 'No.'}, {'score': 7}, 'x'])) as client:
        body = {'question_id': quiz['questions'][0]['id'], 'answer': 'A sour thing'}
        assert (await client.post(f"/study/quizzes/{quiz['id']}/grade-question", json=body)).json()['correct'] is False
        failed = (await client.post(f"/study/quizzes/{quiz['id']}/grade-question", json=body)).json()
        assert failed['grading_failed'] is True and failed['error'] == 'The AI model did not return a usable grade.'


async def test_quiz_completion_cannot_be_padded(tmp_path):
    store = Store(tmp_path)
    quiz = save_quiz(store.db, 'Acids', 'Acids', [mcq('A?', ['x', 'y', 'z']), mcq('B?', ['x', 'y', 'z'])])
    first, second = (q['id'] for q in quiz['questions'])
    async with client_for(store, MockModel([])) as client:
        url = f"/study/quizzes/{quiz['id']}/complete"
        assert (await client.post(url, json={'results': [{'question_id': first, 'selected_index': 0}] * 2})).status_code == 400
        assert (await client.post(url, json={'results': [{'question_id': 'other', 'selected_index': 0}]})).status_code == 400
        done = (await client.post(url, json={'results': [{'question_id': first, 'selected_index': 0}, {'question_id': second, 'correct': True, 'score': 1}]})).json()
        assert (done['correct'], done['total'], done['score']) == (1, 2, 0.5)  # a skipped question is not right


FSRS = {'due': '2030-01-01T00:00:00Z', 'stability': 1, 'difficulty': 1, 'scheduled_days': 1, 'reps': 1, 'lapses': 0, 'state': 2}


@pytest.mark.parametrize('change', [{'due': 'sometime soon'}, {'state': 4}, {'reps': -1}, {'last_review': 'yesterday'}])
async def test_review_state_is_validated(tmp_path, change):
    store = Store(tmp_path)
    card = save_flashcard(store.db, 'Acids', 'Q', 'A')
    async with client_for(store, MockModel([])) as client:
        raw = json.dumps({'rating': 'good', 'fsrs': {**FSRS, **change}})
        assert (await client.post(f"/study/flashcards/{card['id']}/review", content=raw, headers={'Content-Type': 'application/json'})).status_code == 422
        assert get_flashcard(store.db, card['id'])['reps'] == 0


@pytest.mark.parametrize('value', [float('inf'), float('nan')])
def test_review_numbers_must_be_finite(value):
    # A stored infinity could not be sent back as JSON, which would break the whole card list.
    with pytest.raises(ValueError):
        FsrsStatePayload(**{**FSRS, 'stability': value})


@pytest.mark.parametrize('route,body', [
    ('/study/flashcards', {'topic': 'a', 'front': ' ', 'back': 'b'}), ('/study/flashcards', {'topic': 'a', 'front': 'x' * 601, 'back': 'b'}),
    ('/study/flashcards/generate', {}), ('/study/flashcards/generate', {'topic': '  '}), ('/study/flashcards/generate', {'topic': 'x' * 121}),
    ('/study/flashcards/generate', {'topic': 'a', 'count': 21}), ('/study/quizzes/generate', {'topic': 'a', 'count': 16}),
])
async def test_limits(tmp_path, route, body):
    async with client_for(Store(tmp_path), MockModel([])) as client:
        assert (await client.post(route, json=body)).status_code == 422


def test_leftover_latex_becomes_plain_chemistry():
    assert study_text(r'\ce{SO4^{2-} + Ba^2+ -> BaSO4}') == 'SO₄²⁻ + Ba²⁺ → BaSO₄'
    assert study_text(r'$K_a = \frac{[H^+][A^-]}{[HA]}$') == 'K_a = ([H⁺][A⁻])/([HA])'
    assert study_text(r'25 $^\circ$C, $\Delta H$ = 5 $\times$ 10$^{3}$') == '25 °C, ΔH = 5 × 10³'
    assert study_text('SN2 at C2 of CH3Br') == 'SN2 at C2 of CH3Br'
