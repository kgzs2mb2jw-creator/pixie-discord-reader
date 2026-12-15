"""Post-review source identity/date/schema checks; no raw bodies are emitted."""
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3

from community_stats import load_metadata,START,FULL_END,CUTOFF,ZONE
from retention_profiles import roster,PREFIX

FIELDS={'key','display_name','summary','limits','evidence','reviewed_focal_count','reviewed_context_count','observed_contributions','interests_and_preferences','feedback_and_context','engagement_ideas'}
CLAIM_FIELDS=('observed_contributions','interests_and_preferences','feedback_and_context','engagement_ideas')


def validate(document,mapping,metadata,team_ids,manifest):
    expected={x['key']:x for x in mapping};records=document['profiles']
    if len(records)!=len(expected) or {x['key'] for x in records}!=set(expected):raise ValueError('Profile selection mismatch')
    review={x['key']:x for x in manifest['profiles']}
    checks=[];scopes=[]
    def check(name,ok):
        if not ok:raise ValueError('Profile evidence or schema check failed')
        checks.append({'check':name,'passed':True})
    for p in records:
        k=p['key'];n=expected[k];check(k+' public schema and name',set(p)==FIELDS and p['display_name']==n['display_name'] and n['author_id'] not in team_ids)
        evidence=p['evidence'];ids=[x['id'] for x in evidence];check(k+' distinct evidence IDs',len(ids)==len(set(ids)) and len(ids)>=1)
        byid={x['id']:x for x in evidence};direct=0
        for e in evidence:
            mid=e['id'];check(k+' scoped evidence identity',isinstance(mid,str) and re.fullmatch(r'[1-9][0-9]{16,19}',mid) is not None and mid in metadata and e['url']=='https://discord.com/channels/1483585682621337825/1483585685888962625/'+mid)
            actual,author=metadata[mid];date=datetime.fromisoformat(e['date_local'].replace('Z','+00:00'))
            check(k+' evidence local timestamp',date.tzinfo is not None and abs((date-actual).total_seconds())<0.001 and date.utcoffset()==actual.astimezone(ZONE).utcoffset() and actual<=CUTOFF)
            check(k+' evidence role',e['role'] in ('direct','context','counterexample'))
            if e['role']!='context':
                check(k+' own-author direct support',author==n['author_id'] and START<=actual<FULL_END);direct+=1
        for field in CLAIM_FIELDS:
            check(k+' claim list '+field,isinstance(p[field],list))
            for claim in p[field]:
                refs=claim['evidence_ids'];check(k+' claim references',isinstance(claim['text'],str) and bool(claim['text'].strip()) and isinstance(refs,list) and all(x in byid for x in refs))
                if field in ('observed_contributions','interests_and_preferences'):
                    check(k+' contribution/preference own evidence',any(byid[x]['role']!='context' for x in refs))
                if field=='engagement_ideas':check(k+' proposal labeling',claim.get('kind')=='proposal' and bool(refs))
        m=review[k];focal=m['focal_ids'];context=m['context_ids']
        check(k+' recorded first-pass scope',p['reviewed_focal_count']==len(set(focal)) and p['reviewed_context_count']==len(set(context)) and len(focal)==len(set(focal)) and len(context)==len(set(context)))
        check(k+' authored focal membership',all(mid in metadata and metadata[mid][1]==n['author_id'] and START<=metadata[mid][0]<FULL_END for mid in focal))
        check(k+' context membership',all(mid in metadata for mid in context))
        texts=[p['summary'],p['limits']]+[e['supports'] for e in evidence]+[x['text'] for f in CLAIM_FIELDS for x in p[f]]
        joined=' '.join(texts)
        check(k+' no author-ID/contact/wallet disclosure',not any(x['author_id'] in joined for x in mapping) and not any(x in joined for x in team_ids) and re.search(r'\b0x[a-fA-F0-9]{40}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',joined) is None)
        match=re.search(r'The audited posting record covers (\d+) active dates',p['summary'])
        check(k+' stated activity count',not match or int(match[1])==n['active_dates'])
        words=len(re.findall(r"\b[\w’'-]+\b",p['summary']+' '+p['limits']+' '+' '.join(x['text'] for f in CLAIM_FIELDS for x in p[f])))
        scopes.append({'key':k,'evidence_comments':len(evidence),'own_direct_or_counterexample_comments':direct,'recorded_focal_count':p['reviewed_focal_count'],'recorded_context_count':p['reviewed_context_count'],'profile_word_count':words})
    return {'status':'passed','checks':checks,'profiles':scopes,'profile_count':len(records),'scope_note':'Recorded first-pass counts and source membership are verified; semantic attention is not proved by membership alone. Fresh-context interpretation review is separately recorded.'}


def monthly_check(rows,stats):
    db=sqlite3.connect(':memory:');db.execute('CREATE TABLE posts(author TEXT,month TEXT,stamp REAL)')
    db.executemany('INSERT INTO posts VALUES(?,?,?)',[(a,t.astimezone(ZONE).strftime('%Y-%m'),t.timestamp()) for _,t,a in rows])
    db.execute('CREATE INDEX by_month_author ON posts(month,author)');db.execute('CREATE VIEW first_month AS SELECT author,min(month) first_month FROM posts GROUP BY author')
    checks=[]
    for r in stats['monthly_posting_retention']['transitions']:
        left,right=r['from_month'],r['to_month']
        base=db.execute('SELECT count(DISTINCT author) FROM posts WHERE month=?',(left,)).fetchone()[0]
        returned=db.execute('SELECT count(DISTINCT a.author) FROM posts a JOIN posts b ON a.author=b.author WHERE a.month=? AND b.month=?',(left,right)).fetchone()[0]
        first=db.execute('SELECT count(DISTINCT p.author) FROM posts p JOIN first_month f USING(author) WHERE p.month=? AND f.first_month=?',(right,right)).fetchone()[0]
        gap=db.execute('SELECT count(DISTINCT p.author) FROM posts p JOIN first_month f USING(author) WHERE p.month=? AND f.first_month<? AND p.author NOT IN (SELECT author FROM posts WHERE month=?)',(right,right,left)).fetchone()[0]
        if (base,returned,first,gap)!=(r['base_active_ids'],r['returned_ids'],r['first_seen_in_saved_history_next_month'],r['returned_after_gap_ids']):raise ValueError('Fresh MoM audit mismatch')
        if (returned/base if base else None)!=r['posting_retention']:raise ValueError('Fresh MoM rate mismatch')
        checks.append({'check':'Fresh full-month population, overlap and first-seen/gap decomposition '+left+' to '+right,'passed':True})
    db.close();return checks


def main():
    os.umask(0o077);root=Path('/reports');target=root/(PREFIX+'-profile-source-check.json')
    if target.exists() or target.is_symlink():raise ValueError('Prior checks preserved')
    rows,lineage=load_metadata('/input');human,team,roster_hash=roster()
    stats=json.loads((root/(PREFIX+'-stats.json')).read_bytes())
    if roster_hash!=stats['team_exclusions']['roster_sha256'] or lineage!=stats['input_manifest_hashes']:raise ValueError('Scope changed')
    mapping=json.loads((root/(PREFIX+'-contributor-map.private.json')).read_bytes())['profiles']
    if len(mapping)!=50:raise ValueError('Expected exact50 selection')
    public=root/(PREFIX+'-profiles-audited.json');document=json.loads(public.read_bytes())
    manifest=json.loads((root/(PREFIX+'-profile-review-manifest.private.json')).read_bytes())
    result=validate(document,mapping,{mid:(t,a) for mid,t,a in rows},team,manifest)
    result['monthly_source_checks']=monthly_check([r for r in rows if r[2] not in team],stats)
    result['audited_profile_sha256']=hashlib.sha256(public.read_bytes()).hexdigest();result['team_roster_sha256']=roster_hash
    result['privacy']={'raw_message_bodies_output':False,'author_ids_output':False,'model_used_for_this_check':False}
    with target.open('x') as f:json.dump(result,f,indent=2);f.write('\n')
    print(json.dumps({'status':'passed','profiles':result['profile_count'],'evidence_metadata_checks':len(result['checks']),'monthly_source_checks':len(result['monthly_source_checks']),'output':target.name,'raw_bodies_output':False}))


if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError,sqlite3.Error):
        print(json.dumps({'status':'refused','reason':'Profile schema, identity/evidence, privacy, roster or monthly reconciliation failed.','raw_bodies_output':False}));raise SystemExit(1)
