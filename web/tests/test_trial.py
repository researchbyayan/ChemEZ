import asyncio

import pytest

from chemez.providers import ProviderError
from web.trial import Trial, read_settings


class FakeTrialProvider:
    asked = []
    broken = set()

    def __init__(self, config, key, transport=None):
        self.config = config
        self.key = key

    async def stream(self, messages, system=None):
        model = self.config['model']
        self.asked.append((self.config['endpoint'], model, self.key))
        if model in self.broken:
            raise ProviderError('rate limited')
        yield 'Water is H2O.'


def _collect(coro):
    async def run():
        return ''.join([chunk async for chunk in coro])
    return asyncio.run(run())


def test_read_settings_from_trial_env(tmp_path):
    env_file = tmp_path / 'trial.env'
    env_file.write_text(
        '# Shared LabEZ trial bank\n'
        'TRIAL_USES=5\n'
        'TRIAL_CHAT_1=https://integrate.api.nvidia.com/v1|nvidia/nemotron-3|k1\n'
        'TRIAL_IMAGE_1=https://integrate.api.nvidia.com/v1|meta/vision|kv1\n'
    )
    settings = read_settings({'TRIAL_ENV_FILE': str(env_file)})
    assert settings['TRIAL_USES'] == '5'
    assert 'nemotron-3' in settings['TRIAL_CHAT_1']
    assert 'vision' in settings['TRIAL_IMAGE_1']


def test_cycling_failover_and_image_routing():
    FakeTrialProvider.asked, FakeTrialProvider.broken = [], {'nvidia/nemotron-3'}
    trial = Trial(
        {
            'TRIAL_CHAT_1': 'https://integrate.api.nvidia.com/v1|nvidia/nemotron-3|k1',
            'TRIAL_CHAT_2': 'https://integrate.api.nvidia.com/v1|deepseek-ai/deepseek|k2',
            'TRIAL_IMAGE_1': 'https://integrate.api.nvidia.com/v1|meta/vision|kv1',
            'TRIAL_USES': '5',
            'TRIAL_DAILY_MAX': '50',
        },
        provider=FakeTrialProvider,
    )
    guest = trial.guest('')
    trial.begin(guest)
    out = _collect(trial.stream(guest, [{'role': 'user', 'content': 'Hi'}], 'You are ChemEZ.'))
    trial.finish(guest, 'from:127.0.0.1')
    assert out == 'Water is H2O.'
    assert FakeTrialProvider.asked == [
        ('https://integrate.api.nvidia.com/v1', 'nvidia/nemotron-3', 'k1'),
        ('https://integrate.api.nvidia.com/v1', 'deepseek-ai/deepseek', 'k2'),
    ]
    assert trial.left(guest) == 4

    FakeTrialProvider.asked = []
    trial.begin(guest)
    _collect(trial.stream(guest, [{'role': 'user', 'content': {'text': 'See?', 'images': ['abc']}}], 'You are ChemEZ.'))
    trial.finish(guest, 'from:127.0.0.1')
    assert FakeTrialProvider.asked == [('https://integrate.api.nvidia.com/v1', 'meta/vision', 'kv1')]
    assert trial.left(guest) == 3


def test_openrouter_rejects_paid_models():
    with pytest.raises(RuntimeError):
        Trial({'TRIAL_API_KEY': 'fake', 'TRIAL_API_URL': 'https://openrouter.ai/api/v1', 'TRIAL_CHAT_MODELS': 'openai/gpt-4o'})


def test_reads_model_heading_and_numbered_nvidia_keys(tmp_path):
    env_file = tmp_path / 'trial.env'
    env_file.write_text(
        'TRIAL_API_KEY=\n'
        'TRIAL_API_URL=https://openrouter.ai/api/v1\n'
        'TRIAL_USES=5\n'
        'TRIAL_DAILY_MAX=50\n'
        '\n'
        'nvidia/nemotron-3-ultra-550b-a55b\n'
        '1. nvapi-fake-1\n'
        '2. nvapi-fake-2\n'
        '3. nvapi-fake-3\n'
        '4. nvapi-fake-4\n'
        '5. nvapi-fake-5\n'
        '\n'
        'thinkingmachines/inkling-2-small\n'
        '1. nvapi-fake-6\n'
        '2. nvapi-fake-7\n'
        '3. nvapi-fake-8\n'
        '\n'
        'qwen/qwen4-35b-a3b\n'
        '1. nvapi-fake-9\n'
        '2. nvapi-fake-10\n'
        '3. nvapi-fake-11\n'
        '\n'
        'nvidia/ising-calibration-1.5-31b\n'
        '1. nvapi-fake-12\n'
        '2. nvapi-fake-13\n'
        '3. nvapi-fake-14\n'
    )
    settings = read_settings({'TRIAL_ENV_FILE': str(env_file)})
    trial = Trial(settings, provider=FakeTrialProvider)
    assert len(trial.chat_slots) == 14
    assert trial.chat_slots[0] == ('https://integrate.api.nvidia.com/v1', 'nvidia/nemotron-3-ultra-550b-a55b', 'nvapi-fake-1')
    assert ('https://integrate.api.nvidia.com/v1', 'nvidia/ising-calibration-1.5-31b', 'nvapi-fake-14') in trial.chat_slots
    assert [slot[1] for slot in trial.chat_slots[:4]] == [
        'nvidia/nemotron-3-ultra-550b-a55b',
        'thinkingmachines/inkling-2-small',
        'qwen/qwen4-35b-a3b',
        'nvidia/ising-calibration-1.5-31b',
    ]


# In two parts, so the secret check does not take it for a real key.
SHARED_KEY = 'sk-or' + '-fake-shared'


def test_openrouter_key_and_nvidia_keys_are_all_used(tmp_path):
    env_file = tmp_path / 'trial.env'
    env_file.write_text(
        f'TRIAL_API_KEY={SHARED_KEY}\n'
        'TRIAL_API_URL=https://openrouter.ai/api/v1\n'
        'TRIAL_CHAT_MODELS=nvidia/nemotron-3-ultra-550b-a55b:free,z-ai/glm-5.3:free\n'
        'TRIAL_IMAGE_MODELS=nvidia/nemotron-3.5-super-vl:free,google/gemma-4-31b-it:free\n'
        'TRIAL_USES=5\n'
        '\n'
        'nvidia/nemotron-3-ultra-550b-a55b\n'
        '1. nvapi-fake-1\n'
        '2. nvapi-fake-2\n'
        '\n'
        'qwen/qwen4-35b-a3b\n'
        '1. nvapi-fake-3\n'
    )
    trial = Trial(read_settings({'TRIAL_ENV_FILE': str(env_file)}), provider=FakeTrialProvider)
    nvidia, openrouter = 'https://integrate.api.nvidia.com/v1', 'https://openrouter.ai/api/v1'
    assert set(trial.chat_slots) == {
        (nvidia, 'nvidia/nemotron-3-ultra-550b-a55b', 'nvapi-fake-1'),
        (nvidia, 'nvidia/nemotron-3-ultra-550b-a55b', 'nvapi-fake-2'),
        (nvidia, 'qwen/qwen4-35b-a3b', 'nvapi-fake-3'),
        (openrouter, 'nvidia/nemotron-3-ultra-550b-a55b:free', SHARED_KEY),
        (openrouter, 'z-ai/glm-5.3:free', SHARED_KEY),
    }
    assert trial.image_slots == [
        (openrouter, 'nvidia/nemotron-3.5-super-vl:free', SHARED_KEY),
        (openrouter, 'google/gemma-4-31b-it:free', SHARED_KEY),
    ]


def test_dead_model_cooldown_skips_permanent_failures():
    seen = []

    class FlakyProvider:
        def __init__(self, config, key, transport=None):
            self.config = config
            self.key = key

        async def stream(self, messages, system=None):
            model = self.config['model']
            seen.append(model)
            if model == 'broken/model-404':
                raise ProviderError('The model or endpoint was not found (404).')
            yield 'Ok.'

    trial = Trial(
        {
            'TRIAL_CHAT_1': 'https://integrate.api.nvidia.com/v1|broken/model-404|k1',
            'TRIAL_CHAT_2': 'https://integrate.api.nvidia.com/v1|working/model|k2',
            'TRIAL_USES': '5',
            'TRIAL_DAILY_MAX': '50',
        },
        provider=FlakyProvider,
    )
    g1 = trial.guest('')
    trial.begin(g1)
    assert _collect(trial.stream(g1, [{'role': 'user', 'content': 'Hi'}], 'You are ChemEZ.')) == 'Ok.'
    assert seen == ['broken/model-404', 'working/model']

    # Second visitor should skip broken/model-404 immediately (0 wasted calls)
    seen.clear()
    g2 = trial.guest('')
    trial.begin(g2)
    assert _collect(trial.stream(g2, [{'role': 'user', 'content': 'Hi again'}], 'You are ChemEZ.')) == 'Ok.'
    assert seen == ['working/model']


def test_nvidia_live_fallbacks_prioritized_for_nvapi_keys():
    trial = Trial(
        {
            'TRIAL_CHAT_1': 'https://integrate.api.nvidia.com/v1|nvidia/nemotron-3-ultra-550b-a55b|nvapi-fake-1',
            'TRIAL_USES': '5',
        },
        provider=FakeTrialProvider,
    )
    ordered = trial._next_slots(pictures=False)
    assert ordered[0][1] == 'nvidia/nemotron-3.5-lightning-30b-a3b'
    assert ordered[0][2] == 'nvapi-fake-1'


def test_daily_utc_reset_in_memory_from_cookie_and_legacy_cookie(monkeypatch):
    import web.trial as trial_mod

    current_day = ['2026-12-28']
    monkeypatch.setattr(trial_mod.time, 'strftime', lambda fmt, *_a: current_day[0])

    settings = {
        'TRIAL_CHAT_1': 'https://integrate.api.nvidia.com/v1|nvidia/nemotron-3|k1',
        'TRIAL_USES': '5',
        'TRIAL_DAILY_MAX': '50',
    }
    FakeTrialProvider.asked, FakeTrialProvider.broken = [], set()
    trial = Trial(settings, provider=FakeTrialProvider)
    guest = trial.guest('')
    assert guest.day == '2026-12-28' and trial.left(guest) == 5

    for _ in range(5):
        trial.begin(guest)
        _collect(trial.stream(guest, [{'role': 'user', 'content': 'Hi'}], 'You are ChemEZ.'))
        trial.finish(guest, 'from:127.0.0.1')

    assert trial.left(guest) == 0
    assert trial.refusal(guest, 'from:127.0.0.1') == trial_mod.USED_UP
    assert 'today' in trial_mod.USED_UP.lower() and 'tomorrow' in trial_mod.USED_UP.lower()
    assert '\u2014' not in trial_mod.USED_UP

    day1_cookie = trial.cookie(guest)
    parts = day1_cookie.split('.')
    assert len(parts) == 4 and parts[1] == '5' and parts[2] == '2026-12-28'

    # Same day on a fresh Trial preserves exhausted count.
    same_day_fresh = Trial(settings, provider=FakeTrialProvider)
    restored_same = same_day_fresh.guest(day1_cookie)
    assert restored_same.name == guest.name and same_day_fresh.left(restored_same) == 0

    # Advance to next UTC calendar day: both in-memory guest and cookie on a fresh Trial reset to 5!
    current_day[0] = '2026-12-29'
    assert trial.left(guest) == 5
    assert guest.day == '2026-12-29'
    assert trial.refusal(guest, 'from:127.0.0.1') == ''

    next_day_fresh = Trial(settings, provider=FakeTrialProvider)
    restored_next = next_day_fresh.guest(day1_cookie)
    assert restored_next.name == guest.name
    assert restored_next.day == '2026-12-29'
    assert next_day_fresh.left(restored_next) == 5

    # Legacy 3-part cookie (name.used.sig) preserves name and resets used to 0 for today.
    legacy_payload = f'{guest.name}.5'
    legacy_cookie = legacy_payload + '.' + next_day_fresh._sign(legacy_payload)
    legacy_fresh = Trial(settings, provider=FakeTrialProvider)
    restored_legacy = legacy_fresh.guest(legacy_cookie)
    assert restored_legacy.name == guest.name
    assert restored_legacy.day == '2026-12-29'
    assert legacy_fresh.left(restored_legacy) == 5
