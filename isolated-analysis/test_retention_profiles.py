"""Synthetic month denominators, team roster and contributor ranking checks."""
from collections import Counter
from datetime import datetime
import json
from pathlib import Path
import tempfile
import unittest

from contributor_inventory import normalized, team_aliases
from retention_profiles import monthly,contributors,roster


class RetentionProfileTests(unittest.TestCase):
    def records(self,events):return [(str(100+i),datetime.fromisoformat(t),a) for i,(t,a) in enumerate(events)]

    def test_complete_month_retention_and_reappearing_decomposition(self):
        rows=self.records([('2026-03-20T00:00:00+00:00','A'),('2026-04-01T00:00:00+00:00','A'),('2026-04-02T00:00:00+00:00','B'),('2026-05-01T00:00:00+00:00','B'),('2026-05-02T00:00:00+00:00','C'),('2026-06-01T00:00:00+00:00','A'),('2026-06-02T00:00:00+00:00','C'),('2026-10-01T00:00:00+00:00','A'),('2026-10-02T00:00:00+00:00','B'),('2026-11-01T00:00:00+00:00','A'),('2026-11-16T00:00:00+00:00','C')])
        m=monthly(rows);a,b=m['transitions'][:2]
        self.assertEqual([r['month'] for r in m['complete_months']],['2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10'])
        self.assertEqual((a['base_active_ids'],a['returned_ids'],a['posting_retention']),(2,1,.5))
        self.assertEqual(a['first_seen_in_saved_history_next_month'],1)
        self.assertEqual(b['returned_after_gap_ids'],1)
        self.assertIsNone(m['transitions'][3]['posting_retention'])
        n=m['november_progress']
        self.assertEqual((n['complete_dates_observed'],n['previous_full_month_base_ids'],n['observed_return_from_previous_full_month'],n['matched_previous_month_base_ids'],n['matched_returned_ids']),(16,2,1,2,1))
        self.assertTrue(n['partial_month'])

    def test_partial_november_17_is_excluded_from_progress(self):
        rows=self.records([('2026-03-20T00:00:00+00:00','A'),('2026-10-01T00:00:00+00:00','A'),('2026-11-16T22:00:00+00:00','A')])
        n=monthly(rows)['november_progress']
        self.assertEqual(n['observed_return_from_previous_full_month'],0)
        self.assertEqual(n['current_active_ids'],0)

    def test_contributor_selection_ties_and_private_identity_separation(self):
        rows=self.records([('2026-08-20T00:00:00+00:00','private-B'),('2026-08-21T00:00:00+00:00','private-A'),('2026-08-22T00:00:00+00:00','private-A'),('2026-11-01T00:00:00+00:00','private-C')])
        names={a:{'names':Counter({a+' display':1}),'last_names':{a+' display':'2026-11-01'},'preferred':(0,3,'Chosen display')} for a in ['private-A','private-B','private-C']}
        public,mapping=contributors(rows,names,top=2)
        self.assertEqual([x['author_id'] for x in mapping],['private-A','private-B'])
        self.assertEqual(public['numeric_profiles'][0]['messages'],2)
        self.assertEqual(public['numeric_profiles'][0]['display_name'],'Chosen display')
        self.assertNotIn('private-',json.dumps(public))
        self.assertEqual(sum(x['messages'] for x in public['numeric_profiles'][0]['monthly_review_slices']),2)

    def test_roster_requires_six_unique_human_scoped_identities(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'roster.json'
            m={'format':'pixie-human-team-exclusions-v1','guild_id':'1483585682621337825','application_id':'1561958581408899144','roster':[{'author_id':str(123456789012345670+i)} for i in range(6)]}
            path.write_text(json.dumps(m));self.assertEqual(len(roster(path)[1]),6)
            m['roster'][-1]['author_id']=m['roster'][0]['author_id'];path.write_text(json.dumps(m))
            with self.assertRaises(ValueError):roster(path)

    def test_stylized_names_only_normalize_text_not_role_identity(self):
        self.assertEqual(normalized('ᴄᴀᴛ ✨'),'cat ✨')
        self.assertEqual(normalized('Ｔｅａｍ'),'team')


    def test_alias_inventory_uses_a_private_operator_roster(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'aliases.json'
            path.write_text(json.dumps({'Sample moderator': [' Ｄｅｍｏ ']}))
            self.assertEqual(team_aliases(path), {'Sample moderator': ['demo']})
            link = path.with_name('link.json')
            link.symlink_to(path)
            with self.assertRaises(ValueError):
                team_aliases(link)
            path.write_text(json.dumps({'Sample moderator': ['']}))
            with self.assertRaises(ValueError):
                team_aliases(path)


if __name__=='__main__':unittest.main()
