import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from devicehunt.catalog import Catalog
from devicehunt.importers import curated
from devicehunt.migration import migrate_display
from devicehunt.rebuild import file_sha256, rebuild
from devicehunt.acceptance import compare


class DisplayMigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def put(self, c, source, title, *, model='MODEL', kind='switch'):
        c.source(source, 'https://example.test', 'vendor', 'fixture', 'fixture')
        c.add(source, 'key', 'https://example.test', 'Oracle', model, title, kind, {})
        c.finish(source, 1)

    def test_refresh_and_source_order_have_same_literal_display(self):
        first = Catalog(self.root / 'one.sqlite')
        second = Catalog(self.root / 'two.sqlite')
        self.addCleanup(first.db.close); self.addCleanup(second.db.close)
        self.put(first, 'z-source', 'old title')
        self.put(first, 'a-source', 'chosen title', model='model', kind='server')
        self.put(second, 'a-source', 'chosen title', model='model', kind='server')
        self.put(second, 'z-source', 'old title')
        for c in (first, second):
            self.assertEqual(tuple(c.db.execute('SELECT model,title,kind FROM devices').fetchone()),
                             ('model', 'chosen title', 'server'))
            self.assertEqual(c.db.execute('SELECT count(*) FROM record_displays').fetchone()[0], 2)
            detail = c.detail(c.search()[0]['id'])
            self.assertEqual(detail['display_source']['source_id'], 'a-source')
            self.assertEqual([row['title'] for row in detail['source_displays']], ['chosen title', 'old title'])
        self.put(first, 'a-source', 'fresh title', model='model', kind='storage')
        self.assertEqual(len(first.search('fresh')), 1)
        self.assertEqual(len(first.search('chosen')), 0)
        first.source('a-source', 'https://example.test', 'vendor', 'fixture', 'fixture')
        first.finish('a-source', 0)
        self.assertEqual(first.db.execute('SELECT title FROM devices').fetchone()[0], 'old title')
        self.assertEqual(first.db.execute('SELECT count(*) FROM record_displays').fetchone()[0], 1)

    def test_batch_display_refresh_updates_only_changed_rows_and_keeps_caller_transaction(self):
        c = Catalog(self.root/'batch.sqlite'); self.addCleanup(c.db.close)
        self.put(c, 'one', 'old title')
        self.put(c, 'other', 'unrelated', model='OTHER')
        c.db.executescript('CREATE TEMP TABLE display_updates(id TEXT); '
            'CREATE TEMP TRIGGER display_updated AFTER UPDATE ON main.devices '
            'BEGIN INSERT INTO display_updates VALUES (new.id); END;')
        c.source('one', 'https://example.test', 'vendor', 'fixture', 'fixture')
        c.add('one', 'key', 'https://example.test', 'Oracle', 'MODEL', 'fresh title', 'switch', {})
        c.finish('one', 1, reindex=False, commit=False)
        self.assertEqual(c.db.execute("SELECT title FROM devices WHERE model='MODEL'").fetchone()[0], 'old title')
        c.reindex()
        self.assertTrue(c.db.in_transaction)
        self.assertEqual(len(c.search('fresh')), 1)
        self.assertEqual(c.db.execute('SELECT count(*) FROM display_updates').fetchone()[0], 1)
        c.reindex()
        self.assertEqual(c.db.execute('SELECT count(*) FROM display_updates').fetchone()[0], 1)
        c.db.rollback()
        self.assertEqual(len(c.search('fresh')), 0)
        self.assertEqual(len(c.search('old')), 1)

    def fixture(self):
        source = self.root / 'source.json'
        source.write_text(json.dumps({'sources': [dict(id='fixture', url='https://example.test', tier='vendor',
            license='fixture', coverage='fixture')], 'devices': [dict(source='fixture', key='key',
            brand='Oracle', model='MODEL', title='new title', kind='server', affiliations=[['Oracle', 'brand']])]}))
        manifest = self.root / 'manifest.json'
        manifest.write_text(json.dumps(dict(schema_version=1, imports=[dict(source='curated', path=source.name)],
            files={source.name: file_sha256(source)}, expected=dict(devices=1, records=1, sources={'fixture': 1}))))
        return source, manifest

    def test_legacy_manifest_replay_and_explicit_new_path_migration(self):
        _, manifest = self.fixture()
        legacy = self.root / 'legacy.sqlite'
        rebuild(manifest, legacy)
        with sqlite3.connect(legacy) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 29)
            db.execute("UPDATE devices SET title='stale title',kind='stale kind'")
            db.commit()
        before = legacy.read_bytes(), manifest.read_bytes()
        with self.assertRaisesRegex(ValueError, 'explicit offline rebuild'):
            Catalog(legacy)
        self.assertEqual(legacy.read_bytes(), before[0])
        out, new_manifest, audit = [self.root / n for n in ('new.sqlite', 'new-manifest.json', 'audit.json')]
        result = migrate_display(legacy, manifest, out, new_manifest, audit)
        self.assertFalse(result['promoted'])
        self.assertEqual((legacy.read_bytes(), manifest.read_bytes()), before)
        c = Catalog(out, read_only=True); self.addCleanup(c.db.close)
        self.assertEqual(c.db.execute('PRAGMA user_version').fetchone()[0], 30)
        self.assertEqual(c.db.execute('SELECT title FROM devices').fetchone()[0], 'new title')
        replay = self.root / 'replay.sqlite'
        rebuild(new_manifest, replay)
        comparison, _ = compare(out, replay)
        self.assertEqual(len(comparison), 53)
        self.assertIn('record_displays', comparison)
        with self.assertRaisesRegex(ValueError, 'new paths'):
            migrate_display(legacy, manifest, out, new_manifest, audit)

    def test_failed_migration_never_publishes_or_changes_inputs(self):
        _, manifest = self.fixture()
        legacy = self.root / 'legacy.sqlite'; rebuild(manifest, legacy)
        with sqlite3.connect(legacy) as db:
            db.execute("INSERT INTO facts VALUES ((SELECT id FROM records),'extra','must preserve')")
        before = legacy.read_bytes()
        outputs = [self.root / n for n in ('new.sqlite', 'new-manifest.json', 'audit.json')]
        with self.assertRaisesRegex(ValueError, 'Catalog rows differ: facts'):
            migrate_display(legacy, manifest, *outputs)
        self.assertTrue(all(not p.exists() for p in outputs))
        self.assertEqual(legacy.read_bytes(), before)

    def test_curated_failure_rolls_back_display_metadata(self):
        source, _ = self.fixture()
        c = Catalog(self.root / 'new.sqlite'); self.addCleanup(c.db.close)
        curated(c, source)
        before = [tuple(r) for r in c.db.execute('SELECT * FROM record_displays')]
        data = json.loads(source.read_text()); data['devices'][0]['title'] = 'changed'
        source.write_text(json.dumps(data))
        with patch.object(c, 'reindex', side_effect=RuntimeError('fixture failure')):
            with self.assertRaises(RuntimeError): curated(c, source)
        self.assertEqual([tuple(r) for r in c.db.execute('SELECT * FROM record_displays')], before)
        self.assertEqual(c.db.execute('SELECT title FROM devices').fetchone()[0], 'new title')
