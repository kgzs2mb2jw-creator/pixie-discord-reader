"""Saved General identity metadata lookup for the human-provided team roster."""
from collections import Counter,defaultdict
import csv
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import unicodedata

from community_stats import load_metadata, GENERAL, GUILD
from input_set import members
from archive import APPLICATION
from compare_csv_latest import key,parse_time

SMALL_CAPS=str.maketrans({'ᴄ':'c','ʜ':'h','ʀ':'r','ɪ':'i','ꜱ':'s','ʟ':'l','ɴ':'n','ᴏ':'o','ᴀ':'a','ᴠ':'v','ᴛ':'t','ᴇ':'e','ʙ':'b','ᴋ':'k'})


def normalized(text):
    return unicodedata.normalize('NFKC',str(text)).casefold().translate(SMALL_CAPS)


def team_aliases(path=Path('/reports/team-aliases.json')):
    metadata = path.lstat()
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_nlink != 1 or metadata.st_size > 32768:
        raise ValueError('Unsafe alias roster')
    data = json.loads(path.read_bytes())
    if not isinstance(data, dict) or not 1 <= len(data) <= 100:
        raise ValueError('Expected a bounded mapping of team labels to aliases')
    for label, aliases in data.items():
        if (not label.strip() or len(label) > 100 or not isinstance(aliases, list) or
                not 1 <= len(aliases) <= 20 or
                any(not isinstance(alias, str) or not alias.strip() or len(alias) > 100 for alias in aliases)):
            raise ValueError('Invalid alias roster entry')
    return {label: [normalized(alias.strip()) for alias in aliases] for label, aliases in data.items()}


def identities(root):
    root=Path(root);m=json.loads((root/'manifest.json').read_bytes())
    result=defaultdict(lambda:{'names':Counter(),'last_names':{},'metadata_fields':set()})
    for entry,folder in members(root,m,APPLICATION,GUILD):
        meta=json.loads((folder/'manifest.json').read_bytes())
        if entry['kind']=='public-csv':
            csv.field_size_limit(64*1024*1024)
            with (folder/'messages.csv').open(encoding='utf-8-sig',newline='') as f:
                reader=csv.DictReader(f);fields={key(k):k for k in reader.fieldnames}
                name_fields=[v for k,v in fields.items() if k in ('author','authorname','username','displayname','nickname','globalname')]
                for row in reader:
                    aid=row[fields['authorid']];stamp=row[fields['timestamp']]
                    for field in name_fields:
                        name=row[field].strip()
                        if name:
                            result[aid]['names'][name]+=1;result[aid]['last_names'][name]=max(stamp,result[aid]['last_names'].get(name,''));result[aid]['metadata_fields'].add(field)
                            result[aid]['preferred']=max(result[aid].get('preferred',(float('-inf'),0,'')),(parse_time(stamp).timestamp(),0,name))
        elif entry['kind']=='public-pack':
            for shard in meta['files']:
                with gzip.open(folder/shard['path'],'rt',encoding='utf-8') as f:
                    for line in f:
                        message=json.loads(line)['message'];aid=message['author']['id'];stamp=message['timestamp']
                        for obj,fields in [(message['author'],('username','global_name','globalName','display_name','displayName')),(message.get('member') or {},('nick',))]:
                            for field in fields:
                                name=obj.get(field)
                                if isinstance(name,str) and name.strip():
                                    result[aid]['names'][name]+=1;result[aid]['last_names'][name]=max(stamp,result[aid]['last_names'].get(name,''));result[aid]['metadata_fields'].add(field)
                                    priority=4 if field=='nick' else 1 if field=='username' else 3
                                    result[aid]['preferred']=max(result[aid].get('preferred',(float('-inf'),0,'')),(parse_time(stamp).timestamp(),priority,name))
    return result


def main():
    os.umask(0o077)
    aliases_by_label = team_aliases()
    rows,lineage=load_metadata('/input');names=identities('/input');counts=Counter(a for _,_,a in rows)
    candidates={};possible={}
    for label,aliases in aliases_by_label.items():
        candidates[label]=[]
        possible[label]=[]
        for aid,record in names.items():
            matches=[name for name in record['names'] if any(re.search(r'(?<![a-z0-9])'+re.escape(alias)+r'(?![a-z])',normalized(name)) for alias in aliases)]
            if matches:candidates[label].append({'author_id':aid,'matching_names':matches,'all_saved_names':list(record['names']),'history_messages':counts[aid]})
            elif any(any(alias in normalized(n) for alias in aliases) for n in record['names']):possible[label].append({'author_id':aid,'saved_names':list(record['names']),'history_messages':counts[aid]})
    result={'format':'pixie-human-team-candidate-inventory-v2','human_provided_roster':list(aliases_by_label),'role_source':'Operator-supplied aliases; candidate matches require manual verification.', 'candidates':candidates,'possible_alias_candidates_not_verified':possible,'identity_metadata_fields':sorted({f for v in names.values() for f in v['metadata_fields']}),'input_manifest_hashes':lineage,'message_bodies_output':False}
    path=Path('/reports/general-team-candidates-2026-11-19-v2.json')
    with path.open('x') as f:json.dump(result,f,indent=2,ensure_ascii=False);f.write('\n')
    index={'format':'pixie-identity-metadata-index-v1','identities':[{'author_id':aid,'saved_names':list(v['names']),'name_last_seen':v['last_names'],'history_messages':counts[aid]} for aid,v in names.items()],'message_bodies_output':False}
    with Path('/reports/general-identity-index-2026-11-19.private.json').open('x') as f:json.dump(index,f,indent=2,ensure_ascii=False);f.write('\n')
    print(json.dumps({'status':'passed','report':path.name,'roster_labels':len(candidates),'labels_with_candidates':sum(bool(v) for v in candidates.values()),'message_bodies_output':False}))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError):
        print(json.dumps({'status': 'refused', 'reason': 'Check the private alias roster and General capture.'}))
        raise SystemExit(1)
