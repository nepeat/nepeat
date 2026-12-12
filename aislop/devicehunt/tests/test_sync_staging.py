from contextlib import closing
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from devicehunt.artifacts import Archive
from devicehunt.campaign_state import CampaignState
from devicehunt.capture import Collector, Response
from devicehunt import sync
from devicehunt.__main__ import main


class SyncStagingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.archive = Archive(self.root / 'archive', workspace=self.root, create=True)
        self.addCleanup(self.archive.close)
        self.state = CampaignState.initialize(self.archive.root)
        self.url = 'https://example.test/source'
        self.plan = dict(schema_version=1, max_bytes=1024,
                         captures=[dict(url=self.url, path='source.html')],
                         imports=[dict(source='sonic', path='source.html')])
        self.calls = []

    def factory(self, archive, policy, **kwargs):
        def mocked(method, url, body, headers, timeout, max_bytes, *, observe_response):
            self.calls.append(url)
            response = Response(200, url, {}, b'capture-' + str(len(self.calls)).encode())
            observe_response(response.status, response.final_url, response.headers)
            return response
        return Collector(archive, policy, mocked, mock_transport=True, **kwargs)

    def test_live_stages_versioned_inputs_with_matching_account_without_catalog_access(self):
        authority = dict(budget=1, account_id='first', prepare_account=True, collector_factory=self.factory)
        before = self.root / 'source.html'; before.write_bytes(b'immutable historical capture')
        live = self.root / 'devices.sqlite'; live.write_bytes(b'not opened by sync')
        with patch('devicehunt.pipeline.import_source', side_effect=AssertionError('must not import')):
            first = sync.stage(self.plan, self.root/'v1', self.archive, **authority)
        self.assertTrue(first['ready_for_review']); self.assertFalse(first['accepted'])
        self.assertEqual((self.root/'v1/source.html').read_bytes(), b'capture-1')
        self.assertEqual(before.read_bytes(), b'immutable historical capture')
        self.assertEqual(live.read_bytes(), b'not opened by sync')
        with self.assertRaisesRegex(ValueError, 'NEW version'):
            sync.stage(self.plan, self.root/'v1', self.archive, **authority)
        second = sync.stage(self.plan, self.root/'v2', self.archive, budget=1, account_id='second',
            prepare_account=True, refresh=True, collector_factory=self.factory)
        self.assertTrue(second['ready_for_review'])
        self.assertEqual((self.root/'v2/source.html').read_bytes(), b'capture-2')
        self.assertEqual((self.root/'v1/source.html').read_bytes(), b'capture-1')

    def test_denial_and_missing_offline_capture_are_review_gaps_not_empty_source(self):
        self.plan['prior_failures'] = [dict(url=self.url, status=403)]
        result = sync.stage(self.plan, self.root/'blocked', self.archive, budget=1, account_id='denied',
            prepare_account=True, collector_factory=self.factory)
        self.assertFalse(result['ready_for_review']); self.assertEqual(result['proposed_imports'], [])
        self.assertEqual(result['captures'][0]['capture']['outcome'], 'blocked')
        self.assertEqual(self.calls, [])
        self.assertFalse((self.root/'blocked/source.html').exists())
        self.plan['captures'][0]['url'] += '/other'; self.plan.pop('prior_failures')
        result = sync.stage(self.plan, self.root/'offline', self.archive)
        self.assertEqual(result['captures'][0]['capture']['outcome'], 'offline_unavailable')
        self.assertFalse(result['ready_for_review'])

    def test_cli_live_route_allocates_matching_authority_and_only_stages(self):
        plan = self.root/'plan.json'; plan.write_text(json.dumps(self.plan))
        original_run = sync.run
        def mocked_run(*args, **kwargs):
            return original_run(*args, collector_factory=self.factory, **kwargs)
        with patch('devicehunt.__main__.ROOT', self.root), patch('devicehunt.sync.run', side_effect=mocked_run):
            with patch('sys.stdout', new=io.StringIO()):
                code = main(['--db',str(self.root/'missing.sqlite'),'sync','--plan',str(plan),
                    '--archive',str(self.archive.root),'--output',str(self.root/'cli'),
                    '--budget','1','--account-id','cli','--prepare-account'])
        self.assertEqual(code, 0)
        self.assertTrue((self.root/'cli/source.html').exists())
        self.assertFalse((self.root/'missing.sqlite').exists())
        self.assertEqual(self.state.account('cli')['spent_requests'], 1)

    def test_production_collector_sees_saved_denial_before_activation_without_http(self):
        self.plan['prior_failures'] = [dict(url=self.url,status=403)]
        with patch('urllib.request.OpenerDirector.open',side_effect=AssertionError('Network forbidden')):
            report=sync.stage(self.plan,self.root/'production-denied',self.archive,budget=1,
                              account_id='production-denied',prepare_account=True)
        self.assertFalse(report['ready_for_review'])
        self.assertEqual(report['captures'][0]['capture']['outcome'],'blocked')
        self.assertEqual(self.state.account('production-denied')['spent_requests'],0)

    def test_invocation_budget_caps_an_existing_larger_account(self):
        from devicehunt.artifacts import canonical,digest
        self.plan['captures'].append(dict(url=self.url+'/second',path='second.html'))
        data,policy_hash=sync.prepare_plan(self.plan)
        self.state.allocate_account('larger',definition_hash=digest(canonical(data)),policy_hash=policy_hash,
                                    request_limit=10,byte_limit=10*(data['max_bytes']+1))
        self.state.synchronize_archive(self.archive,decision='test larger finite account',policy_hash=policy_hash)
        self.state.activate(self.archive,'larger',decision='test activation',policy_hash=policy_hash)
        report=sync.stage(self.plan,self.root/'capped',self.archive,budget=1,account_id='larger',
                          collector_factory=self.factory)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.state.account('larger')['spent_requests'],1)
        self.assertFalse(report['ready_for_review'])
        self.assertEqual(report['captures'][1]['capture']['outcome'],'offline_unavailable')
        self.assertFalse((self.root/'capped/second.html').exists())

    def test_bundle_assembly_cannot_expand_the_frozen_capture_plan(self):
        self.plan['builders'] = ['onie']
        self.plan['imports'] = [dict(source='onie',path='onie-platforms.json')]
        def expanded(raw, fetch):
            return fetch(self.url+'/new',raw/'unplanned.html')
        with patch.dict(sync.BUILDERS, {'onie': (expanded,'onie-platforms.json')}):
            with self.assertRaisesRegex(ValueError,'expands frozen sync plan'):
                sync.stage(self.plan,self.root/'expanded',self.archive,budget=1,account_id='expanded',
                    prepare_account=True,collector_factory=self.factory)
        self.assertEqual(len(self.calls),1)
        report=json.loads((self.root/'expanded/sync-candidate.json').read_bytes())
        self.assertFalse(report['ready_for_review']);self.assertEqual(report['proposed_imports'],[])
        self.assertFalse((self.root/'expanded/unplanned.html').exists())

    def test_repeated_url_observations_are_separate_captures(self):
        self.plan['captures'].append(dict(url=self.url, path='source-after.html'))
        result = sync.stage(self.plan, self.root/'repeat', self.archive, budget=2, account_id='twice',
            prepare_account=True, collector_factory=self.factory)
        self.assertTrue(result['ready_for_review']); self.assertEqual(len(self.calls), 2)
        self.assertNotEqual((self.root/'repeat/source.html').read_bytes(),
                            (self.root/'repeat/source-after.html').read_bytes())

    def test_invalid_plan_fails_before_creating_output_or_allocating_account(self):
        self.plan['captures'][0]['path'] = '../escape'
        with self.assertRaisesRegex(ValueError, 'safe relative'):
            sync.stage(self.plan, self.root/'invalid', self.archive)
        self.assertFalse((self.root/'invalid').exists())
        with self.assertRaisesRegex(ValueError, 'outside sources'):
            sync.stage(dict(schema_version=1,max_bytes=10,captures=[dict(url=self.url,path='ok')]),
                       self.root/'sources/new', self.archive)

    def test_cli_can_write_static_presets_without_opening_archive_or_database(self):
        path = self.root/'preset.json'
        with patch('devicehunt.sync.run', side_effect=AssertionError('must not capture')):
            with patch('sys.stdout', new=io.StringIO()):
                self.assertEqual(main(['--db', str(self.root/'missing.sqlite'), 'sync',
                                       '--devicecode', '--write-plan', str(path)]), 0)
        data, _ = sync.prepare_plan(path)
        self.assertIn('devicecode', {j['source'] for j in data['imports']})
        self.assertTrue({'sonic','onl','oracle-x86'} <= {j['source'] for j in data['imports']})
        self.assertFalse((self.root/'missing.sqlite').exists())
