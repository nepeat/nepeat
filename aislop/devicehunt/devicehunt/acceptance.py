"""Read-only catalog comparison with explicit, optimization-safe rejection."""
from contextlib import closing
from pathlib import Path
import sqlite3

from . import validation
from .inventory import FTS_TABLES, comparison_tables


def require(condition, message='Acceptance check failed'):
    if not condition:
        raise ValueError(str(message))


def compare(reference, rebuilt, *, inventory=None, display_migration=False):
    """Compare every registered logical table, including duplicate multiplicity.

    Migration alone permits the new display table and changed device display
    fields/derived FTS; all source records and evidence must remain equal.
    """
    with closing(sqlite3.connect(Path(reference).resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('ATTACH DATABASE ? AS rebuilt',
                   (Path(rebuilt).resolve().as_uri() + '?mode=ro',))
        db.execute('BEGIN')
        left_tables = comparison_tables(db)
        right_tables = comparison_tables(db, 'rebuilt')
        left_version = db.execute('PRAGMA main.user_version').fetchone()[0]
        right_version = db.execute('PRAGMA rebuilt.user_version').fetchone()[0]
        if display_migration:
            require(left_version == 29 and right_version == 30, 'Display migration requires schema 29 → 30')
            require(set(right_tables) == set(left_tables) | {'record_displays'}, 'Migration table inventory differs')
        else:
            require(left_version == right_version and left_tables == right_tables, 'Catalog schemas differ')
        for schema, version in (('main', left_version), ('rebuilt', right_version)):
            if version >= 30:
                missing = db.execute(f'SELECT count(*) FROM {schema}.records r '
                    f'LEFT JOIN {schema}.record_displays x ON x.record_id=r.id WHERE x.record_id IS NULL').fetchone()[0]
                require(missing == 0, 'Source display metadata is missing: ' + schema)
        result = {}
        for table in left_tables:
            excluded = {'observed_at', 'fetched_at', 'cache_path'}
            if display_migration and table == 'devices':
                excluded |= {'brand', 'model', 'revision', 'title', 'kind'}
            columns = [r['name'] for r in db.execute('PRAGMA main.table_info("' + table + '")')]
            other_columns = [r['name'] for r in db.execute('PRAGMA rebuilt.table_info("' + table + '")')]
            require(columns == other_columns, 'Column inventory differs: ' + table)
            cols = [name for name in columns if name not in excluded]
            if table in FTS_TABLES:
                cols.insert(0, 'rowid')
            fields = ','.join('"' + name + '"' for name in cols)
            left = f'SELECT {fields},count(*) AS multiplicity FROM main."{table}" GROUP BY {fields}'
            right = f'SELECT {fields},count(*) AS multiplicity FROM rebuilt."{table}" GROUP BY {fields}'
            info = {'original': db.execute(f'SELECT count(*) FROM main."{table}"').fetchone()[0],
                    'rebuilt': db.execute(f'SELECT count(*) FROM rebuilt."{table}"').fetchone()[0],
                    'only_original': db.execute('SELECT count(*) FROM (' + left + ' EXCEPT ' + right + ')').fetchone()[0],
                    'only_rebuilt': db.execute('SELECT count(*) FROM (' + right + ' EXCEPT ' + left + ')').fetchone()[0]}
            if display_migration and table == 'search_index':
                require(info['original'] == info['rebuilt'], 'Migration changed search identity count')
                info['display_changes_expected'] = True
            else:
                require(info['original'] == info['rebuilt'] and info['only_original'] == info['only_rebuilt'] == 0,
                        'Catalog rows differ: ' + table + ' ' + repr(info))
            result[table] = info
        if display_migration:
            counts = db.execute('SELECT (SELECT count(*) FROM rebuilt.records),'
                                '(SELECT count(*) FROM rebuilt.record_displays)').fetchone()
            require(counts[0] == counts[1], 'Every migrated record requires source-backed display metadata')
        for schema in ('main', 'rebuilt'):
            require([r[0] for r in db.execute(f'PRAGMA {schema}.integrity_check')] == ['ok'],
                    'Catalog integrity check failed: ' + schema)
            require(not db.execute(f'PRAGMA {schema}.foreign_key_check').fetchall(),
                    'Catalog foreign keys failed: ' + schema)
        baseline = None
        if inventory is not None:
            baseline = validation.run(db, Path(inventory))
            with closing(sqlite3.connect(Path(rebuilt).resolve().as_uri() + '?mode=ro', uri=True)) as other:
                other.row_factory = sqlite3.Row
                candidate = validation.run(other, Path(inventory))
            keys = ('summary',) if display_migration else ('summary', 'results', 'search_summary')
            for key in keys:
                require(baseline[key] == candidate[key], 'Baseline differs: ' + key)
        return result, baseline
