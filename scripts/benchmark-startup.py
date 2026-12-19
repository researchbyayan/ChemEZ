"""Measure development backend readiness with fresh profiles and no provider calls.
Profiles remain in the system temp folder; output contains only timings and runtime facts.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import secrets
import selectors
import subprocess
import sys
import tempfile
from time import perf_counter,sleep
import urllib.request


def measure():
    root=Path(__file__).resolve().parent.parent
    profile=tempfile.mkdtemp(prefix='ChemEZ startup measurement ')
    token=secrets.token_hex(32)
    started=perf_counter()
    selector=selectors.DefaultSelector()
    child=subprocess.Popen([sys.executable,str(root/'core/backend/run.py')],env={**os.environ,'CHEMEZ_TOKEN':token,'CHEMEZ_DATA_DIR':profile,'CHEMEZ_PERF':'1'},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        selector.register(child.stdout,selectors.EVENT_READ)
        port=None
        while perf_counter()-started<60:
            if not selector.select(.1):continue
            line=child.stdout.readline()
            if not line:raise RuntimeError('Backend exited before readiness.')
            try:message=json.loads(line)
            except ValueError:continue
            if message.get('ready'):port=message['port'];break
        if not port:raise RuntimeError('Backend startup timed out.')
        ready=perf_counter()
        while perf_counter()-started<65:
            try:
                request=urllib.request.Request(f'http://127.0.0.1:{port}/health',headers={'Authorization':'Bearer '+token})
                with urllib.request.urlopen(request,timeout=2) as response:
                    if response.status==200:break
            except Exception:sleep(.025)
        else:raise RuntimeError('Backend health timed out.')
        return {'ready_ms':round((ready-started)*1000,1),'health_ms':round((perf_counter()-started)*1000,1)}
    finally:
        child.terminate()
        try:child.wait(timeout=8)
        except subprocess.TimeoutExpired:child.kill();child.wait()
        selector.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--runs',type=int,default=3);parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    if not 1<=args.runs<=10:parser.error('Use 1 to 10 runs.')
    report={'kind':'development backend, fresh profile, no provider calls','python':platform.python_version(),'os':platform.system(),'architecture':platform.machine(),'runs':[measure() for _ in range(args.runs)]}
    if args.output:args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report,indent=2))
