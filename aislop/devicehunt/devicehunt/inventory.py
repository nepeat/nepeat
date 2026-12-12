"""Explicit catalog inventory shared by rebuild and acceptance checks."""

# Manifest count keys retain the reviewed schema-29 names.
COUNT_TABLES = {
    'devices': 'devices', 'records': 'records', 'grantees': 'fcc_grantees',
    **{name: name for name in '''equipment_register bahrain_equipment anatel_equipment
    ntra_equipment tec_equipment ieee_assignments pci_entries bsmi_certificates
    bsmi_product_certificates bsmi_voluntary_certificates bsmi_declarations rra_equipment
    energystar_servers energystar_server_archives energystar_datacenter ised_equipment
    nigeria_equipment ghana_equipment public_equipment_rows japan_equipment inspur_support_entries
    ncc_equipment fcc_id_index fcc_company_rows fcc_sitemap_pages fcc_sitemap_urls documents
    document_pages fcc_detail_pages fcc_detail_links fcc_text_excerpts archive_releases
    archive_artifacts archive_release_artifacts archive_receipts archive_release_receipts
    evidence_statements evidence_reviews evidence_links archive_release_statements'''.split()},
}
COMPARISON_TABLES = frozenset(COUNT_TABLES.values()) | frozenset('''sources affiliations identifiers
facts hyperscaler_evidence fcc_applications fcc_exhibits search_index document_search'''.split())
FTS_TABLES = frozenset(('search_index', 'document_search'))


def table_names(db, schema='main'):
    if schema not in ('main', 'rebuilt', 'old'):
        raise ValueError('Unsupported attached schema')
    rows = db.execute(f'PRAGMA {schema}.table_list').fetchall()
    if not rows:
        raise ValueError('Catalog inventory requires SQLite 3.37+ table_list metadata')
    return {r[1] for r in rows if r[0] == schema and r[2] in ('table', 'virtual')
            and not r[1].startswith('sqlite_')}



def comparison_tables(db, schema='main'):
    version = db.execute(f'PRAGMA {schema}.user_version').fetchone()[0]
    expected = set(COMPARISON_TABLES)
    if version >= 30:
        expected.add('record_displays')
    actual = table_names(db, schema)
    if actual != expected:
        raise ValueError('Catalog table inventory differs: missing=' + repr(sorted(expected - actual))
                         + ', unregistered=' + repr(sorted(actual - expected)))
    return sorted(expected)


def catalog_counts(db, *, strict=True):
    available = table_names(db)
    if strict:
        comparison_tables(db)  # New tables cannot disappear from acceptance silently.
    result = {key: (db.execute('SELECT count(*) FROM "' + table + '"').fetchone()[0]
                    if table in available else None) for key, table in COUNT_TABLES.items()}
    result['sources'] = dict(db.execute('SELECT id,records_seen FROM sources'))
    if db.execute('PRAGMA user_version').fetchone()[0] >= 30:
        result['record_displays'] = (db.execute('SELECT count(*) FROM record_displays').fetchone()[0]
                                     if 'record_displays' in available else None)
    return result
