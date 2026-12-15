"""Fresh source binding for the cross-platform public interpretation; no bodies emitted."""
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.parse import urlparse
from x_context import load,compute
from corpus_scan import input_rows
from input_set import members
from compare_csv_latest import parse_time
from community_stats import START,FULL_END,ZONE,GENERAL,GUILD
from retention_profiles import PREFIX,roster

SECTIONS={'findings','topics','questions','monthly-retention','contributors','activity','frequency','continuity','cohorts','timing','opportunities','audit'}
KINDS={'project statement','participant testimony','question','fan artifact','public discussion','repost of public promotion','reposted testimony','participant opinion','team statement','retrospective participant testimony'}

def evidence_objects(value):
    if isinstance(value,dict):
        if value.get('platform') in ('x','discord') and 'id' in value:yield value
        for v in value.values():yield from evidence_objects(v)
    elif isinstance(value,list):
        for v in value:yield from evidence_objects(v)

def parse_aware(value):
    t=datetime.fromisoformat(value.replace('Z','+00:00'))
    if t.tzinfo is None:raise ValueError('Aware evidence timestamp required')
    return t

def check_evidence(e,xs,general,team):
    mid=e['id'];p=e['platform'];kind=e['statement_kind'];precision=e['precision']
    if kind not in KINDS or not isinstance(e['supports'],str) or not e['supports'].strip():raise ValueError('Evidence schema')
    if p=='x':
        if mid not in xs:raise ValueError('Unknown X ID')
        r=xs[mid];u=urlparse(e['url']);m=re.search(r'/(?:status|statuses)/([0-9]+)',u.path)
        if u.scheme!='https' or u.hostname not in ('x.com','www.x.com','twitter.com','www.twitter.com') or not m or m[1]!=mid:raise ValueError('X link')
        if kind in ('project statement','team statement') and not r['project_account']:raise ValueError('Project attribution')
        if kind in ('repost of public promotion','reposted testimony') and r['tweet_type'] not in ('retweet','repost'):raise ValueError('Repost attribution')
        if precision=='date-only':
            value=e.get('source_date') or e.get('date_local')
            if r['precision']!='date-only' or value!=r['source_date'].isoformat():raise ValueError('Historical date-only precision')
        else:
            t=parse_aware(e['date_local'])
            if precision!='aware' or r['time'] is None or abs((t-r['time']).total_seconds())>1 or t.utcoffset()!=r['time'].astimezone(ZONE).utcoffset() or t>=FULL_END:raise ValueError('X evidence date')
    elif p=='discord':
        if mid not in general or e['url']!='https://discord.com/channels/'+GUILD+'/'+GENERAL+'/'+mid:raise ValueError('General link')
        actual,author=general[mid];t=parse_aware(e['date_local'])
        if precision!='aware' or abs((t-actual).total_seconds())>.001 or t.utcoffset()!=actual.astimezone(ZONE).utcoffset() or not START<=actual<FULL_END:raise ValueError('General evidence date')
        if author in team and kind not in ('project statement','team statement','public discussion'):raise ValueError('Team example attribution')
        if kind in ('project statement','team statement') and author not in team:raise ValueError('Unconfirmed team attribution')
    else:raise ValueError('Evidence platform')

def main():
    os.umask(0o077);root=Path('/reports');target=root/(PREFIX+'-integrated-source-check.json')
    if target.exists() or target.is_symlink():raise ValueError('Prior check preserved')
    records,lineage=load();actual,window=compute(records);xs={r['id']:r for r in records};_,team,rhash=roster();general={};input_root=Path('/input');manifest=json.loads((input_root/'manifest.json').read_bytes())
    for entry,folder in members(input_root,manifest,'1561958581408899144',GUILD):
        if entry['kind']=='public-x-csv':continue
        child=json.loads((folder/'manifest.json').read_bytes())
        for r in input_rows(entry,folder,child):
            m=r['message'];mid=m['id'];t=parse_time(m['timestamp']);author=m['author']['id']
            if r['sourceId']!=GENERAL or mid in general or abs(t.timestamp()*1000-((int(mid)>>22)+1420070400000))>5000:raise ValueError('General metadata source')
            general[mid]=(t,author)
    path=root/(PREFIX+'-integrated-interpretation-final.json');doc=json.loads(path.read_bytes());checks=[]
    def check(label,ok):
        if not ok:raise ValueError(label)
        checks.append({'check':label,'passed':True})
    saved=json.loads((root/(PREFIX+'-x-context.json')).read_bytes())
    for k,v in actual.items():check('Fresh X source recomputation '+k,saved[k]==v)
    stats=json.loads((root/(PREFIX+'-stats.json')).read_bytes())
    check('Combined input lineage and six-ID exclusion',saved['input_manifest_hashes']==lineage and stats['input_manifest_hashes']==lineage[:2] and stats['team_exclusions']['roster_sha256']==rhash)
    check('General metadata population unchanged',len(general)==113034 and sum(START<=t<FULL_END and a not in team for t,a in general.values())==40359)
    check('Public root schema',set(doc)=={'status','headline','sections','topic_findings','question_findings','monthly_stories','events','so_what','limits','review_summary'} and doc['status']=='source-reviewed')
    check('All analytical sections covered',len(doc['sections'])==12 and {b['section_id'] for b in doc['sections']}==SECTIONS)
    for field in ['topic_findings','question_findings']:check('Indexed interpretations '+field,len(doc[field])==4 and {b['index'] for b in doc[field]}=={0,1,2,3})
    check('Four monthly interpretations',len(doc['monthly_stories'])==4 and {m['month'] for m in doc['monthly_stories']}=={'2026-08','2026-09','2026-10','2026-11'})
    check('Priorities and alternative scenarios',len(doc['so_what']['priorities'])==3 and {p['priority'] for p in doc['so_what']['priorities']}=={1,2,3} and len(doc['so_what']['scenarios'])==3)
    for b in doc['sections']+doc['topic_findings']+doc['question_findings']:
        check('Specific cause/impact/scenario '+b.get('section_id',str(b.get('index'))),b['confidence'] in ('low','moderate','high') and all(isinstance(b[k],str) and b[k].strip() for k in ['title','leading_explanation','why','impact','alternative']) and all(b['scenario'][k] for k in ['if_observed','meaning','action']))
        check('Twitter source woven into block '+b.get('section_id',str(b.get('index'))),any(e['platform']=='x' for e in b['evidence']))
    evs=list(evidence_objects(doc));unique=set()
    for e in evs:
        check_evidence(e,xs,general,team);checks.append({'check':'Evidence date/link/actor '+e['platform']+' '+e['id'],'passed':True});unique.add((e['platform'],e['id']))
    for event in doc['events']:
        t=parse_aware(event['date_local']);check('Event timestamp '+event['key'],START<=t<FULL_END and t.utcoffset()==t.astimezone(ZONE).utcoffset() and any(e.get('precision')=='aware' and abs((t-parse_aware(e['date_local'])).total_seconds())<=1 for e in event['evidence']))
    joined=json.dumps(doc)
    check('No Discord author IDs or private contact/wallet disclosure',not any(a in joined for _,a in general.values()) and re.search(r'\b0x[a-fA-F0-9]{40}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',joined) is None)
    result={'status':'passed','checks':checks,'evidence_occurrences':len(evs),'unique_x_evidence':sum(p=='x' for p,_ in unique),'unique_general_evidence':sum(p=='discord' for p,_ in unique),'integrated_interpretation_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'x_context_sha256':hashlib.sha256((root/(PREFIX+'-x-context.json')).read_bytes()).hexdigest(),'privacy':{'raw_bodies_output':False,'author_ids_output':False,'model_used_for_this_check':False}}
    target.write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({'status':'passed','checks':len(checks),'evidence_occurrences':len(evs),'unique_x_evidence':result['unique_x_evidence'],'unique_general_evidence':result['unique_general_evidence'],'raw_bodies_output':False}))

if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError) as error:
        reason=str(error)
        constants={'Evidence schema','Unknown X ID','X link','Project attribution','Repost attribution','Historical date-only precision','X evidence date','General link','General evidence date','Team example attribution','Unconfirmed team attribution','Evidence platform','General metadata source','Aware evidence timestamp required'}
        prefixes=('Fresh X source recomputation ','Combined input lineage','General metadata population','Public root schema','All analytical sections','Indexed interpretations ','Four monthly interpretations','Priorities and alternative scenarios','Specific cause/impact/scenario ','Twitter source woven into block ','Event timestamp ','No Discord author IDs')
        safe=reason if reason in constants or (reason.startswith(prefixes) and re.fullmatch(r'[A-Za-z0-9 _:/.-]{1,150}',reason)) else 'Integrated schema, source, date, actor, scope or privacy reconciliation failed'
        print(json.dumps({'status':'refused','reason':safe,'raw_bodies_output':False}));raise SystemExit(1)
