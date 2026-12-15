"""Reproducible lexical topic indicators, never semantic prevalence or sentiment."""
from collections import Counter,defaultdict
from datetime import datetime,timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import unicodedata
from community_stats import load_metadata,START,FULL_END,ZONE,GENERAL,GUILD
from corpus_scan import input_rows
from input_set import members
from retention_profiles import roster,PREFIX

SPEC=[
 ('competition','Events & competition',r'\b(?:brawls?|tournaments?|tourneys?|champions?|championships?|play[ -]?ins?|brackets?|registration)\b'),
 ('tactics','Pieces & tactics',r'\b(?:bouncer|pilgrim|knightmare|antiviolence|anti[ -]violence|war automator|automaton|electro knight|gunslinger|standoff|icicle|basilisk|sumo|marauder|blade runner|recruit|aristocrat|blueprint|executioner|inferno|rocket man|hero pawns?|golden pawns?|pawn with knife|phase rook|checkmate|check|mate|castl(?:e|ing)|pawns?|rooks?|bishops?|knights?|queens?|kings?)\b'),
 ('rewards','Points, rating & rewards',r'\b(?:points?|leaderboards?|rewards?|payouts?|prizes?|elo|ratings?)\b'),
 ('season','Seasons & releases',r'\b(?:seasons?|pre[ -]?season|s1|s2|release|released|releases|launch|launching)\b'),
 ('access','Forging, packs & collecting',r'\b(?:forg(?:e|es|ed|ing)|burn(?:s|ed|ing)?|mint(?:s|ed|ing)?|packs?|auctions?|inventory|genesis|shin(?:y|ies)|collect(?:ion|ions|ing|ibles?))\b'),
 ('learning','Puzzles, guides & fan work',r'\b(?:puzzles?|quiz(?:zes)?|tutorials?|guides?|artwork|fan[ -]?art|memes?)\b'),
 ('client','Connection & client vocabulary',r'\b(?:lag|lags|lagging|laggy|ping|bugs?|glitch(?:es)?|crash(?:es|ed|ing)?|disconnect(?:s|ed|ing)?|timeouts?|login|logout)\b|\b(?:loading|stuck)\s+(?:screen|page)\b|\blog(?:ged|ging)?\s+(?:in|out)\b'),
 ('courtesy','Standalone greetings & GG',r'^(?:gm|gn|gg|ggs|hello|hey|hi|good morning|good night|good game)[\s!.,?]*$')
]

def clean(text):
    text='\n'.join(line for line in text.splitlines() if not line.lstrip().startswith('>'))
    text=re.sub(r'https?://\S+|<[@#][!&]?[0-9]+>|<a?:[A-Za-z0-9_]+:[0-9]+>',' ',text)
    return unicodedata.normalize('NFKC',text).casefold().strip()

def tags(text):
    value=clean(text)
    return [k for k,_,pattern in SPEC if re.search(pattern,value)]

def compute(rows):
    # rows = message ID, aware time, author ID, own raw content.
    windows=[('2026-08','18–31 August',START,START.replace(month=9,day=1)),('2026-09','September',START.replace(month=9,day=1),START.replace(month=10,day=1)),('2026-10','October',START.replace(month=10,day=1),START.replace(month=11,day=1)),('2026-11','1–16 November',START.replace(month=11,day=1),FULL_END)]
    monday=START+timedelta(days=(-START.weekday())%7)
    weeks=[]
    while monday+timedelta(days=7)<=FULL_END:
        weeks.append((monday.date().isoformat(),monday,monday+timedelta(days=7)));monday+=timedelta(days=7)
    assignments={mid:tags(text) for mid,_,_,text in rows}
    def summary(selected):
        counts=Counter(a for _,_,a,_ in selected)
        groups=[]
        for k,label,_ in SPEC:
            hit=[r for r in selected if k in assignments[r[0]]];people=Counter(r[2] for r in hit)
            groups.append({'key':k,'label':label,'messages':len(hit),'posting_ids':len(people),'message_rate':len(hit)/len(selected) if selected else 0,'account_rate':len(people)/len(counts) if counts else 0,'top_account_message_share':max(people.values())/len(hit) if hit else None})
        anyhit=sum(bool(assignments[r[0]]) for r in selected)
        return {'messages':len(selected),'posting_ids':len(counts),'any_indicator_messages':anyhit,'no_indicator_messages':len(selected)-anyhit,'topics':groups}
    monthly=[{'month':key,'label':label,'calendar_dates':(end.date()-begin.date()).days,**summary([r for r in rows if begin<=r[1]<end])} for key,label,begin,end in windows]
    weekly=[{'week_start':key,**summary([r for r in rows if begin<=r[1]<end])} for key,begin,end in weeks]
    samples=[]
    for month,_,begin,end in windows:
        pool=[r for r in rows if begin<=r[1]<end]
        for key in [x[0] for x in SPEC]+['unmatched']:
            candidates=[r for r in pool if (key in assignments[r[0]] if key!='unmatched' else not assignments[r[0]])]
            chosen=sorted(candidates,key=lambda r:hashlib.sha256(('pixie-topics-v1:'+month+':'+key+':'+r[0]).encode()).hexdigest())[:(10 if key=='unmatched' else 5)]
            samples.append({'month':month,'topic':key,'population_messages':len(candidates),'message_ids':[r[0] for r in chosen]})
    db=sqlite3.connect(':memory:');db.execute('CREATE TABLE posts(id TEXT,author TEXT,month TEXT)');db.execute('CREATE TABLE matches(id TEXT,topic TEXT)')
    db.executemany('INSERT INTO posts VALUES(?,?,?)',[(mid,a,t.astimezone(ZONE).strftime('%Y-%m')) for mid,t,a,_ in rows]);db.executemany('INSERT INTO matches VALUES(?,?)',[(mid,k) for mid,ks in assignments.items() for k in ks])
    checks=[]
    for m in monthly:
        for t in m['topics']:
            actual=db.execute('SELECT count(*),count(DISTINCT author) FROM posts p JOIN matches m USING(id) WHERE p.month=? AND m.topic=?',(m['month'],t['key'])).fetchone()
            if actual!=(t['messages'],t['posting_ids']):raise ValueError('SQL reconciliation failed')
            checks.append({'check':m['month']+' '+t['key']+' SQL count/account reconciliation','passed':True})
    db.close()
    return {'definition':'An indicator counts own-text messages matching a fixed case-insensitive lexical rule after removing URLs, Discord mentions/custom emoji and Markdown quote lines. It is not a semantic topic label. Groups overlap; rates divide by all non-team messages in the same window.','taxonomy':[{'key':k,'label':label,'pattern':pattern} for k,label,pattern in SPEC],'overall':summary(rows),'monthly':monthly,'weekly':weekly,'sql_checks':checks},samples

def source_rows():
    meta,lineage=load_metadata('/input');_,team,rhash=roster();known={mid:(t,a) for mid,t,a in meta};root=Path('/input');manifest=json.loads((root/'manifest.json').read_bytes());rows=[]
    for entry,folder in members(root,manifest,'1561958581408899144',GUILD):
        for record in input_rows(entry,folder,json.loads((folder/'manifest.json').read_bytes())):
            message=record['message'];mid=message['id'];t,a=known[mid]
            if record['sourceId']!=GENERAL or message['author']['id']!=a:raise ValueError('Source mismatch')
            if a not in team and START<=t<FULL_END:rows.append((mid,t,a,message.get('content','')))
    if len(rows)!=40359 or len({r[0] for r in rows})!=40359:raise ValueError('Unexpected population')
    return rows,lineage,rhash,known,team

def main():
    os.umask(0o077);out=Path('/reports');target=out/(PREFIX+'-topics-v1.json')
    if target.exists() or target.is_symlink():raise ValueError('Prior topic output preserved')
    rows,lineage,rhash,_,_=source_rows()
    result,samples=compute(rows);result.update({'format':'pixie-general-lexical-topic-indicators-v1','team_roster_sha256':rhash,'input_manifest_hashes':lineage,'privacy':{'raw_bodies_output':False,'author_ids_output':False,'model_used':False},'limitations':['Keyword matches are not topic prevalence or sentiment. Some matches are ambiguous, sarcastic or about another context.','No-match messages include omitted topics, replies and media-only posts; they are not an off-topic or social-chat category.','CSV quoting/media fidelity and language variation affect detection. Patterns are English and incomplete.','Standalone greetings are narrowly defined; most social conversation is not captured by that indicator.','Non-team account IDs are not verified people. Current six-ID role list is applied across all saved dates.']})
    target.write_text(json.dumps(result,indent=2)+'\n')
    (out/(PREFIX+'-topic-sample.private.json')).write_text(json.dumps({'sampling':'Deterministic SHA-256 order within each month/indicator: five matched messages, plus ten unmatched per month. Multi-label messages can recur across strata. Purpose: inspect limitations, not estimate precision or prevalence.','strata':samples},indent=2)+'\n')
    print(json.dumps({'status':'passed','messages':len(rows),'indicators':len(SPEC),'full_weeks':len(result['weekly']),'month_slices':4,'sql_checks':len(result['sql_checks']),'raw_bodies_output':False}))

def check_sources():
    os.umask(0o077);out=Path('/reports');final=out/(PREFIX+'-topic-narrative-final.json')
    target=out/(PREFIX+('-topic-source-check-final.json' if final.exists() else '-topic-source-check.json'))
    if target.exists() or target.is_symlink():raise ValueError('Prior source checks preserved')
    rows,lineage,rhash,known,team=source_rows();actual,samples=compute(rows)
    source=out/(PREFIX+'-topics-v1.json');saved=json.loads(source.read_bytes());checks=[]
    def check(label,ok):
        if not ok:raise ValueError('Topic check failed')
        checks.append({'check':label,'passed':True})
    for k,v in actual.items():check('Fresh original-source topic recomputation '+k,saved[k]==v)
    check('Roster and input lineage',saved['team_roster_sha256']==rhash and saved['input_manifest_hashes']==lineage)
    check('Sampling unchanged',samples==json.loads((out/(PREFIX+'-topic-sample.private.json')).read_bytes())['strata'])
    review=json.loads((out/(PREFIX+'-topic-review.json')).read_bytes());strata=review['sample_strata'];review_map={(x['month'],x['topic']):x for x in strata}
    check('All 36 sample strata reviewed',len(strata)==len(review_map)==len(samples)==36)
    expected_occurrences=0;unique=set()
    for sample in samples:
        key=(sample['month'],sample['topic']);s=review_map[key];verdicts=s['verdicts'];ids=[v['id'] for v in verdicts]
        check('Exact sample occurrence coverage '+str(key),set(ids)==set(sample['message_ids']) and len(ids)==len(set(ids))==s['completed']==len(sample['message_ids']) and s['population_messages']==sample['population_messages'])
        check('Sample verdict counts '+str(key),dict(Counter(v['verdict'] for v in verdicts))==s['verdict_counts'] and all(v['reason'] and all(c in known for c in v['context_ids']) for v in verdicts))
        expected_occurrences+=len(ids);unique.update(ids)
    check('Semantic sample totals and independent numeric review',expected_occurrences==review['numeric']['selected_occurrences']==198 and len(unique)==review['numeric']['selected_unique_messages']==197 and review['numeric']['passed'] and review['numeric']['population']==len(rows))
    path=final if final.exists() else out/(PREFIX+'-topic-narrative-audited.json');n=json.loads(path.read_bytes())
    check('Narrative schema',set(n)=={'status','scope','findings','monthly_story','topic_cautions','limits','review_summary'} and n['status']=='source-reviewed')
    check('Chronology and indicator coverage',len(n['monthly_story'])==4 and {x['month'] for x in n['monthly_story']}=={x['month'] for x in actual['monthly']} and len(n['topic_cautions'])==len(SPEC) and {x['key'] for x in n['topic_cautions']}=={x[0] for x in SPEC})
    evidence_count=0
    for i,x in enumerate(n['findings']+n['monthly_story']):
        check('Cited substantive narrative '+str(i),bool(x['title']) and bool(x['text']) and len(x['evidence'])>=1)
        for e in x['evidence']:
            mid=e['id'];check('Scoped topic evidence URL '+mid,re.fullmatch(r'[1-9][0-9]{16,19}',mid) is not None and mid in known and e['url']=='https://discord.com/channels/'+GUILD+'/'+GENERAL+'/'+mid)
            t,a=known[mid];stated=datetime.fromisoformat(e['date_local'].replace('Z','+00:00'))
            check('Topic evidence non-team, date and window '+mid,a not in team and START<=t<FULL_END and stated.tzinfo is not None and abs((stated-t).total_seconds())<.001 and stated.utcoffset()==t.astimezone(ZONE).utcoffset())
            if 'month' in x:check('Topic example month '+mid,t.astimezone(ZONE).strftime('%Y-%m')==x['month'])
            evidence_count+=1
    joined=json.dumps(n)
    check('No author IDs, contacts or wallet strings',not any(a in joined for _,a in known.values()) and re.search(r'\b0x[a-fA-F0-9]{40}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',joined) is None)
    result={'status':'passed','checks':checks,'narrative_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'topic_data_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'evidence_occurrences':evidence_count,'raw_bodies_output':False,'author_ids_output':False,'fresh_recomputation_messages':len(rows)}
    target.write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({'status':'passed','checks':len(checks),'evidence_occurrences':evidence_count,'fresh_recomputation_messages':len(rows),'raw_bodies_output':False}))

if __name__=='__main__':
    try:
        import sys
        check_sources() if sys.argv[1:]==['--check'] else main()
    except (ValueError,KeyError,TypeError,OSError,sqlite3.Error):print('{"status":"refused","raw_bodies_output":false}');raise SystemExit(1)
