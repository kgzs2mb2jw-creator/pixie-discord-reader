"""General-only deterministic metadata analytics; no bodies/identities emitted."""
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
import csv
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import statistics
from zoneinfo import ZoneInfo

from archive import verify_archive, APPLICATION
from compare_csv_latest import key, parse_time
from input_set import members

GUILD = '1483585682621337825'
GENERAL = '1483585685888962625'
ZONE = ZoneInfo('Australia/Melbourne')
START = datetime(2026, 8, 18, tzinfo=ZONE)
FULL_END = datetime(2026, 11, 17, tzinfo=ZONE)
CUTOFF = parse_time('2026-11-16T22:03:55.700Z')


def load_metadata(root):
    root = Path(root)
    manifest = json.loads((root/'manifest.json').read_bytes())
    parts = members(root, manifest, APPLICATION, GUILD)
    if any(e['kind'] not in ('public-csv', 'public-pack') for e, _ in parts):
        raise ValueError('General-only input required')
    verify_archive(root, GUILD)
    rows, seen = [], set()
    fingerprints = []
    for entry, child in parts:
        m = json.loads((child/'manifest.json').read_bytes())
        fingerprints.append({'directory': child.name, 'manifest_sha256': hashlib.sha256((child/'manifest.json').read_bytes()).hexdigest()})
        if entry['kind'] == 'public-csv':
            if m['sourceId'] != GENERAL:
                raise ValueError('Unexpected public source')
            csv.field_size_limit(64*1024*1024)
            with (child/'messages.csv').open(encoding='utf-8-sig', newline='') as f:
                reader = csv.DictReader(f, strict=True)
                fields = {key(k): k for k in reader.fieldnames or []}
                if not {'id','timestamp','authorid'} <= fields.keys():
                    raise ValueError('Required metadata missing')
                for row in reader:
                    if None in row or any(v is None for v in row.values()):
                        raise ValueError('Malformed CSV')
                    rows.append((row[fields['id']], row[fields['timestamp']], row[fields['authorid']]))
        else:
            if any(e['sourceId'] != GENERAL for e in m['files']):
                raise ValueError('Unexpected pack source')
            for shard in m['files']:
                with gzip.open(child/shard['path'], 'rt', encoding='utf-8') as f:
                    for line in f:
                        record = json.loads(line)
                        if record['guildId'] != GUILD or record['sourceId'] != GENERAL:
                            raise ValueError('Wrong record scope')
                        message = record['message']
                        rows.append((message['id'], message['timestamp'], message['author']['id']))
    parsed = []
    for mid, value, author in rows:
        if not all(isinstance(v,str) and re.fullmatch(r'[1-9][0-9]{16,19}',v) for v in (mid,author)) or mid in seen:
            raise ValueError('Missing/duplicate/invalid metadata identity')
        seen.add(mid)
        t = parse_time(value)
        if abs(t.timestamp()*1000 - ((int(mid)>>22)+1420070400000)) > 5000:
            raise ValueError('Timestamp identity mismatch')
        parsed.append((mid, t, author))
    return sorted(parsed, key=lambda r:(r[1],int(r[0]))), fingerprints


def week_of(day):
    return (day - timedelta(days=day.weekday())).isoformat()


def summarize(counter):
    counts = sorted(counter.values(), reverse=True)
    return {'messages': sum(counts), 'posting_ids': len(counts),
            'top1_messages': sum(counts[:1]), 'top5_messages': sum(counts[:5]),
            'top10_messages': sum(counts[:10]),
            'median_messages_per_posting_id': statistics.median(counts) if counts else None}


def compute(rows):
    if len({r[0] for r in rows}) != len(rows):
        raise ValueError('Duplicate metadata')
    first_seen = {}
    window, full = [], []
    for row in rows:
        mid, t, author = row
        if not isinstance(t,datetime) or t.tzinfo is None or not author:
            raise ValueError('Missing scoped metadata')
        first_seen[author] = min(t, first_seen.get(author,t))
        if START <= t <= CUTOFF:
            window.append(row)
            if t < FULL_END:
                full.append(row)
    if not full:
        raise ValueError('No full-date records')
    dates = [(START.date()+timedelta(days=i)).isoformat() for i in range((FULL_END.date()-START.date()).days)]
    daily = {d: Counter() for d in dates}
    weekly, author_dates, all_counts = defaultdict(Counter), defaultdict(set), Counter()
    hour_counts = Counter()
    for _, t, author in full:
        local = t.astimezone(ZONE)
        day = local.date().isoformat()
        daily[day][author] += 1
        weekly[week_of(local.date())][author] += 1
        author_dates[author].add(day)
        all_counts[author] += 1
        hour_counts[(local.weekday(),local.hour)] += 1
    # Count real elapsed clock hours so the skipped DST hour has 12, not 13, slots.
    exposure = Counter()
    instant = START.astimezone(timezone.utc)
    while instant < FULL_END.astimezone(timezone.utc):
        local = instant.astimezone(ZONE)
        exposure[(local.weekday(),local.hour)] += 1
        instant += timedelta(hours=1)
    full_weeks = []
    monday = START.date()+timedelta(days=(-START.weekday())%7)
    while monday+timedelta(days=7) <= FULL_END.date():
        full_weeks.append(monday.isoformat());monday += timedelta(days=7)
    daily_out = [dict(date=d, **summarize(c)) for d,c in daily.items()]
    weekly_out = []
    for w in full_weeks:
        boundary = datetime.fromisoformat(w).replace(tzinfo=ZONE)
        new = {a for a in weekly[w] if boundary <= first_seen[a] < boundary+timedelta(days=7)}
        weekly_out.append(dict(week_start=w, **summarize(weekly[w]), first_seen_in_saved_history=len(new), seen_earlier_in_saved_history=len(weekly[w])-len(new)))
    transitions = []
    for w, nxt in zip(full_weeks,full_weeks[1:]):
        a,b = set(weekly[w]),set(weekly[nxt])
        transitions.append({'week_start': w, 'next_week': nxt, 'eligible_posting_ids': len(a), 'observed_next_week': len(a&b), 'not_observed_next_week': len(a-b), 'next_week_not_previous': len(b-a), 'continuation_share': len(a&b)/len(a) if a else None})
    first_slice_week = {}
    for w in full_weeks:
        for a in weekly[w]:
            first_slice_week.setdefault(a,w)
    cohorts = []
    for i,w in enumerate(full_weeks):
        ids = {a for a,first in first_slice_week.items() if first == w}
        if not ids:
            continue
        cells = []
        for lag in range(len(full_weeks)):
            if i+lag >= len(full_weeks):
                cells.append(None)
            else:
                count = len(ids & set(weekly[full_weeks[i+lag]]))
                cells.append({'active_ids': count, 'eligible_ids': len(ids), 'share': count/len(ids)})
        cohorts.append({'first_active_week_in_slice':w,'cohort_ids':len(ids),'weeks_after_first':cells})
    bands = [(1,1,'1 day'),(2,3,'2–3 days'),(4,7,'4–7 days'),(8,14,'8–14 days'),(15,30,'15–30 days'),(31,60,'31–60 days'),(61,91,'61–91 days')]
    frequency = []
    for lo,hi,label in bands:
        ids = {a for a,ds in author_dates.items() if lo <= len(ds) <= hi}
        frequency.append({'active_date_band': label, 'min_days':lo,'max_days':hi,'posting_ids':len(ids),'messages':sum(all_counts[a] for a in ids)})
    period_out, period_counters = [], []
    for name,start,end in [('early','2026-08-18','2026-09-14'),('late','2026-10-20','2026-11-16')]:
        c = Counter()
        totals = []
        for d in dates:
            if start <= d <= end:
                c.update(daily[d]);totals.append(sum(daily[d].values()))
        period_counters.append(c)
        first_boundary = datetime.fromisoformat(start).replace(tzinfo=ZONE)
        end_boundary = datetime.fromisoformat(end).replace(tzinfo=ZONE)+timedelta(days=1)
        new = sum(first_boundary <= first_seen[a] < end_boundary for a in c)
        period_out.append(dict(name=name,start=start,end=end,calendar_dates=len(totals),**summarize(c),mean_daily=statistics.mean(totals),median_daily=statistics.median(totals),first_seen_in_saved_history=new,seen_earlier_in_saved_history=len(c)-new))
    early,late = period_counters
    early_top = set(sorted(early,key=lambda a:(-early[a],a))[:10])
    late_top = set(sorted(late,key=lambda a:(-late[a],a))[:10])
    fixed = {'definition':'The ten highest-volume posting IDs in the early 28-day window, held fixed in both windows.',
             'fixed_ids':len(early_top),'active_in_late':len(early_top & set(late)),
             'also_in_late_top10':len(early_top & late_top),
             'early_messages':sum(early[a] for a in early_top),'late_messages':sum(late[a] for a in early_top),
             'early_other_messages':sum(early[a] for a in early if a not in early_top),'late_other_messages':sum(late[a] for a in late if a not in early_top)}
    peak = max(daily_out,key=lambda r:r['messages'])
    matrix = [{'weekday':d,'hour':h,'messages':hour_counts[d,h],'elapsed_hour_slots':exposure[d,h],
               'mean_messages_per_elapsed_hour':hour_counts[d,h]/exposure[d,h] if exposure[d,h] else None}
              for d in range(7) for h in range(24)]
    # Independent SQL aggregation over metadata, with no bodies stored in SQLite.
    db = sqlite3.connect(':memory:')
    db.execute('CREATE TABLE events(id TEXT PRIMARY KEY,author TEXT,day TEXT,week TEXT,weekday INT,hour INT)')
    db.executemany('INSERT INTO events VALUES(?,?,?,?,?,?)',[(mid,a,t.astimezone(ZONE).date().isoformat(),week_of(t.astimezone(ZONE).date()),t.astimezone(ZONE).weekday(),t.astimezone(ZONE).hour) for mid,t,a in full])
    checks = []
    def check(name,ok):
        if not ok:raise ValueError('Independent aggregate check failed')
        checks.append({'check':name,'passed':True})
    sql_daily = {d:(n,k) for d,n,k in db.execute('SELECT day,count(*),count(DISTINCT author) FROM events GROUP BY day')}
    check('Every daily message and distinct-author total matches independent SQL',all(sql_daily.get(d,(0,0))==(sum(c.values()),len(c)) for d,c in daily.items()))
    sql_hours = {(d,h):n for d,h,n in db.execute('SELECT weekday,hour,count(*) FROM events GROUP BY weekday,hour')}
    check('All 168 timing-cell counts match SQL',all(sql_hours.get((d,h),0)==hour_counts[d,h] for d in range(7) for h in range(24)))
    sql_top = defaultdict(list)
    for day,n in db.execute('SELECT day,count(*) n FROM events GROUP BY day,author ORDER BY day,n DESC'):
        sql_top[day].append(n)
    check('Daily top-one/five/ten counts match SQL rank groups',all(r['top1_messages']==sum(sql_top[r['date']][:1]) and r['top5_messages']==sum(sql_top[r['date']][:5]) and r['top10_messages']==sum(sql_top[r['date']][:10]) for r in daily_out))
    sql_freq = Counter(n for n, in db.execute('SELECT count(DISTINCT day) FROM events GROUP BY author'))
    check('Active-date distribution matches SQL',all(r['posting_ids']==sum(n for d,n in sql_freq.items() if r['min_days']<=d<=r['max_days']) for r in frequency))
    for row in transitions:
        n = db.execute('SELECT count(DISTINCT a.author) FROM events a JOIN events b ON a.author=b.author WHERE a.week=? AND b.week=?',(row['week_start'],row['next_week'])).fetchone()[0]
        check('Adjacent-week overlap matches SQL: '+row['week_start'],n==row['observed_next_week'])
    for cohort in cohorts:
        start = full_weeks.index(cohort['first_active_week_in_slice'])
        for lag,cell in enumerate(cohort['weeks_after_first']):
            if cell is None:
                check('Future cohort cell is censored',start+lag>=len(full_weeks));continue
            n = db.execute('WITH firsts AS (SELECT author,min(week) first_week FROM events WHERE week>=? AND week<=? GROUP BY author) SELECT count(DISTINCT e.author) FROM events e JOIN firsts f ON e.author=f.author WHERE f.first_week=? AND e.week=?',(full_weeks[0],full_weeks[-1],cohort['first_active_week_in_slice'],full_weeks[start+lag])).fetchone()[0]
            check('Cohort revisit cell matches SQL',n==cell['active_ids'])
    check('Frequency bands partition all full-window messages and posting IDs',sum(r['messages'] for r in frequency)==len(full) and sum(r['posting_ids'] for r in frequency)==len(all_counts))
    check('Cohorts partition all accounts active in the complete-week slice',sum(r['cohort_ids'] for r in cohorts)==len(first_slice_week))
    check('Timing cells and real-hour exposure reconcile',sum(r['messages'] for r in matrix)==len(full) and sum(exposure.values())==int((FULL_END.astimezone(timezone.utc)-START.astimezone(timezone.utc)).total_seconds()/3600))
    db.close()
    counts = list(all_counts.values())
    result = {'format':'pixie-general-deep-analytics-v1','timezone':'Australia/Melbourne',
              'scope':{'start_local':START.isoformat(),'complete_end_exclusive_local':FULL_END.isoformat(),'stored_cutoff_utc':CUTOFF.isoformat(),
                       'stored_history_start':min(r[1] for r in rows).isoformat(),'stored_history_end':max(r[1] for r in rows).isoformat(),
                       'history_rows':len(rows),'window_messages_including_partial':len(window),'full_window_messages':len(full),
                       'full_window_posting_ids':len(all_counts),'full_calendar_dates':len(dates),'complete_week_start':full_weeks[0],'complete_week_end':(datetime.fromisoformat(full_weeks[-1])+timedelta(days=6)).date().isoformat(),
                       'complete_weeks':len(full_weeks),'real_elapsed_hour_slots':sum(exposure.values())},
              'overview':dict(summarize(all_counts),median_active_dates=statistics.median(len(x) for x in author_dates.values()),
                              mean_messages_per_posting_id=statistics.mean(counts),median_messages_per_posting_id=statistics.median(counts)),
              'daily':daily_out,'weekly':weekly_out,'adjacent_week_continuity':transitions,'cohorts':cohorts,
              'posting_frequency':frequency,'periods':period_out,'fixed_early_top10':fixed,'timing':matrix,'peak_day':peak,
              'independent_checks':checks,'privacy':{'message_bodies_output':False,'author_ids_output':False,'model_used':False},
              'limits':['Observed author IDs are not unique people, humans only, members, or game players.',
                        'First appearance in saved history is not a Discord join or acquisition event.',
                        'Weekly continuation and cohort revisits measure observed chat posting, not game retention or resolution.',
                        'Cohorts begin at first posting in the 12-complete-week slice and include established accounts; future cells are unobserved, not zero.',
                        'No sentiment/topic prevalence, campaign causation or ideal scheduling inference is established.']}
    return result


def main():
    os.umask(0o077)
    target = Path('/reports/general-deep-analytics-2026-11-19.json')
    if target.exists() or target.is_symlink():
        raise ValueError('Existing analytics are never overwritten')
    rows, lineage = load_metadata('/input')
    result = compute(rows)
    result['input_manifest_hashes'] = lineage
    with target.open('x') as f:
        json.dump(result,f,indent=2);f.write('\n')
    print(json.dumps({'status':'passed','report':target.name,'rows_scanned':len(rows),'full_window_messages':result['scope']['full_window_messages'],
                      'independent_checks_passed':len(result['independent_checks']),'message_bodies_output':False,'author_ids_output':False,'model_used':False}))


if __name__ == '__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError,csv.Error,UnicodeError,sqlite3.Error):
        print(json.dumps({'status':'refused','reason':'Scope, integrity, metadata, output or independent aggregate check failed.','message_bodies_output':False}))
        raise SystemExit(1)
