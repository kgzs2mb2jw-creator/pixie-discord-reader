"""Human-team-filtered metadata statistics and top-contributor review manifest."""
from collections import Counter,defaultdict
from datetime import datetime,timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import statistics

from community_stats import load_metadata,compute,START,FULL_END,CUTOFF,ZONE,GUILD
from community_audit import audit as audit_general
from contributor_inventory import identities

PREFIX='general-nonteam-2026-11-19'


def roster(path='/reports/general-team-exclusions-2026-11-19.json'):
    path=Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size>32768:raise ValueError('Unsafe roster')
    m=json.loads(path.read_bytes())
    if m.get('format')!='pixie-human-team-exclusions-v1' or m.get('guild_id')!=GUILD or m.get('application_id')!='1561958581408899144' or len(m.get('roster',[]))!=6:raise ValueError('Wrong roster scope')
    ids=[r['author_id'] for r in m['roster']]
    if len(set(ids))!=6 or not all(re.fullmatch(r'[1-9][0-9]{16,19}',x) for x in ids):raise ValueError('Invalid team identities')
    return m,set(ids),hashlib.sha256(path.read_bytes()).hexdigest()


def next_month(value):
    return value.replace(year=value.year+1,month=1,day=1) if value.month==12 else value.replace(month=value.month+1,day=1)


def monthly(rows):
    first=min(t for _,t,_ in rows).astimezone(ZONE)
    cursor=first.replace(day=1,hour=0,minute=0,second=0,microsecond=0)
    if cursor<first:cursor=next_month(cursor)
    complete=[]
    while next_month(cursor)<=FULL_END:
        complete.append(cursor.strftime('%Y-%m'));cursor=next_month(cursor)
    groups=defaultdict(set);counts=Counter();first_seen={}
    for _,t,a in rows:
        k=t.astimezone(ZONE).strftime('%Y-%m');groups[k].add(a);counts[k]+=1;first_seen[a]=min(t,first_seen.get(a,t))
    transitions=[]
    for left,right in zip(complete,complete[1:]):
        a,b=groups[left],groups[right]
        newly={x for x in b if first_seen[x].astimezone(ZONE).strftime('%Y-%m')==right}
        return_gap=b-a-newly
        transitions.append({'from_month':left,'to_month':right,'base_active_ids':len(a),'returned_ids':len(a&b),
                            'not_observed_next_month':len(a-b),'next_active_ids':len(b),
                            'first_seen_in_saved_history_next_month':len(newly),'returned_after_gap_ids':len(return_gap),
                            'posting_retention':len(a&b)/len(a) if a else None})
    nov_start=FULL_END.replace(day=1);prior_start=(nov_start-timedelta(days=1)).replace(day=1)
    days=FULL_END.day-1
    prior_short_end=prior_start+timedelta(days=days)
    prev={a for _,t,a in rows if prior_start<=t<nov_start}
    prev_short={a for _,t,a in rows if prior_start<=t<prior_short_end}
    current={a for _,t,a in rows if nov_start<=t<FULL_END}
    partial={'month':nov_start.strftime('%Y-%m'),'complete_dates_observed':days,'partial_month':True,
             'previous_full_month_base_ids':len(prev),'observed_return_from_previous_full_month':len(prev&current),
             'observed_return_fraction':len(prev&current)/len(prev) if prev else None,
             'matched_first_n_dates':days,'matched_previous_month_base_ids':len(prev_short),'matched_returned_ids':len(prev_short&current),
             'matched_window_posting_retention':len(prev_short&current)/len(prev_short) if prev_short else None,
             'current_active_ids':len(current),'note':'November is right-censored at the last complete saved date. The observed full-October-cohort return is not final MoM retention. The matched-window measure compares only the first 16 complete dates of each month.'}
    db=sqlite3.connect(':memory:');db.execute('CREATE TABLE history(author TEXT,stamp REAL,month TEXT)')
    db.executemany('INSERT INTO history VALUES(?,?,?)',[(a,t.timestamp(),t.astimezone(ZONE).strftime('%Y-%m')) for _,t,a in rows])
    db.execute('CREATE INDEX history_month_author ON history(month,author)')
    checks=[]
    def check(name,condition):
        if not condition:raise ValueError('Monthly independent check failed')
        checks.append({'check':name,'passed':True})
    for row in transitions:
        base=db.execute('SELECT count(DISTINCT author) FROM history WHERE month=?',(row['from_month'],)).fetchone()[0]
        n=db.execute('SELECT count(DISTINCT a.author) FROM history a JOIN history b ON a.author=b.author WHERE a.month=? AND b.month=?',(row['from_month'],row['to_month'])).fetchone()[0]
        check('Full-month overlap/base '+row['from_month'],n==row['returned_ids'] and base==row['base_active_ids'] and row['returned_ids']+row['not_observed_next_month']==base)
        check('Next-month account decomposition '+row['to_month'],row['returned_ids']+row['returned_after_gap_ids']+row['first_seen_in_saved_history_next_month']==row['next_active_ids'])
    for name,left,right,base,n in [('Full October to November observation',prior_start,nov_start,len(prev),len(prev&current)),('Matched first-16-day windows',prior_start,prior_short_end,len(prev_short),len(prev_short&current))]:
        a=db.execute('SELECT count(DISTINCT author) FROM history WHERE stamp>=? AND stamp<?',(left.timestamp(),right.timestamp())).fetchone()[0]
        b=db.execute('SELECT count(DISTINCT x.author) FROM history x JOIN history y ON x.author=y.author WHERE x.stamp>=? AND x.stamp<? AND y.stamp>=? AND y.stamp<?',(left.timestamp(),right.timestamp(),nov_start.timestamp(),FULL_END.timestamp())).fetchone()[0]
        check(name,a==base and b==n)
    db.close()
    return {'definition':'Posting retention = IDs posting in both complete months / IDs posting in the starting complete month. Non-team saved General accounts, at least one message, no membership or game-session inference.',
            'complete_months':[{'month':m,'active_ids':len(groups[m]),'messages':counts[m]} for m in complete],
            'transitions':transitions,'november_progress':partial,'independent_checks':checks,
            'coverage_note':'April–October are complete calendar months within the saved March 19–November 17 span. Export completeness and bot status remain unverified. March and November are not full-month comparisons.'}


def contributors(rows,name_index,top=50):
    review=[r for r in rows if START<=r[1]<FULL_END]
    grouped=defaultdict(list)
    for row in review:grouped[row[2]].append(row)
    ranked=sorted(grouped,key=lambda a:(-len(grouped[a]),a))[:top]
    public=[];mapping=[]
    for i,a in enumerate(ranked,1):
        records=grouped[a];meta=name_index[a]
        names=meta['last_names']
        name=meta['preferred'][2] if meta.get('preferred') else max(names,key=lambda n:names[n]) if names else 'Unnamed account'
        dates={t.astimezone(ZONE).date().isoformat() for _,t,_ in records}
        month_counts=Counter(t.astimezone(ZONE).strftime('%Y-%m') for _,t,_ in records)
        days=Counter(t.astimezone(ZONE).date().isoformat() for _,t,_ in records)
        first_saved=min(t for _,t,author in rows if author==a)
        key='c'+str(i).zfill(3)
        item={'key':key,'rank':i,'display_name':name,'messages':len(records),'active_dates':len(dates),
              'share_of_nonteam_messages':len(records)/len(review),'median_messages_per_active_date':statistics.median(days.values()),
              'first_observed_in_saved_general':first_saved.isoformat(),'review_first':min(t for _,t,_ in records).isoformat(),
              'review_last':max(t for _,t,_ in records).isoformat(),'monthly_review_slices':[{'month':m,'messages':month_counts[m],'coverage':'18–31 August' if m=='2026-08' else '1–16 November' if m=='2026-11' else 'complete month'} for m in ['2026-08','2026-09','2026-10','2026-11']]}
        public.append(item)
        mapping.append(dict(item,author_id=a,stored_identity_names=list(meta['names'])))
    db=sqlite3.connect(':memory:');db.execute('CREATE TABLE posts(author TEXT,day TEXT)');db.executemany('INSERT INTO posts VALUES(?,?)',[(a,t.astimezone(ZONE).date().isoformat()) for _,t,a in review])
    expected=list(db.execute('SELECT author,count(*) n,count(DISTINCT day) days FROM posts GROUP BY author ORDER BY n DESC,author LIMIT ?',(top,)))
    if [(r['author_id'],r['messages'],r['active_dates']) for r in mapping]!=expected:raise ValueError('Contributor ranking audit failed')
    db.close()
    return {'window_start':START.isoformat(),'window_end_exclusive':FULL_END.isoformat(),'ranking':'Observed message count, descending; author ID breaks ties privately. Ranking is activity, not community value, sincerity or influence.',
            'selected_count':len(public),'population_posting_ids':len(grouped),'selected_messages':sum(x['messages'] for x in public),
            'selected_message_share':sum(x['messages'] for x in public)/len(review),'numeric_profiles':public},mapping


def main():
    os.umask(0o077);root=Path('/reports');target=root/(PREFIX+'-stats.json')
    if target.exists() or target.is_symlink():raise ValueError('Preserve previous statistics')
    raw,lineage=load_metadata('/input');human,team,roster_hash=roster()
    rows=[r for r in raw if r[2] not in team]
    stats=compute(rows);stats['input_manifest_hashes']=lineage
    stats['format']='pixie-general-nonteam-analytics-v2'
    original_review=[r for r in raw if START<=r[1]<FULL_END]
    stats['team_exclusions']={'confirmed_accounts':len(team),'accounts_with_posts_in_review':len({r[2] for r in original_review if r[2] in team}),
        'excluded_messages_in_review':sum(r[2] in team for r in original_review),'excluded_history_messages':len(raw)-len(rows),
        'raw_history_rows_before_team_exclusion':len(raw),'labels':[r['name'] for r in human['roster']],
        'scope':'Six human-confirmed IDs excluded from all numeric community measures and the contributor directory. Team replies may remain only as contextual evidence for answered cases.',
        'roster_sha256':roster_hash,'identity_basis':human['identity_basis']}
    mom=monthly(rows);directory,mapping=contributors(rows,identities('/input'))
    stats['monthly_posting_retention']=mom;stats['contributor_directory']=directory
    fresh=audit_general(rows,stats)
    fresh['team_exclusion_checks']={'confirmed_ids':len(team),'team_ids_in_numeric_input':len({r[2] for r in rows}&team),'team_ids_in_selected_profiles':len({r['author_id'] for r in mapping}&team),'roster_sha256':roster_hash}
    if fresh['team_exclusion_checks']['team_ids_in_numeric_input'] or fresh['team_exclusion_checks']['team_ids_in_selected_profiles']:raise ValueError('Team filtering failed')
    with target.open('x') as f:json.dump(stats,f,indent=2,ensure_ascii=False);f.write('\n')
    fresh['aggregate_sha256']=hashlib.sha256(target.read_bytes()).hexdigest()
    with (root/(PREFIX+'-source-audit.json')).open('x') as f:json.dump(fresh,f,indent=2);f.write('\n')
    with (root/(PREFIX+'-contributor-map.private.json')).open('x') as f:json.dump({'profiles':mapping,'team_ids':sorted(team),'selection_window':'August 18–November 16 complete dates','message_bodies_output':False},f,indent=2,ensure_ascii=False);f.write('\n')
    print(json.dumps({'status':'passed','statistics':target.name,'nonteam_messages':stats['scope']['full_window_messages'],'nonteam_posting_ids':stats['scope']['full_window_posting_ids'],'selected_profiles':len(mapping),'source_audit_checks':len(fresh['checks']),'monthly_checks':len(mom['independent_checks']),'message_bodies_output':False,'model_used':False}))


if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError,sqlite3.Error):
        print(json.dumps({'status':'refused','reason':'Scoped non-team analytics or independent reconciliation failed.','message_bodies_output':False}));raise SystemExit(1)
