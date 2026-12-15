"""Exact archived-X context counts; no population reach/sentiment inference."""
from collections import Counter
import csv
from datetime import datetime,timedelta,timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
from archive import verify_archive
from input_set import members
from x_archive import APPLICATION,GUILD
from community_stats import START,FULL_END,CUTOFF,ZONE
from topic_trends import tags
from retention_profiles import PREFIX

def timestamp(value):
    value=value.strip()
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}',value):return None,datetime.fromisoformat(value).date(),'date-only'
    try:
        t=datetime.fromisoformat(value.replace('Z','+00:00'))
        if t.tzinfo is None:return None,t.date(),'timezone-missing'
        return t.astimezone(timezone.utc),t.date(),'aware'
    except ValueError:return None,None,'unparsed'

def load(root='/input'):
    root=Path(root);master=json.loads((root/'manifest.json').read_bytes());verify_archive(root,GUILD)
    children=members(root,master,APPLICATION,GUILD);xs=[(e,c) for e,c in children if e['kind']=='public-x-csv']
    if len(xs)!=1 or len(children)!=3:raise ValueError('Exact General plus X set required')
    _,folder=xs[0];records=[];seen=set()
    with (folder/'posts.csv').open(encoding='utf-8-sig',newline='') as stream:
        for row in csv.DictReader(stream):
            mid=row['tweet_id'];t,day,precision=timestamp(row['created_at']);handle=row['author_handle'].strip().lstrip('@').casefold()
            if mid in seen:raise ValueError('Duplicate X ID')
            seen.add(mid);records.append({'id':mid,'time':t,'source_date':day,'precision':precision,'handle':handle,'project_account':handle=='pixiechess','tweet_type':row['tweet_type'],'url':row['source_url'],'text':row['text']})
    fingerprints=[{'directory':c.name,'manifest_sha256':hashlib.sha256((c/'manifest.json').read_bytes()).hexdigest()} for _,c in children]
    return records,fingerprints

def compute(records):
    full=[r for r in records if r['time'] is not None and START<=r['time']<FULL_END]
    def summarize(rs):
        handles={r['handle'] for r in rs if r['handle']};topic=Counter(k for r in rs for k in tags(r['text']))
        return {'archived_posts':len(rs),'project_account_records':sum(r['project_account'] for r in rs),'other_attributed_records':sum(bool(r['handle']) and not r['project_account'] for r in rs),'handle_missing_records':sum(not r['handle'] for r in rs),'distinct_handle_strings':len(handles),'tweet_type_values':dict(Counter(r['tweet_type'] for r in rs)),'lexical_matches':{k:topic[k] for k in ['competition','tactics','rewards','season','access','learning','client']}}
    weekly=[];w=START+timedelta(days=(-START.weekday())%7)
    while w+timedelta(days=7)<=FULL_END:
        rs=[r for r in full if w<=r['time']<w+timedelta(days=7)];weekly.append({'week_start':w.date().isoformat(),**summarize(rs)});w+=timedelta(days=7)
    monthly=[]
    for month in ['2026-08','2026-09','2026-10','2026-11']:
        rs=[r for r in full if r['time'].astimezone(ZONE).strftime('%Y-%m')==month];monthly.append({'month':month,**summarize(rs)})
    history=[]
    for month in ['2026-04','2026-05','2026-06','2026-07','2026-08','2026-09','2026-10']:
        rs=[r for r in records if (r['time'].astimezone(ZONE).strftime('%Y-%m') if r['time'] else r['source_date'].strftime('%Y-%m') if r['source_date'] else None)==month]
        history.append({'month':month,'aware_records':sum(r['precision']=='aware' for r in rs),'date_only_source_calendar_records':sum(r['precision']=='date-only' for r in rs),'other_precision_records':sum(r['precision'] not in ['aware','date-only'] for r in rs),**summarize(rs)})
    db=sqlite3.connect(':memory:');db.execute('CREATE TABLE x(id TEXT,stamp REAL,project INTEGER,handle TEXT)');db.executemany('INSERT INTO x VALUES(?,?,?,?)',[(r['id'],r['time'].timestamp(),int(r['project_account']),r['handle']) for r in full]);checks=[]
    for w in weekly:
        lo=datetime.fromisoformat(w['week_start']).replace(tzinfo=ZONE);hi=lo+timedelta(days=7);v=db.execute('SELECT count(*),coalesce(sum(project),0),count(DISTINCT nullif(handle,\'\')) FROM x WHERE stamp>=? AND stamp<?',(lo.timestamp(),hi.timestamp())).fetchone()
        if v!=(w['archived_posts'],w['project_account_records'],w['distinct_handle_strings']):raise ValueError('X SQL reconciliation failed')
        checks.append({'check':'X archived count/project/handle grouping '+w['week_start'],'passed':True})
    db.close()
    scope={'archive_records':len(records),'time_precision_counts':dict(Counter(r['precision'] for r in records)),'complete_window_records':len(full),'strict_previous_overlap_through_cutoff':sum(r['time'] is not None and START<=r['time']<=CUTOFF for r in records),'partial_final_date_records':sum(r['time'] is not None and FULL_END<=r['time']<=CUTOFF for r in records),'after_cutoff_records':sum(r['time'] is not None and r['time']>CUTOFF for r in records),'undated_or_timezone_uncertain_records_in_review_source_dates':sum(r['time'] is None and r['source_date'] is not None and START.date()<=r['source_date']<FULL_END.date() for r in records)}
    return {'format':'pixie-curated-x-context-v1','timezone':'Australia/Melbourne','scope':scope,'overall':summarize(full),'weekly':weekly,'monthly':monthly,'historical_months':history,'checks':checks,'limits':['Counts describe this curated archive, not all X activity, reach, follower growth or sentiment.','Project-account records match the saved handle string pixiechess; quote/reply/repost types remain separate metadata, not proven broadcasts or independent endorsements.','Distinct handle strings are not stable user identities; no Discord/X identity joining.','Lexical matches use the same fixed vocabulary rules as Discord as a locator, not semantic topic prevalence.','Date-only historical rows use their supplied calendar date without an inferred timezone; precise review-window comparisons require aware timestamps.']},full

def main():
    os.umask(0o077);root=Path('/reports');target=root/(PREFIX+'-x-context.json')
    if target.exists() or target.is_symlink():raise ValueError('Prior X context preserved')
    rows,lineage=load();result,full=compute(rows);result['input_manifest_hashes']=lineage;result['privacy']={'raw_bodies_output':False,'author_ids_output':False,'model_used':False};target.write_text(json.dumps(result,indent=2)+'\n')
    metadata=[{'id':r['id'],'date_local':r['time'].astimezone(ZONE).isoformat() if r['time'] else None,'source_date':r['source_date'].isoformat() if r['source_date'] else None,'precision':r['precision'],'handle':r['handle'],'project_account':r['project_account'],'url':r['url'],'tweet_type':r['tweet_type']} for r in rows]
    (root/(PREFIX+'-x-index.private.json')).write_text(json.dumps({'records':metadata},indent=2)+'\n')
    print(json.dumps({'status':'passed','archive_records':len(rows),'complete_window_x_records':len(full),'source_checks':len(result['checks']),'raw_bodies_output':False}))

if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError,sqlite3.Error):print('{"status":"refused","raw_bodies_output":false}');raise SystemExit(1)
