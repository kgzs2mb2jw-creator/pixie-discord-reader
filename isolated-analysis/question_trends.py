"""Explicit question-mark messages, with reproducible overlapping category signals."""
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
from topic_trends import source_rows,clean
from community_stats import ZONE
from retention_profiles import PREFIX

SPEC=[
 ('events','Event entry & scheduling',r'\b(?:brawls?|tournaments?|tourneys?|champions?|championships?|play[ -]?ins?|registration|register|brackets?|tickets?)\b'),
 ('rewards','Points, rating & rewards',r'\b(?:points?|leaderboards?|rewards?|payouts?|prizes?|elo|ratings?|bonuses?|helmets?)\b'),
 ('mechanics','Piece rules & tactics',r'\b(?:bouncer|pilgrim|knightmare|antiviolence|anti[ -]violence|war automator|automaton|electro knight|gunslinger|standoff|icicle|basilisk|sumo|marauder|blade runner|recruit|aristocrat|blueprint|executioner|inferno|rocket man|hero pawns?|golden pawns?|pawn with knife|phase rook|checkmate|castl(?:e|ing)|pawns?|rooks?|bishops?|knights?|queens?|kings?|legal moves?|abilit(?:y|ies))\b'),
 ('acquisition','Forging, packs & piece access',r'\b(?:forg(?:e|es|ed|ing)|burn(?:s|ed|ing)?|mint(?:s|ed|ing)?|packs?|auctions?|inventory|genesis|shin(?:y|ies)|collect(?:ion|ions|ing|ibles?)|unlock(?:s|ed|ing)?|locked pieces?|free pieces?)\b'),
 ('season','Season changes & releases',r'\b(?:seasons?|pre[ -]?season|s1|s2|release|released|releases|launch|launching|carryover|carry over|reset|resets)\b'),
 ('client','Account, interface & connection',r'\b(?:lag|lags|lagging|laggy|ping|bugs?|glitch(?:es)?|crash(?:es|ed|ing)?|disconnect(?:s|ed|ing)?|timeouts?|login|logout|log(?:ged|ging)?\s+(?:in|out)|wallet|connect(?:ion|ed|ing)?|screens?|settings?|buttons?|click(?:s|ed|ing)?|notifications?|spectat(?:e|ing|or|ors)|viewers?)\b'),
 ('learning','Puzzles & learning resources',r'\b(?:puzzles?|quiz(?:zes)?|tutorials?|guides?|learn(?:ing)?|explain|explanation|practice)\b')
]

def classify(text):
    value=clean(text)
    if '?' not in value:return None
    found=[key for key,_,pattern in SPEC if re.search(pattern,value)]
    return found or ['unclassified']

def compute(rows,topic):
    assignment={mid:classify(text) for mid,_,_,text in rows};categories=[{'key':k,'label':label,'pattern':pattern} for k,label,pattern in SPEC]+[{'key':'unclassified','label':'No recognized category','pattern':None}]
    def summary(group):
        qs=[r for r in group if assignment[r[0]] is not None];qsids={r[2] for r in qs};result=[]
        for c in categories:
            hit=[r for r in qs if c['key'] in assignment[r[0]]];authors=Counter(r[2] for r in hit)
            result.append({'key':c['key'],'label':c['label'],'question_messages':len(hit),'posting_ids':len(authors),'share_of_question_messages':len(hit)/len(qs) if qs else 0,'top_account_share':max(authors.values())/len(hit) if hit else None})
        return {'all_messages':len(group),'question_messages':len(qs),'question_posting_ids':len(qsids),'question_message_rate':len(qs)/len(group) if group else 0,'categories':result}
    overall=summary(rows);monthly=[];weekly=[]
    for m in topic['monthly']:
        monthly.append({'month':m['month'],'label':m['label'],'calendar_dates':m['calendar_dates'],**summary([r for r in rows if r[1].astimezone(ZONE).strftime('%Y-%m')==m['month']])})
    for w in topic['weekly']:
        from datetime import date,timedelta
        first=date.fromisoformat(w['week_start']);end=first+timedelta(days=7)
        weekly.append({'week_start':w['week_start'],**summary([r for r in rows if first<=r[1].astimezone(ZONE).date()<end])})
    samples=[]
    for m in monthly:
        group=[r for r in rows if r[1].astimezone(ZONE).strftime('%Y-%m')==m['month']]
        for key in [c['key'] for c in categories]+['no_question_mark']:
            eligible=[r for r in group if (assignment[r[0]] is None if key=='no_question_mark' else assignment[r[0]] is not None and key in assignment[r[0]])]
            selected=sorted(eligible,key=lambda r:hashlib.sha256(('pixie-question-v1:'+m['month']+':'+key+':'+r[0]).encode()).hexdigest())[:(10 if key in ['unclassified','no_question_mark'] else 5)]
            samples.append({'month':m['month'],'category':key,'population_messages':len(eligible),'message_ids':[r[0] for r in selected]})
    return {'format':'pixie-general-question-category-signals-v1','definition':'A question-message contains at least one ASCII question mark after cleaning own text. It can contain several questions, a rhetorical question or no genuine question. Category signals are fixed overlapping vocabulary rules, not semantic intent labels or unresolved support cases.','categories':categories,'overall':overall,'monthly':monthly,'weekly':weekly,'limits':['Implicit questions without a question mark are outside this measurable subset.','Categories overlap. No recognized category means dictionary coverage is missing; it is not a social/off-topic category.','Counts are question-mark messages, not individual questions, unique people or unanswered cases.','A piece name can concern acquisition rather than a rule; client vocabulary can concern notification pings or other non-incidents.']},samples

def main():
    os.umask(0o077);root=Path('/reports');target=root/(PREFIX+'-questions-v1.json')
    if target.exists() or target.is_symlink():raise ValueError('Prior output preserved')
    rows,lineage,rhash,_,_=source_rows();topic=json.loads((root/(PREFIX+'-topics-v1.json')).read_bytes());result,samples=compute(rows,topic)
    result.update({'team_roster_sha256':rhash,'input_manifest_hashes':lineage,'privacy':{'raw_bodies_output':False,'author_ids_output':False,'model_used_for_counts':False}})
    target.write_text(json.dumps(result,indent=2)+'\n');(root/(PREFIX+'-question-sample.private.json')).write_text(json.dumps({'strata':samples,'sampling':'Deterministic SHA256 order, five/category/month and ten each unclassified/non-question-mark. Limitation check, not representative precision.'},indent=2)+'\n')
    print(json.dumps({'status':'passed','all_messages':len(rows),'question_messages':result['overall']['question_messages'],'strata':len(samples),'sample_occurrences':sum(len(s['message_ids']) for s in samples),'raw_bodies_output':False}))

def check_sources():
    os.umask(0o077);root=Path('/reports');target=root/(PREFIX+'-question-source-check.json')
    if target.exists():raise ValueError('Prior check preserved')
    rows,lineage,rhash,known,team=source_rows();topic=json.loads((root/(PREFIX+'-topics-v1.json')).read_bytes());actual,samples=compute(rows,topic);source=root/(PREFIX+'-questions-v1.json');saved=json.loads(source.read_bytes());checks=[]
    def check(label,ok):
        if not ok:raise ValueError('Question check failed')
        checks.append({'check':label,'passed':True})
    for k,v in actual.items():check('Fresh original question recomputation '+k,saved[k]==v)
    check('Roster and input scope',saved['input_manifest_hashes']==lineage and saved['team_roster_sha256']==rhash)
    check('Sample unchanged',samples==json.loads((root/(PREFIX+'-question-sample.private.json')).read_bytes())['strata'])
    reviewfile=root/(PREFIX+'-question-review.json');review=json.loads(reviewfile.read_bytes());audit={(s['month'],s['category']):s for s in review['sample_strata']}
    check('All sample strata represented',len(audit)==len(review['sample_strata'])==len(samples))
    for sample in samples:
        s=audit[(sample['month'],sample['category'])];ids=[v['id'] for v in s['verdicts']]
        check('Reviewed sample '+sample['month']+' '+sample['category'],len(ids)==len(set(ids))==len(sample['message_ids']) and set(ids)==set(sample['message_ids']) and s['completed']==len(ids))
    docfile=root/(PREFIX+'-question-narrative-audited.json');doc=json.loads(docfile.read_bytes())
    check('Public question narrative schema',set(doc)=={'status','scope','findings','category_cautions','limits','review_summary'} and doc['status']=='source-reviewed' and 3<=len(doc['findings'])<=4)
    check('All category cautions present',len(doc['category_cautions'])==8 and {c['key'] for c in doc['category_cautions']}=={c['key'] for c in actual['categories']})
    for f in doc['findings']:
        check('Finding has evidence',bool(f['evidence']) and bool(f['text']))
        for e in f['evidence']:
            mid=e['id'];check('Question example source '+mid,mid in known and e['url']=='https://discord.com/channels/1483585682621337825/1483585685888962625/'+mid)
            from datetime import datetime
            t,a=known[mid];stated=datetime.fromisoformat(e['date_local'].replace('Z','+00:00'));check('Question example date and non-team '+mid,a not in team and abs((stated-t).total_seconds())<.001 and stated.utcoffset()==t.astimezone(ZONE).utcoffset() and any(r[0]==mid and classify(r[3]) is not None for r in rows))
    joined=json.dumps(doc);check('No author IDs or private contacts',not any(a in joined for _,a in known.values()) and re.search(r'\b0x[a-fA-F0-9]{40}\b|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}',joined) is None)
    result={'status':'passed','checks':checks,'data_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'narrative_sha256':hashlib.sha256(docfile.read_bytes()).hexdigest(),'review_sha256':hashlib.sha256(reviewfile.read_bytes()).hexdigest(),'source_messages':len(rows),'sample_occurrences':sum(len(s['message_ids']) for s in samples),'raw_bodies_output':False}
    target.write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({'status':'passed','checks':len(checks),'question_messages':saved['overall']['question_messages'],'sample_occurrences':result['sample_occurrences'],'raw_bodies_output':False}))

if __name__=='__main__':
    import sys
    try:check_sources() if sys.argv[1:]==['--check'] else main()
    except (ValueError,KeyError,TypeError,OSError):print('{"status":"refused","raw_bodies_output":false}');raise SystemExit(1)
