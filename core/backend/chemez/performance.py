"""Opt-in local numeric timings; never log request content or credentials."""
import json
import os
import sys
from time import perf_counter

STAGES={'backend.imports','backend.app','backend.socket','chemistry','provider.first_token','provider.complete'}

def timer(stage):
    start=perf_counter()
    finished=False
    def finish():
        nonlocal finished
        if finished:
            return
        finished=True
        if os.environ.get('CHEMEZ_PERF')=='1' and stage in STAGES:
            print(json.dumps({'type':'timing','stage':stage,'ms':round((perf_counter()-start)*1000,1)}),file=sys.stderr,flush=True)
    return finish
