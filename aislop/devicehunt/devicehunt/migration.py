"""Explicit schema-29 → 30 migration by replay into entirely new files."""
from contextlib import closing
import json
import os
import shutil
from pathlib import Path
import sqlite3
import tempfile

from .acceptance import compare, require
from .rebuild import rebuild, read_manifest, file_sha256


def migrate_display(database, manifest, destination, output_manifest, audit, *, inventory=None):
    database, manifest, destination, output_manifest, audit = [Path(p).resolve() for p in
        (database, manifest, destination, output_manifest, audit)]
    paths = (destination, output_manifest, audit)
    require(len(set(paths)) == 3 and not set(paths) & {database, manifest}, 'Migration paths must be distinct')
    require(output_manifest.parent == manifest.parent,
            'Migrated manifest must remain beside the original manifest and its relative inputs')
    require(all(not p.exists() for p in paths), 'Migration outputs must use new paths')
    require(all(p.parent.is_dir() for p in paths), 'Migration output directories must already exist')
    for suffix in ('-wal', '-shm', '-journal'):
        require(not Path(str(database) + suffix).exists(), 'Quiesce legacy catalog before migration')
    before = {str(p): file_sha256(p) for p in (database, manifest)}
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as old:
        require(old.execute('PRAGMA user_version').fetchone()[0] == 29, 'Only schema 29 can migrate displays')
    _, data = read_manifest(manifest)
    require(data.get('catalog_schema_version', 29) == 29, 'Migration input manifest must replay schema 29')
    with tempfile.TemporaryDirectory(prefix='.display-migration-', dir=destination.parent) as work:
        staged = Path(work) / 'catalog.sqlite'
        rebuilt = rebuild(manifest, staged, schema_version=30)
        rebuilt['database'] = str(destination)
        comparison, baseline = compare(database, staged, inventory=inventory, display_migration=True)
        rebuilt['database'] = str(destination)
        data['catalog_schema_version'] = 30
        data['expected']['record_displays'] = data['expected']['records']
        data['display_policy'] = 'source-v1: binary source_id, source_key, record_id; current literal record'
        for suffix in ('-wal', '-shm', '-journal'):
            require(not Path(str(database) + suffix).exists(), 'Legacy catalog changed during migration')
        require(before == {str(p): file_sha256(p) for p in (database, manifest)}, 'Migration inputs changed')
        for suffix in ('-wal', '-shm', '-journal'):
            require(not Path(str(database) + suffix).exists(), 'Legacy catalog became active during migration')
        report = {'schema_from': 29, 'schema_to': 30, 'promoted': False,
                  'database': str(destination), 'manifest': str(output_manifest),
                  'input_sha256': before, 'database_sha256': file_sha256(staged),
                  'comparison': comparison, 'baseline': baseline['summary'] if baseline else None,
                  'display_policy': data['display_policy'], 'counts': rebuilt}
        manifest_bytes = (json.dumps(data, indent=2, ensure_ascii=False) + '\n').encode()
        manifest_staging = Path(work) / 'manifest.json'
        manifest_staging.write_bytes(manifest_bytes)
        audit_staging = Path(work) / 'audit.json'
        audit_staging.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n')
        published, pending = [], []
        try:
            for src, dst in ((staged, destination), (manifest_staging, output_manifest), (audit_staging, audit)):
                # Each publication is staged beside its target, including when
                # database, manifest and audit are on different filesystems.
                fd, name = tempfile.mkstemp(prefix='.display-publish-', dir=dst.parent)
                local = Path(name)
                pending.append(local)
                with os.fdopen(fd, 'wb') as stream, src.open('rb') as source:
                    shutil.copyfileobj(source, stream)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.link(local, dst)
                published.append((local, dst))
                fd = os.open(dst.parent, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
        except BaseException:
            for src, dst in reversed(published):
                if dst.exists() and os.path.samestat(src.stat(), dst.stat()):
                    dst.unlink()
            raise
        finally:
            for local in pending:
                local.unlink(missing_ok=True)
    return report
