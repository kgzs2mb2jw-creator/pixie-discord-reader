"""Fresh source-metadata SQL audit after the first HTML output; pooled results."""
from collections import Counter
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3

from community_stats import load_metadata, START, FULL_END, CUTOFF, ZONE


def median(values):
    v=sorted(values);n=len(v)
    return None if not n else v[n//2] if n%2 else (v[n//2-1]+v[n//2])/2


def audit(rows,report):
    db=sqlite3.connect(':memory:')
    db.execute('CREATE TABLE history(id TEXT PRIMARY KEY,author TEXT,stamp REAL,day TEXT,week TEXT,weekday INT,hour INT)')
    data=[]
    for mid,t,a in rows:
        local=t.astimezone(ZONE);day=local.date();week=(day-timedelta(days=day.weekday())).isoformat()
        data.append((mid,a,t.timestamp(),day.isoformat(),week,day.weekday(),local.hour))
    db.executemany('INSERT INTO history VALUES(?,?,?,?,?,?,?)',data)
    db.execute('CREATE VIEW first_seen AS SELECT author,min(stamp) first_stamp FROM history GROUP BY author')
    db.execute('CREATE TABLE full AS SELECT * FROM history WHERE stamp>=? AND stamp<?',(START.timestamp(),FULL_END.timestamp()))
    db.execute('CREATE INDEX full_author ON full(author)');db.execute('CREATE INDEX full_week ON full(week)')
    checks=[]
    def check(name,condition):
        if not condition:raise ValueError('Source-metadata reconciliation failed')
        checks.append({'check':name,'passed':True})
    def scalar(sql,args=()):return db.execute(sql,args).fetchone()[0]
    check('History count and complete-window scope',len(rows)==report['scope']['history_rows'] and scalar('SELECT count(*) FROM full')==report['scope']['full_window_messages'])
    check('Window count including partial capture',scalar('SELECT count(*) FROM history WHERE stamp>=? AND stamp<=?',(START.timestamp(),CUTOFF.timestamp()))==report['scope']['window_messages_including_partial'])
    poster_counts=[n for n, in db.execute('SELECT count(*) FROM full GROUP BY author')]
    active_dates=[n for n, in db.execute('SELECT count(DISTINCT day) FROM full GROUP BY author')]
    check('Full-window medians and distinct-ID denominator',median(poster_counts)==report['overview']['median_messages_per_posting_id'] and median(active_dates)==report['overview']['median_active_dates'] and len(poster_counts)==report['scope']['full_window_posting_ids'])
    for p in report['periods']:
        counts=[n for n, in db.execute('SELECT count(*) FROM full WHERE day BETWEEN ? AND ? GROUP BY author',(p['start'],p['end']))]
        new=scalar('SELECT count(DISTINCT h.author) FROM full h JOIN first_seen f ON h.author=f.author WHERE h.day BETWEEN ? AND ? AND f.first_stamp>=? AND f.first_stamp<?',(p['start'],p['end'],datetime.fromisoformat(p['start']).replace(tzinfo=ZONE).timestamp(),(datetime.fromisoformat(p['end']).replace(tzinfo=ZONE)+timedelta(days=1)).timestamp()))
        check('Period counts, median and first observed history: '+p['name'],sum(counts)==p['messages'] and len(counts)==p['posting_ids'] and median(counts)==p['median_messages_per_posting_id'] and sum(sorted(counts,reverse=True)[:10])==p['top10_messages'] and new==p['first_seen_in_saved_history'])
    db.execute("CREATE TABLE original_top AS SELECT author,count(*) n FROM full WHERE day BETWEEN '2026-08-18' AND '2026-09-14' GROUP BY author ORDER BY n DESC,author LIMIT 10")
    db.execute("CREATE TABLE late_top AS SELECT author,count(*) n FROM full WHERE day BETWEEN '2026-10-20' AND '2026-11-16' GROUP BY author ORDER BY n DESC,author LIMIT 10")
    f=report['fixed_early_top10']
    check('Fixed original group membership, continued presence and reranked overlap',scalar('SELECT count(*) FROM original_top')==f['fixed_ids'] and scalar("SELECT count(DISTINCT author) FROM full WHERE day BETWEEN '2026-10-20' AND '2026-11-16' AND author IN (SELECT author FROM original_top)")==f['active_in_late'] and scalar('SELECT count(*) FROM original_top JOIN late_top USING(author)')==f['also_in_late_top10'])
    for prefix,start,end in [('early','2026-08-18','2026-09-14'),('late','2026-10-20','2026-11-16')]:
        n=scalar('SELECT count(*) FROM full WHERE day BETWEEN ? AND ? AND author IN (SELECT author FROM original_top)',(start,end))
        other=scalar('SELECT count(*) FROM full WHERE day BETWEEN ? AND ? AND author NOT IN (SELECT author FROM original_top)',(start,end))
        check('Fixed-group volume: '+prefix,n==f[prefix+'_messages'] and other==f[prefix+'_other_messages'])
    for r in report['daily']:
        counts=[n for n, in db.execute('SELECT count(*) FROM full WHERE day=? GROUP BY author ORDER BY count(*) DESC',(r['date'],))]
        check('Daily count, per-ID median and concentration: '+r['date'],sum(counts)==r['messages'] and len(counts)==r['posting_ids'] and median(counts)==r['median_messages_per_posting_id'] and sum(counts[:1])==r['top1_messages'] and sum(counts[:5])==r['top5_messages'] and sum(counts[:10])==r['top10_messages'])
    db.execute('CREATE TABLE author_frequency AS SELECT author,count(*) messages,count(DISTINCT day) dates FROM full GROUP BY author')
    for r in report['posting_frequency']:
        n,m=db.execute('SELECT count(*),coalesce(sum(messages),0) FROM author_frequency WHERE dates BETWEEN ? AND ?',(r['min_days'],r['max_days'])).fetchone()
        check('Frequency-band IDs and message mass: '+r['active_date_band'],n==r['posting_ids'] and m==r['messages'])
    for w in report['weekly']:
        boundary=datetime.fromisoformat(w['week_start']).replace(tzinfo=ZONE)
        new=scalar('SELECT count(DISTINCT h.author) FROM full h JOIN first_seen f ON h.author=f.author WHERE h.week=? AND f.first_stamp>=? AND f.first_stamp<?',(w['week_start'],boundary.timestamp(),(boundary+timedelta(days=7)).timestamp()))
        n,m=db.execute('SELECT count(DISTINCT author),count(*) FROM full WHERE week=?',(w['week_start'],)).fetchone()
        check('Weekly history classification: '+w['week_start'],new==w['first_seen_in_saved_history'] and n-new==w['seen_earlier_in_saved_history'] and n==w['posting_ids'] and m==w['messages'])
    for r in report['adjacent_week_continuity']:
        n=scalar('SELECT count(DISTINCT a.author) FROM full a JOIN full b ON a.author=b.author WHERE a.week=? AND b.week=?',(r['week_start'],r['next_week']))
        base=scalar('SELECT count(DISTINCT author) FROM full WHERE week=?',(r['week_start'],))
        check('Continuity pair and base: '+r['week_start'],n==r['observed_next_week'] and base==r['eligible_posting_ids'] and (n/base if base else None)==r['continuation_share'])
    weeks=[r['week_start'] for r in report['weekly']]
    db.execute('CREATE TABLE slice_first AS SELECT author,min(week) first_week FROM full WHERE week>=? AND week<=? GROUP BY author',(weeks[0],weeks[-1]))
    for c in report['cohorts']:
        start=weeks.index(c['first_active_week_in_slice']);base=scalar('SELECT count(*) FROM slice_first WHERE first_week=?',(c['first_active_week_in_slice'],))
        check('First-appearance cohort base',base==c['cohort_ids'])
        for lag,cell in enumerate(c['weeks_after_first']):
            if start+lag>=len(weeks):check('Future cell right-censored',cell is None);continue
            n=scalar('SELECT count(DISTINCT f.author) FROM slice_first f JOIN full h ON f.author=h.author WHERE f.first_week=? AND h.week=?',(c['first_active_week_in_slice'],weeks[start+lag]))
            check('Cohort observed-week count, base and share',cell is not None and n==cell['active_ids'] and base==cell['eligible_ids'] and n/base==cell['share'])
    # Independent exposure method: round-trip each candidate local hour and fold.
    exposure=Counter();day=START.date()
    while day<FULL_END.date():
        for hour in range(24):
            instants=set()
            for fold in (0,1):
                t=datetime(day.year,day.month,day.day,hour,tzinfo=ZONE,fold=fold)
                back=t.astimezone(timezone.utc).astimezone(ZONE)
                if back.date()==day and back.hour==hour:instants.add(t.timestamp())
            exposure[day.weekday(),hour]+=len(instants)
        day+=timedelta(days=1)
    for r in report['timing']:
        n=scalar('SELECT count(*) FROM full WHERE weekday=? AND hour=?',(r['weekday'],r['hour']));base=exposure[r['weekday'],r['hour']]
        check('Timing count/exposure/rate',n==r['messages'] and base==r['elapsed_hour_slots'] and (n/base if base else None)==r['mean_messages_per_elapsed_hour'])
    check('DST exposure and nonexistent local hour',sum(exposure.values())==report['scope']['real_elapsed_hour_slots']==2183 and exposure[6,2]==12)
    db.close()
    return {'status':'passed','method':'Fresh source metadata read and independently assembled SQL queries; exposure checked by local-hour round trips, distinct from primary UTC-hour stepping. Shared validated metadata parser; no independent proof of export completeness.',
            'checks':checks,'privacy':{'message_bodies_output':False,'author_ids_output':False,'model_used':False}}


def main():
    os.umask(0o077)
    source=Path('/reports/general-deep-analytics-2026-11-19.json')
    target=Path('/reports/general-deep-analytics-2026-11-19-source-audit.json')
    if target.exists() or target.is_symlink():raise ValueError('Existing audit preserved')
    rows,lineage=load_metadata('/input');report=json.loads(source.read_bytes());result=audit(rows,report)
    if lineage!=report['input_manifest_hashes']:raise ValueError('Input lineage changed')
    result['aggregate_sha256']=hashlib.sha256(source.read_bytes()).hexdigest()
    with target.open('x') as f:json.dump(result,f,indent=2);f.write('\n')
    print(json.dumps({'status':'passed','source_audit_checks':len(result['checks']),'report':target.name,'message_bodies_output':False,'author_ids_output':False,'model_used':False}))


if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError,sqlite3.Error):
        print(json.dumps({'status':'refused','reason':'Independent source-metadata audit failed.','message_bodies_output':False}));raise SystemExit(1)
