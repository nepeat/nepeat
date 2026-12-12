"""Rebuild a catalog from a reviewed local snapshot manifest without network I/O."""
import hashlib
import json
import os
import re
import tempfile
from pathlib import Path

from .catalog import Catalog
from .inventory import COUNT_TABLES, catalog_counts
from .pipeline import SOURCE_NAMES, import_source
from .review_queue import gate_inputs, gate_projections


def file_sha256(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def local_path(root, name):
    if not isinstance(name, str) or not name or Path(name).is_absolute():
        raise ValueError('Snapshot path must be relative: ' + str(name))
    path = (root / name).resolve()
    if root not in path.parents:
        raise ValueError('Snapshot path escapes manifest directory: ' + name)
    return path


def read_manifest(path):
    path = Path(path).resolve()
    data = json.loads(path.read_text())
    if (not isinstance(data, dict) or data.get('schema_version') != 1
            or not isinstance(data.get('imports'), list) or not data['imports']
            or not isinstance(data.get('files'), dict) or not data['files']):
        raise ValueError('Rebuild manifest requires schema_version 1, imports and files')
    root = path.parent
    for name, sha in data['files'].items():
        if not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{64}', sha):
            raise ValueError('Invalid snapshot hash: ' + name)
        if file_sha256(local_path(root, name)) != sha:
            raise ValueError('Snapshot checksum mismatch: ' + name)
    seen = set()
    for job in data['imports']:
        if not isinstance(job, dict) or not isinstance(job.get('source'), str) or not isinstance(job.get('path'), str):
            raise ValueError('Import jobs require source and path strings')
        if job['source'] not in SOURCE_NAMES or job['path'] not in data['files']:
            raise ValueError('Unknown importer or unhashed input: ' + str(job))
        key = (job['source'], job['path'])
        if key in seen:
            raise ValueError('Duplicate import: ' + str(key))
        seen.add(key)
    if 'campaign_gate' in data:
        # Reviewed campaign units: inputs must equal the frozen release before any import.
        gate_inputs(root, data)
    expected = data.get('expected')
    if not isinstance(expected, dict) or not isinstance(expected.get('sources'), dict):
        raise ValueError('Manifest requires expected source counts')
    version = data.get('catalog_schema_version', 29)
    if type(version) is not int or version not in (29, 30):
        raise ValueError('Unsupported catalog schema version')
    for key in COUNT_TABLES:
        if key not in ('devices', 'records'):
            expected.setdefault(key, 0)
    if version == 30:
        expected.setdefault('record_displays', expected.get('records'))
    for count in [expected.get('devices'), expected.get('records'),
                  *[v for k, v in expected.items() if k != 'sources'], *expected['sources'].values()]:
        if type(count) is not int or count < 0:
            raise ValueError('Invalid expected count')
    return root, data


def rebuild(manifest, destination, progress=None, *, schema_version=None):
    destination = Path(destination).resolve()
    if destination.exists():
        raise ValueError('Rebuild destination already exists; choose a new database path')
    root, data = read_manifest(manifest)
    selected_version = data.get('catalog_schema_version', 29) if schema_version is None else schema_version
    if selected_version not in (29, 30):
        raise ValueError('Unsupported catalog schema version')
    expected = dict(data['expected'])
    if selected_version == 30:
        expected['record_displays'] = expected['records']
    elif 'record_displays' in expected:
        raise ValueError('Schema 30 manifests cannot rebuild as schema 29')
    release = gate_inputs(root, data) if 'campaign_gate' in data else None
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Imports commit individually, so build in a disposable staging directory.
    # Publication is exclusive: another writer's destination is never replaced.
    with tempfile.TemporaryDirectory(prefix='.devicehunt-build-', dir=destination.parent) as work:
        staging = Path(work) / 'catalog.sqlite'
        c = Catalog(staging, schema_version=selected_version)
        try:
            for job in data['imports']:
                result = import_source(c, job['source'], local_path(root, job['path']))
                if progress:
                    progress({'source': job['source'], 'result': result})
            if release is not None:
                gate_projections(c.db, release)
            actual = catalog_counts(c.db)
            if actual != expected:
                raise ValueError('Rebuilt counts differ from manifest: ' + json.dumps(actual))
            if [r[0] for r in c.db.execute('PRAGMA integrity_check')] != ['ok']:
                raise ValueError('Rebuilt database failed integrity check')
            if c.db.execute('PRAGMA foreign_key_check').fetchall():
                raise ValueError('Rebuilt database has invalid record references')
            # Check files again so concurrent edits cannot silently mix snapshots.
            _, rechecked = read_manifest(manifest)
            if rechecked != data:
                raise ValueError('Rebuild manifest changed during import')
        finally:
            c.db.close()
        os.link(staging, destination)
    return {'database': str(destination), 'catalog_schema_version': selected_version,
            **{key: value for key, value in actual.items() if key != 'sources'},
            'sources': len(actual['sources']), 'verified_files': len(data['files'])}
