"""Build a pooled, date-aware General and saved X snapshot inside Pixie isolation."""
from collections import Counter, defaultdict
import csv
from datetime import date, timedelta
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from statistics import median

from archive import APPLICATION
from community_stats import GENERAL, GUILD, ZONE
from compare_csv_latest import parse_time
from corpus_scan import input_rows
from input_set import members
from question_trends import SPEC as QUESTION_TYPES, classify
from retention_profiles import next_month, roster
from topic_trends import SPEC as DISCUSSION_TYPES, clean, tags
from x_context import timestamp

START = date(2026, 5, 1)
DAY = timedelta(days=1)
WEEK = timedelta(days=7)
SNOWFLAKE = re.compile(r'[1-9][0-9]{16,19}')
CHEATING = re.compile(r'\b(?:cheat(?:s|ed|er|ers|ing)?|stockfish|engine assist(?:ance|ed)?)\b')
BOTS = re.compile(r'\b(?:bots?|botting|botted)\b')


def date_range(start, end):
    return [start + DAY * i for i in range((end - start).days)]


def general_records(inputs):
    records, windows, csv_latest = {}, [], None
    for entry, folder in inputs:
        kind = entry['kind']
        manifest = json.loads((folder / 'manifest.json').read_bytes())
        is_pack = kind == 'public-pack'
        if is_pack:
            if any(row['sourceId'] != GENERAL for row in manifest['files']):
                raise ValueError('Only General messages belong in the community report.')
            coverage = [row for row in manifest['coverage']['sources'] if row['sourceId'] == GENERAL]
            if len(coverage) != 1 or coverage[0]['status'] not in ('complete-with-records', 'complete-empty'):
                raise ValueError('A General archive has incomplete coverage.')
            begin = parse_time(coverage[0]['actualStart'])
            end = parse_time(coverage[0]['end'])
            if begin > end:
                raise ValueError('Invalid General coverage interval.')
            windows.append((begin, end))
        elif kind != 'public-csv' or manifest['sourceId'] != GENERAL:
            raise ValueError('Only General messages belong in the community report.')
        for rec in input_rows(entry, folder, manifest):
            msg = rec['message']
            mid, author = msg['id'], msg['author']['id']
            ts = parse_time(msg['timestamp'])
            if rec['sourceId'] != GENERAL or not SNOWFLAKE.fullmatch(mid) or not SNOWFLAKE.fullmatch(author):
                raise ValueError('General message identity could not be verified.')
            if abs(ts.timestamp() * 1000 - ((int(mid) >> 22) + 1420070400000)) > 5000:
                raise ValueError('General message timestamp did not match its identity.')
            if not is_pack:
                csv_latest = max(csv_latest or ts, ts)
            body = msg.get('content', '')
            # Prefer a saved collector observation over the CSV and keep the
            # latest observed text when an archived message was later edited.
            observed = parse_time(rec['fetchedAt']) if rec.get('fetchedAt') else ts
            rank = (is_pack, observed, folder.name)
            previous = records.get(mid)
            if previous:
                if previous[1] != author or abs((previous[0]-ts).total_seconds()) > 1:
                    raise ValueError('The same message has conflicting identity metadata.')
                if rank <= previous[3]:
                    continue
            records[mid] = (ts, author, body, rank)
    if not windows or csv_latest is None:
        raise ValueError('Provide historical General CSV and verified General pack coverage.')
    cutoff = csv_latest
    # Adjacent collector captures can overlap; a gap must remain visible as
    # missing coverage rather than appear as an interval of low activity.
    for begin, end in sorted(windows):
        if begin > cutoff:
            raise ValueError('General archives do not cover the same uninterrupted period.')
        cutoff = max(cutoff, end)
    return records, cutoff


def x_context(folder, cutoff):
    timed = date_only = 0
    latest = None
    daily = Counter()
    official_days = Counter()
    for row in csv.DictReader((folder/'posts.csv').open(encoding='utf-8-sig', newline='')):
        ts, original_day, _ = timestamp(row['created_at'])
        day = ts.astimezone(ZONE).date() if ts else original_day
        if day is None or not START <= day <= cutoff.date() or (ts and ts > cutoff):
            continue
        daily[day.isoformat()] += 1
        if row['author_handle'].strip().lstrip('@').casefold() == 'pixiechess':
            official_days[day.isoformat()] += 1
        if ts:
            timed += 1
            latest = max(ts, latest or ts)
        else:
            date_only += 1
    return dict(timestamped=timed, calendar_only=date_only, daily=dict(daily), project_days=dict(official_days),
                latest=latest.astimezone(ZONE).isoformat() if latest else None)


def compute(input_root, team):
    master = json.loads((input_root/'manifest.json').read_bytes())
    parts = members(input_root, master, APPLICATION, GUILD)
    public_x = [folder for entry,folder in parts if entry['kind']=='public-x-csv']
    if len(public_x) != 1:
        raise ValueError('Select one verified merged X archive.')
    records, cutoff = general_records([(e,p) for e,p in parts if e['kind']!='public-x-csv'])
    cutoff = cutoff.astimezone(ZONE)
    if not records or min(row[0].astimezone(ZONE).date() for row in records.values()) >= START:
        raise ValueError('Historical records before May are needed to identify first observed accounts.')
    end = cutoff.date()
    days = date_range(START,end) + [end]
    daily = {d:Counter() for d in days}
    question = defaultdict(Counter)
    discussion = defaultdict(Counter)
    fairness = defaultdict(Counter)
    first_seen = {}
    raw = 0
    latest = None
    for ts, author, body, _ in sorted(records.values(),key=lambda row:row[0]):
        day = ts.astimezone(ZONE).date()
        if ts > cutoff:
            continue
        if day >= START:
            raw += 1
            latest = ts
        if author in team:
            continue
        first_seen.setdefault(author, day)
        if day < START:
            continue
        daily[day][author] += 1
        discussion[day].update(tags(body))
        question_keys = classify(body)
        if question_keys:
            question[day]['total'] += 1
            question[day].update(question_keys)
        text = clean(body)
        fairness[day]['cheating'] += bool(CHEATING.search(text))
        fairness[day]['bots'] += bool(BOTS.search(text))
    # Previous-month membership for May needs the eligible April history.
    april = {author for ts,author,_,_ in records.values()
             if author not in team and ts.astimezone(ZONE).strftime('%Y-%m') == '2026-04'}

    def totals(selected):
        result = Counter()
        for d in selected:
            result.update(daily[d])
        return result

    def counts(groups, selected):
        result = Counter()
        for d in selected:
            result.update(groups[d])
        return dict(result)

    dated = [dict(date=d.isoformat(), posts=sum(daily[d].values()), accounts=len(daily[d]),
                  questions=question[d]['total'], event_questions=question[d]['events'],
                  partial=d==end) for d in days]
    weekly = []
    first_monday = START + DAY*((-START.weekday())%7)
    weekly_sets = []
    for begin in date_range(first_monday,end):
        if begin.weekday() or begin + WEEK > end:
            continue
        selected = date_range(begin,begin+WEEK)
        group = totals(selected)
        qs = counts(question,selected)
        size = qs.pop('total',0)
        weekly.append(dict(week=begin.isoformat(),posts=sum(group.values()),accounts=len(group),
                           questions=size, question_counts=qs,discussion_counts=counts(discussion,selected)))
        weekly_sets.append(set(group))
    repeat = [dict(previous=left['week'],week=right['week'],eligible=len(before),returned=len(before & after))
              for left,right,before,after in zip(weekly,weekly[1:],weekly_sets,weekly_sets[1:])]

    monthly = []
    previous = april
    monthly_return = []
    cursor = START
    while cursor <= end:
        following = next_month(cursor)
        completed_days = date_range(cursor,min(following,end))
        observed_days = date_range(cursor,min(following,end+DAY))
        group = totals(observed_days)
        ids = set(group)
        first = {author for author in ids if first_seen[author] >= cursor}
        returned = ids & previous
        appeared_earlier = ids - returned - first
        complete = following <= end
        if monthly and complete:
            monthly_return.append(dict(previous=monthly[-1]['month'],month=cursor.strftime('%Y-%m'),
                                       eligible=len(previous),returned=len(returned)))
        qs = counts(question,completed_days)
        question_total = qs.pop('total',0)
        posts = sum(group.values())
        complete_posts = sum(sum(daily[d].values()) for d in completed_days)
        monthly.append(dict(month=cursor.strftime('%Y-%m'),partial=not complete,posts=posts,accounts=len(ids),
            first=len(first),prior=len(returned),gap=len(appeared_earlier),complete_posts=complete_posts,
            complete_days=len(completed_days),median_daily=median([sum(daily[d].values()) for d in completed_days]) if completed_days else None,
            questions=question_total, question_counts=qs,fair=counts(fairness,completed_days)))
        previous = ids
        cursor = following

    matched_days = monthly[-1]['complete_days']
    peers = []
    if matched_days and monthly[-1]['partial'] and len(monthly)>1:
        prior = date.fromisoformat(monthly[-2]['month']+'-01')
        for begin in (prior,date.fromisoformat(monthly[-1]['month']+'-01')):
            group = totals(date_range(begin,min(begin+DAY*matched_days,next_month(begin))))
            peers.append(dict(month=begin.strftime('%Y-%m'), posts=sum(group.values()), accounts=len(group)))
        matched_days = min(matched_days,(next_month(prior)-prior).days)
        if matched_days < monthly[-1]['complete_days']:
            begin=date.fromisoformat(monthly[-1]['month']+'-01')
            group=totals(date_range(begin,begin+DAY*matched_days))
            peers[-1]=dict(month=begin.strftime('%Y-%m'),posts=sum(group.values()),accounts=len(group))

    windows = []
    # The most recent six complete Tuesday–Friday periods update with the archive.
    friday = end-DAY
    friday -= DAY*((friday.weekday()-4)%7)
    for index in reversed(range(6)):
        last = friday-index*WEEK
        begin=last-3*DAY
        if begin >= START:
            group=totals(date_range(begin,last+DAY))
            windows.append(dict(start=begin.isoformat(),end=last.isoformat(),posts=sum(group.values()),accounts=len(group)))

    review = totals(days)
    active_dates = Counter(a for d in days[:-1] for a in daily[d])
    regulars = {a for a,f in active_dates.items() if f >= 61}
    coverage = dict(start=START.isoformat(),cutoff=cutoff.isoformat(),latest=latest.astimezone(ZONE).isoformat() if latest else None,
        raw=raw,posts=sum(review.values()),accounts=len(review),complete_days=len(days)-1,complete_weeks=len(weekly),
        regular_accounts=len(regulars),regular_posts=sum(daily[d][a] for d in days[:-1] for a in daily[d] if a in regulars),
        complete_posts=sum(r['posts'] for r in dated[:-1]),
        single_day_accounts=sum(f==1 for f in active_dates.values()),team_accounts=len(team))
    if (coverage['posts'] != sum(r['posts'] for r in monthly) or
            any(r['accounts']!=r['first']+r['prior']+r['gap'] for r in monthly) or
            any(r['returned']>r['eligible'] for r in repeat+monthly_return) or
            len(weekly)<1):
        raise ValueError('Community snapshot failed aggregate reconciliation.')
    return dict(schema='pixie-community-research-v1',coverage=coverage,x=x_context(public_x[0],cutoff),
        daily=dated,monthly=monthly,weeks=weekly,repeat=repeat,monthly_return=monthly_return,
        windows=windows,matched=dict(days=matched_days,months=peers),
        labels=dict(questions=[k for k,_,_ in QUESTION_TYPES],discussion=[k for k,_,_ in DISCUSSION_TYPES]))


def main():
    os.umask(0o077)
    _, team, roster_hash = roster()
    snapshot = compute(Path('/input'),team)
    snapshot['roster_sha256'] = roster_hash
    content = json.dumps(snapshot,sort_keys=True,ensure_ascii=False,separators=(',',':'))+'\n'
    digest = sha256(content.encode()).hexdigest()
    observed = parse_time(snapshot['coverage']['cutoff']).astimezone(ZONE)
    out = Path('/reports')/f'community-research-{observed:%Y%m%dT%H%M%S}-{digest[:12]}.json'
    if out.exists():
        if out.is_symlink() or out.read_bytes()!=content.encode():
            raise ValueError('Prior report snapshot differs from the verified output.')
    else:
        with out.open('x') as file:
            file.write(content)
    print(json.dumps(dict(status='passed',snapshot=out.name,sha256=digest,posts=snapshot['coverage']['posts'])))


if __name__ == '__main__':
    try:
        main()
    except (ValueError,TypeError,KeyError,OSError):
        raise SystemExit('Community research failed a scope, coverage or aggregate check. No message bodies displayed.')
