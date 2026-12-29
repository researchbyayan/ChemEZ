"""¹³C shift prediction from measured NMRShiftDB2 spectra (no hand-written shift rules).

Each carbon's surroundings within 1-4 bonds become a canonical key; the prediction is the
median measured shift of the largest radius seen often enough in the database. The table
is built by scripts/build-c13-table.py. Uses an indexed read-only SQLite table when present
(fast ~1 ms cold open, low RAM) and falls back cleanly to c13_shifts.json.gz if absent.
"""
import gzip
import hashlib
import json
import sqlite3
import struct
import threading
from functools import lru_cache
from pathlib import Path

RADII = [1, 2, 3, 4]
BUCKET_BITS = 12
BUCKET_COUNT = 1 << BUCKET_BITS  # 4096 buckets
TAG_SIZE = 6  # 48-bit tag -> 60-bit total BLAKE2b hash per (radius, key)
ENTRY_SIZE = TAG_SIZE + 4  # 6-byte tag + uint16 shift*10 + uint16 count

DATA_DIR = Path(__file__).with_name('data')
SQLITE_TABLE = DATA_DIR / 'c13_shifts.sqlite3'
TABLE = DATA_DIR / 'c13_shifts.json.gz'

_LOCAL = threading.local()


def _chem():
    from rdkit import Chem
    return Chem


def hash_key(radius: int, key: str) -> tuple[int, bytes]:
    """Return (12-bit bucket index, 6-byte sorted lookup tag) for a (radius, SMILES) environment."""
    digest = hashlib.blake2b(f'{radius}:{key}'.encode('utf8'), digest_size=8).digest()
    val = int.from_bytes(digest, 'big')
    bucket = (val >> 52) & (BUCKET_COUNT - 1)
    tag = ((val >> 4) & ((1 << 48) - 1)).to_bytes(TAG_SIZE, 'big')
    return bucket, tag


def environment_keys(mol, index):
    """{radius: canonical SMILES of the atoms within that many bonds, centre marked}."""
    Chem = _chem()
    keys = {}
    for radius in RADII:
        bonds = Chem.FindAtomEnvironmentOfRadiusN(mol, radius, index)
        if not bonds and radius > 1:
            break
        atoms = {index} | {a for b in bonds for a in (mol.GetBondWithIdx(b).GetBeginAtomIdx(), mol.GetBondWithIdx(b).GetEndAtomIdx())}
        marked = Chem.RWMol(mol)
        marked.GetAtomWithIdx(index).SetAtomMapNum(1)
        keys[radius] = Chem.MolFragmentToSmiles(marked, atomsToUse=sorted(atoms), bondsToUse=list(bonds) or None, canonical=True, allHsExplicit=True)
        if len(bonds) == 0:
            break
    return keys


def _sqlite_conn():
    if not SQLITE_TABLE.exists():
        return None
    cached_path = getattr(_LOCAL, 'c13_path', None)
    conn = getattr(_LOCAL, 'c13_conn', None)
    if conn is not None and cached_path == SQLITE_TABLE:
        return conn
    if conn is not None:
        try:
            conn.close()
        except sqlite3.Error:
            pass
    try:
        uri = f'file:{SQLITE_TABLE.resolve().as_posix()}?mode=ro&immutable=1'
        conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
        conn.execute('SELECT 1 FROM buckets LIMIT 1').fetchone()
        _LOCAL.c13_conn = conn
        _LOCAL.c13_path = SQLITE_TABLE
        return conn
    except sqlite3.Error:
        return None


def _sqlite_lookup(conn: sqlite3.Connection, radius: int, key: str):
    bucket, tag = hash_key(radius, key)
    row = conn.execute('SELECT data FROM buckets WHERE b=?', (bucket,)).fetchone()
    if not row:
        return None
    data = row[0]
    lo, hi = 0, len(data) // ENTRY_SIZE
    while lo < hi:
        mid = (lo + hi) // 2
        off = mid * ENTRY_SIZE
        mid_tag = data[off:off + TAG_SIZE]
        if mid_tag < tag:
            lo = mid + 1
        elif mid_tag > tag:
            hi = mid
        else:
            shift10, count = struct.unpack_from('<HH', data, off + TAG_SIZE)
            return [shift10 / 10.0, count]
    return None


@lru_cache(maxsize=1)
def _table():
    if not TABLE.exists():
        return None
    with gzip.open(TABLE, 'rt', encoding='utf8') as handle:
        return json.load(handle)['table']


def available():
    if _sqlite_conn() is not None:
        return True
    return _table() is not None


def _lookup_fn():
    conn = _sqlite_conn()
    if conn is not None:
        return lambda radius, key: _sqlite_lookup(conn, radius, key)
    table = _table()
    if table is None:
        return None
    return lambda radius, key: table.get(str(radius), {}).get(key)


def predict(smiles):
    """[(carbon number, atom indices, predicted δ, observations, radius)] per distinct carbon, or None."""
    lookup = _lookup_fn()
    if lookup is None:
        return None
    Chem = _chem()
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None
    ranks = list(Chem.CanonicalRankAtoms(mol, breakTies=False))
    groups = {}
    for atom in mol.GetAtoms():
        if atom.GetSymbol() == 'C':
            groups.setdefault(ranks[atom.GetIdx()], []).append(atom.GetIdx())
    result = []
    for number, atoms in enumerate(groups.values(), 1):
        keys = environment_keys(mol, atoms[0])
        # A key spanning the whole molecule is an exact match to a measured compound.
        whole = {radius for radius in keys if len({atoms[0]} | {a for b in Chem.FindAtomEnvironmentOfRadiusN(mol, radius, atoms[0]) for a in (mol.GetBondWithIdx(b).GetBeginAtomIdx(), mol.GetBondWithIdx(b).GetEndAtomIdx())}) == mol.GetNumAtoms()}
        found = None
        for radius in sorted(keys, reverse=True):
            entry = lookup(radius, keys[radius])
            if entry and entry[1] >= (1 if radius in whole else 3 if radius < 4 else 2):
                found = (entry[0], entry[1], radius)
                break
        if found is None:
            for radius in sorted(keys, reverse=True):
                entry = lookup(radius, keys[radius])
                if entry:
                    found = (entry[0], entry[1], radius)
                    break
        result.append((number, atoms, *(found or (None, 0, 0))))
    return result
