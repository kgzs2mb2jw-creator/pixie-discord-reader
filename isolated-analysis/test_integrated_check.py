import unittest
from datetime import datetime,date,timezone
from integrated_check import check_evidence
from x_context import timestamp
from community_stats import GUILD,GENERAL

class IntegratedEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.mid='1990000000000000003';self.t=datetime(2026,10,28,20,47,2,tzinfo=timezone.utc)
        self.x={self.mid:{'project_account':True,'precision':'aware','time':self.t,'source_date':self.t.date()}}
        self.e={'platform':'x','id':self.mid,'url':'https://x.com/synthetic/status/'+self.mid,'statement_kind':'project statement','precision':'aware','date_local':'2026-10-29T07:47:02+11:00','supports':'Project account announced packs.'}
    def test_bound_source_accepts(self):check_evidence(self.e,self.x,{},set())
    def test_wrong_actor_or_permalink_rejected(self):
        self.x[self.mid]['project_account']=False
        with self.assertRaises(ValueError):check_evidence(self.e,self.x,{},set())
        self.x[self.mid]['project_account']=True
        with self.assertRaises(ValueError):check_evidence(dict(self.e,url='https://x.com/synthetic/status/1'),self.x,{},set())
    def test_instant_with_wrong_display_zone_rejected(self):
        with self.assertRaises(ValueError):check_evidence(dict(self.e,date_local='2026-10-28T20:47:02+00:00'),self.x,{},set())
    def test_date_only_does_not_gain_an_invented_time(self):
        r=self.x[self.mid];r.update(precision='date-only',time=None,source_date=date(2026,4,12))
        check_evidence(dict(self.e,precision='date-only',date_local=None,source_date='2026-04-12'),self.x,{},set())
        with self.assertRaises(ValueError):check_evidence(self.e,self.x,{},set())
    def test_team_member_is_not_a_community_question_author(self):
        mid='1990000000000000001';a='1990000000000000002';e=dict(self.e,platform='discord',id=mid,url='https://discord.com/channels/'+GUILD+'/'+GENERAL+'/'+mid,statement_kind='question')
        with self.assertRaises(ValueError):check_evidence(e,{}, {mid:(self.t,a)},{a})
    def test_reposted_testimony_preserves_record_type(self):
        e=dict(self.e,statement_kind='reposted testimony');self.x[self.mid]['tweet_type']='post'
        with self.assertRaises(ValueError):check_evidence(e,self.x,{},set())
        self.x[self.mid]['tweet_type']='retweet';check_evidence(e,self.x,{},set())
        self.x[self.mid]['tweet_type']='repost';check_evidence(e,self.x,{},set())

class XPrecisionTests(unittest.TestCase):
    def test_date_and_naive_values_stay_imprecise(self):
        self.assertEqual(timestamp('2026-04-12'),(None,date(2026,4,12),'date-only'))
        self.assertEqual(timestamp('2026-10-29T07:47:02')[2],'timezone-missing')
    def test_aware_value_keeps_actual_instant(self):
        self.assertEqual(timestamp('2026-10-29T07:47:02+11:00')[0],datetime(2026,10,28,20,47,2,tzinfo=timezone.utc))

if __name__=='__main__':unittest.main()
