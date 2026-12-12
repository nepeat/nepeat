"""Finite capture staging through existing archive and collector authority.

No catalog opens and no importer executes. Every run needs a new version
folder. Existing source collectors may assemble bundles using saved bytes only.
"""
from contextlib import closing
from dataclasses import replace
from pathlib import Path
import json
import re
from urllib.parse import quote, urlparse

from .acceptance import require
from .artifacts import Archive, _safe, _publish, canonical, digest
from .campaign_state import CampaignState, host_for_url
from .capture import Collector, Policy
from .pipeline import SOURCE_NAMES
from . import importers, onie, edgecore, grantees, bahrain, anatel, ieee

BUILDERS = {
    'onie': (onie.collect, 'onie-platforms.json'),
    'edgecore': (edgecore.collect, 'edgecore/products.json'),
    'edgecore-notices': (edgecore.collect_notices, 'edgecore/notices.json'),
    'fcc-grantees': (grantees.collect, 'fcc-grantees-bundle.json'),
    'bahrain': (bahrain.collect, 'bahrain-bundle.json'),
    'anatel': (anatel.collect, 'anatel-bundle.json'),
    'ieee': (ieee.collect, 'ieee/bundle.json'),
}


def relative_name(name):
    require(isinstance(name, str) and name and not Path(name).is_absolute()
            and all(p not in ('', '.', '..') for p in name.split('/')) and '\\' not in name
            and name != 'sync-candidate.json', 'Capture path must be a safe relative filename')
    return name


def prepare_plan(path):
    data = path if isinstance(path, dict) else json.loads(Path(path).read_bytes())
    require(isinstance(data, dict) and data.get('schema_version') == 1, 'Sync plan requires schema_version 1')
    captures = data.get('captures')
    require(isinstance(captures, list) and captures, 'Sync needs a nonempty finite capture list')
    require(type(data.get('max_bytes')) is int and data['max_bytes'] > 0,
            'Sync plan requires a positive max_bytes bound')
    paths = set()
    for row in captures:
        require(isinstance(row, dict) and set(row) == {'url', 'path'}, 'Capture needs only url and path')
        require(isinstance(row['url'], str), 'Capture URL must be a string')
        host_for_url(row['url'])
        name = relative_name(row['path'])
        require(name not in paths, 'Duplicate sync filename')
        paths.add(name)
    builders = data.get('builders', [])
    require(isinstance(builders, list) and all(isinstance(b, str) and b in BUILDERS for b in builders)
            and len(builders) == len(set(builders)), 'Unknown or duplicate offline bundle builder')
    bundle_paths = {BUILDERS[b][1] for b in builders}
    require(not paths & bundle_paths, 'Captured path collides with a generated source bundle')
    jobs = data.get('imports', [])
    require(isinstance(jobs, list), 'Sync imports must be an array of proposed offline jobs')
    for job in jobs:
        require(isinstance(job, dict) and set(job) == {'source', 'path'}
                and job['source'] in SOURCE_NAMES and job['path'] in paths | bundle_paths,
                'Proposed sync import must name a captured/generated path and known importer')
    failures = data.get('prior_failures', [])
    require(isinstance(failures, list) and all(isinstance(row, dict) and isinstance(row.get('url'), str)
            for row in failures), 'Prior failures must be saved source outcome objects with URLs')
    return data, 'sync-plan-' + digest(canonical(data))


def preset_plan(raw, **selectors):
    """Retain legacy source selectors, freezing dynamic URLs from saved indexes.

    A refreshed index that expands scope fails offline assembly. Review that
    index and prepare a new finite plan before requesting its new links.
    """
    raw = Path(raw)
    jobs = [('sonic', importers.SONIC_URL, 'sonic.html'), ('onl', importers.ONL_URL, 'onl.md')]
    jobs += [(key, url, key + '.html') for key, url in importers.ORACLE_URLS.items()]
    jobs += [(key, url, key + '.html') for key, url in importers.HARDWARE_INDEXES.items()]
    captures = [dict(url=url, path=name) for _, url, name in jobs]
    imports = [dict(source=key, path=name) for key, _, name in jobs]
    builders = []
    def add(url, name):
        captures.append(dict(url=url, path=name))
    if selectors.get('devicecode'):
        name = 'devicecode-' + importers.DEVICECODE_REV[:8] + '.tar.gz'
        add('https://codeload.github.com/armijnhemel/devicecode-data/tar.gz/' + importers.DEVICECODE_REV, name)
        imports.append(dict(source='devicecode', path=name))
    if selectors.get('onie'):
        tree = json.loads((raw / 'onie-machine-tree.json').read_bytes())
        require(tree.get('sha') == onie.MACHINE_TREE, 'Saved ONIE index differs from pinned tree')
        add('https://api.github.com/repos/opencomputeproject/onie/git/trees/' + onie.MACHINE_TREE + '?recursive=1',
            'onie-machine-tree.json')
        for name in sorted(onie.target_files(tree)):
            add('https://raw.githubusercontent.com/opencomputeproject/onie/' + onie.REVISION + '/machine/' + name,
                'onie/' + onie.REVISION + '/' + name)
        builders.append('onie')
    if selectors.get('edgecore'):
        index = (raw / 'edgecore/sitemap-index.xml').read_text()
        maps = sorted({u for u in edgecore.sitemap_urls(index)
                       if re.fullmatch(r'https://www\.edge-core\.com/product-sitemap\d*\.xml', u)})
        require(maps, 'Saved Edge-Core index has no product sitemaps')
        add(edgecore.INDEX_URL, 'edgecore/sitemap-index.xml')
        urls = set()
        for url in maps:
            name = 'edgecore/' + urlparse(url).path.rsplit('/', 1)[1]
            urls.update(edgecore.product_urls((raw / name).read_text()))
            add(url, name)
        for url in sorted(urls):
            add(url, 'edgecore/product-' + url.rstrip('/').rsplit('/', 1)[1] + '.html')
        builders.append('edgecore')
    if selectors.get('edgecore_eol'):
        urls = edgecore.notice_urls((raw / 'edgecore/notices-index.html').read_text())
        add(edgecore.NOTICE_INDEX_URL, 'edgecore/notices-index.html')
        for url in urls:
            add(url, 'edgecore/' + url.rstrip('/').rsplit('/', 1)[1])
        builders.append('edgecore-notices')
    if selectors.get('fcc_grantees'):
        for url, name in [(grantees.METADATA_URL, 'fcc-grantees-metadata.json'),
                          (grantees.COUNT_URL, 'fcc-grantees-count-before.json'),
                          (grantees.CSV_URL, 'fcc-grantees.csv'),
                          (grantees.COUNT_URL, 'fcc-grantees-count.json'),
                          (grantees.METADATA_URL, 'fcc-grantees-metadata-after.json')]:
            add(url, name)
        builders.append('fcc-grantees')
    if selectors.get('bahrain'):
        add(bahrain.API_URL, 'bahrain-equipment.json')
        for query in bahrain.QUERIES:
            add(bahrain.API_URL + '?search=' + quote(query), 'bahrain-check-' + query.replace(' ', '-') + '.json')
        add(bahrain.API_URL, 'bahrain-equipment-after.json')
        builders.append('bahrain')
    if selectors.get('anatel'):
        add(anatel.URL, 'anatel-products.zip'); add(anatel.PAGE, 'anatel-products-index.html')
        add(anatel.URL, 'anatel-products-after.zip'); builders.append('anatel')
    if selectors.get('ieee'):
        add(ieee.URL, 'ieee/index.html')
        for registry, (_, url) in ieee.REGISTRIES.items():
            add(url, 'ieee/' + registry + '.csv')
        for registry, (_, url) in ieee.REGISTRIES.items():
            add(url, 'ieee/' + registry + '-check.csv')
        builders.append('ieee')
    imports.extend(dict(source=b, path=BUILDERS[b][1]) for b in builders)
    data = dict(schema_version=1, max_bytes=350_000_000, captures=captures, builders=builders, imports=imports)
    prepare_plan(data)
    return data


def stage(plan, destination, archive, *, budget=0, account_id=None, refresh=False,
          prepare_account=False, collector_factory=Collector):
    data, policy_hash = prepare_plan(plan)
    destination = _safe(archive.workspace, destination)
    require(not destination.exists(), 'Sync needs a NEW version directory; existing captures are immutable')
    require('sources' not in destination.relative_to(archive.workspace).parts
            and not destination.is_relative_to(archive.root), 'Sync output must be outside sources and archive authority')
    require(type(budget) is int and budget >= 0, 'Sync budget must be nonnegative')
    require(not prepare_account or (budget and account_id), '--prepare-account needs a live budget and account ID')
    policy = Policy(frozenset(row['url'] for row in data['captures']), budget=budget,
                    max_bytes=data['max_bytes'], policy_hash=policy_hash, source='sync',
                    prior_failures=tuple(data.get('prior_failures', [])))
    state = CampaignState(archive.root) if budget else None
    if budget:
        require(account_id is not None, 'Live sync needs an account ID; --prepare-account creates matching finite authority')
        if prepare_account:
            # Saved denials become indexed safety references before synchronization
            # and activation. This constructor is offline and cannot dispatch.
            collector_factory(archive, replace(policy, budget=0), state=state, account_id=account_id)
            state.allocate_account(account_id, definition_hash=digest(canonical(data)), policy_hash=policy_hash,
                                   request_limit=budget, byte_limit=budget * (data['max_bytes'] + 1))
            decision = 'Explicit sync CLI plan ' + digest(canonical(data))
            state.synchronize_archive(archive, decision=decision, policy_hash=policy_hash)
            state.activate(archive, account_id, policy_hash=policy_hash, decision=decision)
        account = state.account(account_id)
        require(account['definition_hash'] == digest(canonical(data)), 'Account must bind this exact sync plan')
    initial_spent = state.account(account_id)['spent_requests'] if state is not None else 0
    destination.mkdir(parents=True, exist_ok=False)
    results, generated = [], []
    assembly_complete = not data.get('builders')
    try:
        for row in data['captures']:
            # Before/after observations of one URL must not reuse one another.
            # An older account can have a larger allowance. Keep this invocation's
            # explicit request cap as well; after it is spent, only replay saved bytes.
            spent = state.account(account_id)['spent_requests'] - initial_spent if state is not None else 0
            remaining = max(0, budget - spent)
            collector = collector_factory(archive, replace(policy, budget=remaining, observation_scope=row['path']),
                                          state=state, account_id=account_id)
            captured = collector.capture(row['url'], refresh=refresh)
            entry = {**row, 'capture': captured}
            if captured.get('outcome') in ('success', 'reused', 'not_modified') and captured.get('artifact_sha256'):
                body = archive.resolve(captured['artifact_sha256']).read_bytes()
                require(digest(body) == captured['artifact_sha256'], 'Archive capture changed')
                _publish(_safe(destination, row['path']), body)
                entry['sha256'] = digest(body)
            results.append(entry)
            if captured.get('outcome') == 'throttled':
                break
        if len(results) == len(data['captures']) and all('sha256' in row for row in results):
            by_path = {row['path']: row for row in results}
            def saved_fetch(url, path, refresh=False, max_bytes=None):
                path = _safe(destination, path)
                name = path.relative_to(destination).as_posix()
                row = by_path.get(name)
                require(row and row['url'] == url, 'Source index expands frozen sync plan: ' + url)
                body = path.read_bytes()
                require(digest(body) == row['sha256'], 'Staged source bytes changed')
                require(max_bytes is None or len(body) <= max_bytes, 'Staged capture exceeds source size bound')
                return path
            for builder in data.get('builders', []):
                result = BUILDERS[builder][0](destination, saved_fetch)
                generated.append(dict(path=result.relative_to(destination).as_posix(), sha256=digest(result.read_bytes())))
            assembly_complete = True
    finally:
        ready = assembly_complete and len(results) == len(data['captures']) and all('sha256' in row for row in results)
        report = {'schema_version': 1, 'accepted': False, 'ready_for_review': ready,
                  'policy_hash': policy_hash, 'plan_sha256': digest(canonical(data)),
                  'captures': results, 'generated_bundles': generated,
                  'proposed_imports': data.get('imports', []) if ready else [],
                  'scope': 'Capture candidates only. Validate complete source bundles, independently review, '
                           'then stage/rebuild/compare through docs/agent-workflow.md. No catalog was opened.'}
        _publish(destination / 'sync-candidate.json', canonical(report) + b'\n')
    return report


def run(plan, destination, archive_path, workspace, **kwargs):
    with closing(Archive(archive_path, workspace=workspace)) as archive:
        return stage(plan, destination, archive, **kwargs)
