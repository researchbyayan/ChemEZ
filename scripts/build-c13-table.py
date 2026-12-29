"""Build ChemEZ's ¹³C shift tables from NMRShiftDB2 (nmrshiftdb2withsignals.sd) or existing .json.gz.

Usage:
  python scripts/build-c13-table.py path/to/nmrshiftdb2withsignals.sd
  python scripts/build-c13-table.py --from-json   (builds c13_shifts.sqlite3 from c13_shifts.json.gz)

For every assigned carbon, the structure around it (radius 1-4 bonds) is written as a
canonical key, and the measured shifts for each key are reduced to a median and a count.
The compact indexed SQLite table (4096 hash buckets, 10 bytes per entry) stays <= 3.5 MB
and loads in ~1 ms without decompressing the full JSON dictionary into RAM.
Data: NMRShiftDB2, extended ODC Open Database License (see THIRD_PARTY_NOTICES.md).
"""
import gzip
import hashlib
import json
import re
import sqlite3
import statistics
import struct
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'core' / 'backend'))
from chemez.c13 import BUCKET_BITS, BUCKET_COUNT, ENTRY_SIZE, RADII, hash_key

DATA_DIR = ROOT / 'core' / 'backend' / 'chemez' / 'data'
JSON_OUT = DATA_DIR / 'c13_shifts.json.gz'
SQLITE_OUT = DATA_DIR / 'c13_shifts.sqlite3'
SIGNAL = re.compile(r'([\d.]+);[^;|]*;(\d+)')


def write_sqlite(table: dict, out: Path = SQLITE_OUT) -> Path:
    """Pack {radius_str: {key: [median_shift, count]}} into a compact indexed read-only SQLite file."""
    buckets: list[list[tuple[bytes, int, int]]] = [[] for _ in range(BUCKET_COUNT)]
    seen = set()
    total = 0
    for radius_str, entries in table.items():
        radius = int(radius_str)
        for key, pair in entries.items():
            shift, count = float(pair[0]), int(pair[1])
            bucket, tag = hash_key(radius, key)
            full = (bucket, tag)
            if full in seen:
                raise ValueError(f'Hash collision detected while building {out.name} for radius={radius} key={key}')
            seen.add(full)
            shift10 = int(round(shift * 10))
            if not 0 <= shift10 <= 65535:
                raise ValueError(f'Shift out of uint16 range: {shift}')
            buckets[bucket].append((tag, shift10, min(count, 65535)))
            total += 1
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix('.sqlite3.tmp')
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    try:
        con.execute('PRAGMA page_size = 4096')
        con.execute('PRAGMA journal_mode = OFF')
        con.execute('PRAGMA synchronous = OFF')
        con.execute('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        con.execute('CREATE TABLE buckets (b INTEGER PRIMARY KEY, data BLOB NOT NULL)')
        con.execute('INSERT INTO meta VALUES (?, ?)', ('format', 'blake2b60-v1'))
        con.execute('INSERT INTO meta VALUES (?, ?)', ('bucket_bits', str(BUCKET_BITS)))
        con.execute('INSERT INTO meta VALUES (?, ?)', ('entry_size', str(ENTRY_SIZE)))
        con.execute('INSERT INTO meta VALUES (?, ?)', ('count', str(total)))
        rows = []
        for idx, items in enumerate(buckets):
            if not items:
                continue
            items.sort(key=lambda item: item[0])
            blob = b''.join(tag + struct.pack('<HH', shift10, cnt) for tag, shift10, cnt in items)
            rows.append((idx, blob))
        con.executemany('INSERT INTO buckets (b, data) VALUES (?, ?)', rows)
        con.commit()
        con.execute('VACUUM')
        con.commit()
    finally:
        con.close()
    tmp.replace(out)
    size_kb = out.stat().st_size / 1024
    print(f'{total} environments ({len(rows)} buckets) -> {out} ({size_kb:.1f} KB)')
    return out


def build_from_json(source: Path = JSON_OUT, out: Path = SQLITE_OUT) -> Path:
    with gzip.open(source, 'rt', encoding='utf8') as handle:
        table = json.load(handle)['table']
    return write_sqlite(table, out)


def main(source: str):
    if source == '--from-json':
        build_from_json()
        return
    if source.endswith('.json.gz'):
        build_from_json(Path(source))
        return
    from rdkit import Chem, RDLogger
    from chemez.c13 import environment_keys

    RDLogger.DisableLog('rdApp.*')
    shifts = defaultdict(list)
    supplier = Chem.SDMolSupplier(source, removeHs=True, sanitize=True)
    used = 0
    for mol in supplier:
        if mol is None:
            continue
        spectra = [mol.GetProp(name) for name in mol.GetPropNames() if name.startswith('Spectrum 13C')]
        if not spectra:
            continue
        used += 1
        # One spectrum per molecule (the first) keeps repeated records from dominating.
        for value, atom in SIGNAL.findall(spectra[0]):
            index = int(atom)
            if index >= mol.GetNumAtoms() or mol.GetAtomWithIdx(index).GetSymbol() != 'C':
                continue
            for radius, key in environment_keys(mol, index).items():
                shifts[(radius, key)].append(float(value))
    table = {}
    for (radius, key), values in shifts.items():
        if len(values) >= (1 if radius < 4 else 2):
            table.setdefault(str(radius), {})[key] = [round(statistics.median(values), 1), len(values)]
    JSON_OUT.parent.mkdir(exist_ok=True)
    with gzip.open(JSON_OUT, 'wt', encoding='utf8') as handle:
        json.dump({'source': 'NMRShiftDB2 (nmrshiftdb2withsignals.sd)', 'molecules': used, 'radii': RADII, 'table': table}, handle, separators=(',', ':'))
    print(f'{used} molecules, {sum(len(v) for v in table.values())} environments -> {JSON_OUT} ({JSON_OUT.stat().st_size // 1024} KB)')
    write_sqlite(table, SQLITE_OUT)


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '--from-json')
