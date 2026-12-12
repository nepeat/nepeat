import ast
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from devicehunt.acceptance import compare
from devicehunt.catalog import Catalog
from devicehunt.inventory import catalog_counts, comparison_tables

ROOT = Path(__file__).resolve().parents[1]


class AcceptanceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.paths = [self.root / name for name in ('a.sqlite', 'b.sqlite')]
        for p in self.paths:
            c = Catalog(p)
            c.source('fixture', 'https://example.test', 'vendor', 'test', 'test')
            c.add('fixture', 'key', 'https://example.test', 'Oracle', 'M1', 'M1', 'server', {})
            c.finish('fixture', 1); c.db.close()

    def test_inventory_rejects_unregistered_tables_and_missing_display_metadata(self):
        with sqlite3.connect(self.paths[0]) as db:
            self.assertEqual(catalog_counts(db)['record_displays'], 1)
            db.execute('CREATE TABLE search_index_accidentally_omitted(value TEXT)')
            with self.assertRaisesRegex(ValueError, 'unregistered'):
                comparison_tables(db)
        with self.assertRaisesRegex(ValueError, 'unregistered'):
            compare(*self.paths)

    def test_compare_rejects_missing_source_displays_even_if_both_catalogs_agree(self):
        for p in self.paths:
            with sqlite3.connect(p) as db:
                db.execute('DELETE FROM record_displays')
        with self.assertRaisesRegex(ValueError, 'Source display metadata is missing'):
            compare(*self.paths)

    def test_compare_detects_changed_rows_under_optimization_without_success_artifacts(self):
        with sqlite3.connect(self.paths[1]) as db:
            db.execute("UPDATE devices SET title='changed'")
        before = [p.read_bytes() for p in self.paths]
        for optimize in ([], ['-O']):
            command = [sys.executable, *optimize, '-c',
                       'import sys; from devicehunt.acceptance import compare; compare(*sys.argv[1:])',
                       *map(str, self.paths)]
            result = subprocess.run(command, cwd=ROOT, env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'},
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Catalog rows differ: devices', result.stderr)
        exports = self.root / 'data/exports'
        exports.mkdir(parents=True)
        for optimize in ([], ['-O']):
            result = subprocess.run([sys.executable, *optimize, str(ROOT/'scripts/compare_rebuild.py'),
                str(self.paths[1]), '--database', str(self.paths[0])], cwd=self.root, capture_output=True,
                text=True, env={**os.environ, 'PYTHONPATH': str(ROOT), 'PYTHONDONTWRITEBYTECODE': '1'})
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Catalog rows differ: devices', result.stderr)
            self.assertEqual(list(exports.iterdir()), [])
        self.assertEqual([p.read_bytes() for p in self.paths], before)

    def test_pending_helpers_reject_false_acceptance_with_optimization(self):
        helper = ROOT / 'research/batches/discovery-2026-10-14/integration-breadth/promote.py'
        (self.root / 'promotion-acceptance.json').write_text(json.dumps({'accepted': False}))
        probe = '''import importlib.util, sys, types
from pathlib import Path
stage=types.ModuleType('stage')
for name in ('ROOT','OUT','DATA','CAND_DB','CAND_MANIFEST'): setattr(stage,name,Path(sys.argv[2]))
for name in ('sha','save','clone','rebuild'): setattr(stage,name,lambda *a: (_ for _ in ()).throw(RuntimeError('must not reach mutation')))
sys.modules['stage']=stage
spec=importlib.util.spec_from_file_location('pending_promote',sys.argv[1])
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);module.main()
'''
        for optimize in ([], ['-O']):
            result = subprocess.run([sys.executable, *optimize, '-c', probe, str(helper), str(self.root)],
                cwd=ROOT, capture_output=True, text=True,
                env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'})
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('ValueError', result.stderr)
            self.assertNotIn('must not reach mutation', result.stderr)
        for name in ('stage.py', 'promote.py', 'refresh_exports.py', 'check_queries.py'):
            self.assertFalse(any(isinstance(n, ast.Assert) for n in ast.walk(ast.parse((helper.parent/name).read_text()))))
        self.assertEqual(sorted(p.name for p in self.root.iterdir()),
                         ['a.sqlite', 'b.sqlite', 'promotion-acceptance.json'])
