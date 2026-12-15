"""Synthetic-only metadata analytics, censoring, privacy and launch tests."""
from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import host
from community_stats import compute, load_metadata, START, FULL_END
from community_audit import audit
from test_isolation import fixture, csv_fixture


class CommunityStatsTests(unittest.TestCase):
    def records(self, events):
        return [(str(100+i),datetime.fromisoformat(t),a) for i,(t,a) in enumerate(events)]

    def test_frequency_continuity_and_cohort_censoring(self):
        rows=self.records([('2026-03-20T00:00:00+00:00','private-A'),
            ('2026-08-24T00:00:00+00:00','private-A'),('2026-08-24T01:00:00+00:00','private-B'),
            ('2026-08-31T00:00:00+00:00','private-A'),('2026-09-07T00:00:00+00:00','private-B'),
            ('2026-11-09T00:00:00+00:00','private-C'),('2026-11-16T22:00:00+00:00','private-partial-only')])
        result=compute(rows)
        self.assertEqual(result['scope']['full_window_messages'],5)
        self.assertEqual(result['scope']['window_messages_including_partial'],6)
        self.assertEqual(result['scope']['full_window_posting_ids'],3)
        self.assertEqual(result['posting_frequency'][0]['posting_ids'],1)
        self.assertEqual(result['posting_frequency'][1]['posting_ids'],2)
        self.assertEqual(result['adjacent_week_continuity'][0]['continuation_share'],0.5)
        self.assertEqual(result['adjacent_week_continuity'][1]['continuation_share'],0)
        self.assertIsNone(result['adjacent_week_continuity'][3]['continuation_share'])
        c=result['cohorts'][0]
        self.assertEqual(c['cohort_ids'],2)
        self.assertEqual(c['weeks_after_first'][1]['active_ids'],1)
        self.assertEqual(c['weeks_after_first'][2]['active_ids'],1)
        self.assertIsNone(result['cohorts'][-1]['weeks_after_first'][1])
        self.assertEqual(result['weekly'][0]['first_seen_in_saved_history'],1)
        self.assertNotIn('private-',json.dumps(result))
        self.assertFalse(result['privacy']['model_used'])

    def test_fixed_group_is_held_constant_not_reranked(self):
        rows=self.records([('2026-08-25T00:00:00+00:00','A'),('2026-08-25T01:00:00+00:00','A'),
            ('2026-08-26T00:00:00+00:00','B'),('2026-10-25T00:00:00+00:00','A'),
            ('2026-10-25T01:00:00+00:00','C'),('2026-10-25T02:00:00+00:00','C'),('2026-10-25T03:00:00+00:00','C')])
        f=compute(rows)['fixed_early_top10']
        self.assertEqual((f['fixed_ids'],f['active_in_late'],f['early_messages'],f['late_messages'],f['late_other_messages']),(2,1,3,1,3))

    def test_dst_exposure_and_message_slots(self):
        rows=self.records([('2026-10-03T15:30:00+00:00','A'),('2026-10-03T16:30:00+00:00','B')])
        r=compute(rows)
        slots={(x['weekday'],x['hour']):x for x in r['timing']}
        self.assertEqual(r['scope']['real_elapsed_hour_slots'],2183)
        self.assertEqual(slots[6,2]['elapsed_hour_slots'],12)
        self.assertEqual(slots[6,1]['elapsed_hour_slots'],13)
        self.assertEqual(slots[6,1]['messages'],1)
        self.assertEqual(slots[6,3]['messages'],1)
        self.assertEqual(slots[6,2]['messages'],0)

    def test_duplicate_naive_and_missing_author_refused(self):
        rows=self.records([('2026-08-24T00:00:00+00:00','A')])
        with self.assertRaises(ValueError):compute(rows+rows)
        with self.assertRaises(ValueError):compute([('1',datetime(2026,8,24),'A')])
        with self.assertRaises(ValueError):compute([('1',START,'')])

    def test_fresh_sql_source_audit_detects_changes(self):
        rows=self.records([('2026-08-24T00:00:00+00:00','A'),('2026-08-31T00:00:00+00:00','A'),('2026-10-25T00:00:00+00:00','B')])
        original=compute(rows)
        self.assertEqual(audit(rows,original)['status'],'passed')
        for field in ('median_messages_per_posting_id','median_active_dates'):
            bad=json.loads(json.dumps(original));bad['overview'][field]+=1
            with self.assertRaises(ValueError):audit(rows,bad)
        bad=json.loads(json.dumps(original));bad['fixed_early_top10']['late_messages']+=1
        with self.assertRaises(ValueError):audit(rows,bad)

    def test_wrong_source_or_missing_author_metadata_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);child=root/'input-001';csv_fixture(child)
            m={'format':'pixie-analysis-set-v1','applicationId':host.APPLICATION,'guildId':host.GUILDS['pixie'],'humanOverrides':[], 'inputs':[{'directory':'input-001','kind':'public-csv'}]}
            (root/'manifest.json').write_text(json.dumps(m))
            with self.assertRaisesRegex(ValueError,'Required metadata'):load_metadata(root)
            m['inputs'][0]['kind']='active-tickets';(root/'manifest.json').write_text(json.dumps(m))
            with self.assertRaises(ValueError):load_metadata(root)

    def test_local_launcher_has_no_model_or_broker_and_requires_disabled_transfer(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp).resolve();root=home/'inputs';root.mkdir();fixture(root/'input-001')
            (root/'manifest.json').write_text(json.dumps({'format':'pixie-analysis-set-v1','applicationId':host.APPLICATION,'guildId':host.GUILDS['pixie'],'humanOverrides':[], 'inputs':[{'directory':'input-001','kind':'public-pack'}]}))
            settings=home/'settings.json';data={'profile':'pixie','input':str(root),'reports':str(home/'Library/Application Support/Pixie Reader/isolated-analysis/pixie/reports'),'allowModelTransfer':False};settings.write_text(json.dumps(data))
            calls=[]
            with patch.object(host.Path,'home',return_value=home),patch.object(host,'docker_binary',return_value='docker'),patch.object(host,'local_context',return_value='desktop-linux'),patch.object(host.subprocess,'run',side_effect=lambda args,**kw:calls.append(args)):
                self.assertEqual(host.main(['--settings',str(settings),'community-stats']),0)
                self.assertEqual(calls[-1][-5:],['run','--rm','-T','--no-deps','community'])
                self.assertFalse(any('codex' in x or 'up' in x for x in calls))
                data['allowModelTransfer']=True;settings.write_text(json.dumps(data))
                with self.assertRaises(ValueError):host.main(['--settings',str(settings),'community-stats'])


if __name__=='__main__':unittest.main()
