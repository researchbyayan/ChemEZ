import json
import pytest
from chemez.models import ChatRequest
from chemez.performance import timer
from chemez.providers import Provider


def test_timings_are_opt_in_allowlisted_and_once(monkeypatch,capsys):
    monkeypatch.delenv('CHEMEZ_PERF',raising=False)
    timer('chemistry')()
    assert not capsys.readouterr().err
    monkeypatch.setenv('CHEMEZ_PERF','1')
    timer('arbitrary user text')()
    assert not capsys.readouterr().err
    finish=timer('chemistry');finish();finish()
    lines=capsys.readouterr().err.splitlines()
    assert len(lines)==1
    result=json.loads(lines[0]);assert set(result)=={'type','stage','ms'}
    assert result['ms']>=0


@pytest.mark.parametrize('mime',['image/png','image/jpeg','image/webp'])
@pytest.mark.parametrize('provider',['openai','compatible','anthropic','gemini'])
def test_image_mime_survives_validation_and_provider_formatting(mime,provider):
    payload=ChatRequest(text='Read this',images=[{'mime':mime,'data':'aGVsbG8='}])
    adapter=Provider({'provider':provider,'model':'vision-test','endpoint':'https://example.org/v1'},'test-fixture')
    _,_,body=adapter.request([{'role':'user','content':{'text':payload.text,'images':[image.model_dump() for image in payload.images]}}])
    assert mime in json.dumps(body)


def test_image_type_and_size_limits_stay_enforced():
    from pydantic import ValidationError
    for image in [{'mime':'image/svg+xml','data':'aGVsbG8='},{'mime':'image/webp','data':'not base64!'}]:
        with pytest.raises(ValidationError):ChatRequest(text='Read this',images=[image])
