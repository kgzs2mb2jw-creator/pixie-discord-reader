"""Synthetic attribution, reference, schema and privacy failures must refuse."""
from datetime import datetime
import copy
import unittest

from profile_source_check import validate,monthly_check
from retention_profiles import monthly


class ProfileSourceCheckTests(unittest.TestCase):
    def fixture(self):
        aid='123456789012345678';mid='1990000000000000005';t=datetime.fromisoformat('2026-09-01T12:00:00+10:00')
        p={'key':'c001','display_name':'Tester','summary':'A contribution summary.','limits':'Only the cited post supports these observations.',
           'evidence':[{'id':mid,'url':'https://discord.com/channels/1483585682621337825/1483585685888962625/'+mid,'date_local':t.isoformat(),'role':'direct','supports':'A game discussion.'}],
           'reviewed_focal_count':1,'reviewed_context_count':0,
           'observed_contributions':[{'text':'Discusses a game.','evidence_ids':[mid]}],
           'interests_and_preferences':[],'feedback_and_context':[],
           'engagement_ideas':[{'text':'Offer a game discussion.','kind':'proposal','evidence_ids':[mid]}]}
        mapping=[{'key':'c001','display_name':'Tester','author_id':aid,'active_dates':1}]
        manifest={'profiles':[{'key':'c001','focal_ids':[mid],'context_ids':[]}]}
        return {'profiles':[p]},mapping,{mid:(t,aid)},set(),manifest

    def test_valid_source_binding_and_refused_corruption(self):
        args=self.fixture();self.assertEqual(validate(*args)['status'],'passed')
        for mutation in ['author','date','ref','privacy','schema','scope','duplicate']:
            d,m,meta,team,manifest=copy.deepcopy(args);p=d['profiles'][0];mid=p['evidence'][0]['id']
            if mutation=='author':meta[mid]=(meta[mid][0],'999999999999999999')
            elif mutation=='date':p['evidence'][0]['date_local']='2026-09-01T13:00:00+11:00'
            elif mutation=='ref':p['observed_contributions'][0]['evidence_ids']=['111111111111111111']
            elif mutation=='privacy':p['summary']+=' '+m[0]['author_id']
            elif mutation=='schema':p['author_id']=m[0]['author_id']
            elif mutation=='scope':p['reviewed_focal_count']=2
            elif mutation=='duplicate':d['profiles'].append(copy.deepcopy(p))
            with self.assertRaises(ValueError,msg=mutation):validate(d,m,meta,team,manifest)

    def test_monthly_sql_independently_checks_first_seen_and_gaps(self):
        events=[('2026-03-20T00:00:00+00:00','A'),('2026-04-01T00:00:00+00:00','A'),('2026-04-02T00:00:00+00:00','B'),('2026-05-01T00:00:00+00:00','B'),('2026-05-02T00:00:00+00:00','C'),('2026-06-01T00:00:00+00:00','A'),('2026-10-01T00:00:00+00:00','A'),('2026-11-01T00:00:00+00:00','A')]
        rows=[(str(i),datetime.fromisoformat(t),a) for i,(t,a) in enumerate(events)]
        stats={'monthly_posting_retention':monthly(rows)}
        self.assertEqual(len(monthly_check(rows,stats)),6)
        bad=copy.deepcopy(stats);bad['monthly_posting_retention']['transitions'][0]['first_seen_in_saved_history_next_month']+=1
        with self.assertRaises(ValueError):monthly_check(rows,bad)


if __name__=='__main__':unittest.main()
