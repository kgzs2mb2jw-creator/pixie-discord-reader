"""Offline aggregates and ticket follow-up metadata. Never emit bodies/user IDs."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
import gzip
import json
import math
import os
from pathlib import Path
import re
import stat
import statistics
from zoneinfo import ZoneInfo

from archive import verify_archive

MELBOURNE = ZoneInfo('Australia/Melbourne')
THEMES = {
    'rewards_points': r'\b(rewards?|bonus|points?|airdrop|xp)\b',
    'account_access': r'\b(login|log\s*in|sign\s*in|password|account|verification|verify)\b',
    'payment_wallet': r'\b(wallet|transaction|payment|purchase|refund|deposit|withdraw\w*|mint|claim)\b',
    'gameplay_technical': r'\b(bugs?|errors?|crash\w*|stuck|freeze|frozen|loading|lag|glitch\w*|disconnect\w*)\b',
    'ranking_competition': r'\b(rank\w*|leaderboard|tournament|elo|rating|season)\b',
    'referral_onboarding': r'\b(referr\w*|invit\w*|onboard\w*)\b',
    'assets_nfts': r'\b(nfts?|assets?|skin|skins|cosmetics?|chests?|inventory)\b',
}
PATTERNS = {k: re.compile(v, re.I) for k, v in THEMES.items()}
TICKET_PARENT = '1483585687101116539'


def ticket_name(source):
    # Ticket threads may be renamed. The verified support parent remains a
    # stable selection boundary; titles must not silently exclude its threads.
    match = re.match(r'^ticket-(\d+)(?:$|[-\s])', source.get('name', ''))
    if source.get('parentId') == TICKET_PARENT and source.get('type') == 12:
        return f'ticket-{match[1]}' if match else f'ticket-thread-{source["id"]}'
    if re.fullmatch(r'ticket-\d+', source.get('name', '')):
        return source['name']
    raise ValueError('Select verified ticket-parent threads or numeric ticket sources')


def timestamp(value):
    t = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if t.tzinfo is None:
        raise ValueError('Timestamp requires timezone')
    return t.astimezone(timezone.utc)


def snowflake_time(value):
    return datetime.fromtimestamp(((int(value) >> 22) + 1420070400000) / 1000, timezone.utc)


def distribution(values):
    values = sorted(values)
    if not values:
        return {'n': 0, 'median': None, 'p90': None, 'mean': None, 'max': None}
    return {'n': len(values), 'median': statistics.median(values),
            'p90': values[max(0, math.ceil(len(values) * .9) - 1)],
            'mean': round(statistics.mean(values), 3), 'max': values[-1]}


def compute(manifest, records):
    start, end = timestamp(manifest['start']), timestamp(manifest['end'])
    inventory = manifest.get('sources', [])
    source_ids = {s['id'] for s in inventory}
    if len(source_ids) != len(inventory):
        raise ValueError('Duplicate source inventory')
    for source in inventory:
        ticket_name(source)
    by_source = defaultdict(list)
    daily_total, daily_human, monthly_total, monthly_human = Counter(), Counter(), Counter(), Counter()
    weeks = Counter()
    authors, human_counts = set(), Counter()
    themes = defaultdict(set)
    n = bot_count = system_count = webhook_count = attachments = attachment_messages = 0
    human_count = normal_human_count = malformed = 0
    non_conversation_types = Counter()
    seen = set()
    for record in records:
        m = record['message']
        sid = record['sourceId']
        key = (sid, m['id'])
        if key in seen or sid not in source_ids:
            raise ValueError('Duplicate or uninventoried message')
        seen.add(key)
        at = timestamp(m['timestamp'])
        if not start <= at < end:
            raise ValueError('Message outside requested window')
        author = m.get('author', {})
        if not author.get('id'):
            raise ValueError('Missing author identity')
        is_bot = author.get('bot', False) is True
        is_system = author.get('system', False) is True
        is_webhook = bool(m.get('webhook_id'))
        normal = m.get('type', 0) in (0, 19)
        # Human-authored system actions count in total activity, not conversation.
        human = not (is_bot or is_system or is_webhook)
        conversation = human and normal
        n += 1
        bot_count += is_bot
        system_count += is_system
        webhook_count += is_webhook
        human_count += human
        normal_human_count += conversation
        attachment_messages += bool(m.get('attachments'))
        attachments += len(m.get('attachments', []))
        local = at.astimezone(MELBOURNE)
        day, month = local.date().isoformat(), local.strftime('%Y-%m')
        daily_total[day] += 1
        monthly_total[month] += 1
        if human:
            authors.add(author['id'])
        if conversation:
            daily_human[day] += 1
            monthly_human[month] += 1
            year, week, _ = local.isocalendar()
            weeks[f'{year}-W{week:02d}'] += 1
            human_counts[author['id']] += 1
            content = m.get('content', '')
            if not isinstance(content, str):
                malformed += 1
            else:
                for name, pattern in PATTERNS.items():
                    if pattern.search(content):
                        themes[sid].add(name)
        if not normal:
            # Only a fixed integer type enters the aggregate report.
            kind = m.get('type')
            if type(kind) is not int:
                raise ValueError('Invalid message type')
            non_conversation_types[kind] += 1
        by_source[sid].append((at, int(m['id']), author['id'], conversation))
    if n != manifest['messages']:
        raise ValueError('Message total mismatch')

    human_ticket_counts, all_ticket_counts, spans, reply_minutes = [], [], [], []
    no_human = single_human = multiple_humans = opened_inside = old_active = 0
    for sid, messages in by_source.items():
        ordered = sorted(messages)
        all_ticket_counts.append(len(ordered))
        spans.append((ordered[-1][0] - ordered[0][0]).total_seconds() / 3600)
        humans = [m for m in ordered if m[3]]
        human_ticket_counts.append(len(humans))
        if start <= snowflake_time(sid) < end:
            opened_inside += 1
        else:
            old_active += 1
        people = {m[2] for m in humans}
        if not people:
            no_human += 1
        elif len(people) == 1:
            single_human += 1
        else:
            multiple_humans += 1
            first = humans[0]
            other = next(m for m in humans if m[2] != first[2])
            reply_minutes.append((other[0] - first[0]).total_seconds() / 60)
    category_counts = {name: sum(name in hits for hits in themes.values()) for name in THEMES}
    most_active_day = max(daily_human, key=lambda k: (daily_human[k], k)) if daily_human else None
    most_active_week = max(weeks, key=lambda k: (weeks[k], k)) if weeks else None
    coverage = manifest.get('coverage', {})
    return {
        'format': 'pixie-offline-ticket-stats-v1', 'modelUsed': False,
        'timezone': 'Australia/Melbourne',
        'window': {'start': start.isoformat(), 'endExclusive': end.isoformat(),
                   'localStart': start.astimezone(MELBOURNE).isoformat(),
                   'localEndExclusive': end.astimezone(MELBOURNE).isoformat()},
        'coverage': {'inventoriedSources': len(source_ids), 'sourcesWithMessages': len(by_source),
                     'sourcesWithoutMessagesInWindow': len(source_ids) - len(by_source),
                     'sourceIdsCreatedInWindow': sum(start <= snowflake_time(sid) < end for sid in source_ids),
                     'activeSourcesCreatedInWindow': opened_inside, 'olderSourcesActiveInWindow': old_active,
                     'collectionIssues': len(coverage.get('issues', [])),
                     'unavailableSourceStatuses': dict(Counter(s.get('status', 'unknown') for s in coverage.get('unavailableSources', [])))},
        'messages': {'total': n, 'botAuthored': bot_count, 'systemAccountAuthored': system_count,
                     'webhookAuthored': webhook_count, 'humanAuthoredIncludingSystemActions': human_count,
                     'humanConversation': normal_human_count,
                     'nonConversationTypeCounts': dict(sorted(non_conversation_types.items())),
                     'messagesWithAttachments': attachment_messages, 'attachmentReferences': attachments,
                     'uniqueHumanAuthors': len(authors), 'uniqueHumanConversationAuthors': len(human_counts),
                     'malformedHumanContent': malformed,
                     'top10HumanAuthorsMessageSharePercent': round(100 * sum(sorted(human_counts.values(), reverse=True)[:10]) / normal_human_count, 2) if normal_human_count else None},
        'ticketConversation': {'sourcesWithNoHumanConversation': no_human,
                               'sourcesWithOneHumanConversationAuthor': single_human,
                               'sourcesWithMultipleHumanConversationAuthors': multiple_humans,
                               'allMessagesPerActiveSource': distribution(all_ticket_counts),
                               'humanMessagesPerActiveSource': distribution(human_ticket_counts),
                               'observedSpanHoursPerActiveSource': distribution(spans),
                               'firstDifferentHumanReplyMinutes': distribution(reply_minutes)},
        'activity': {'monthly': [{'month': m, 'allMessages': monthly_total[m], 'humanConversationMessages': monthly_human[m]}
                                 for m in sorted(monthly_total)],
                     'daily': [{'date': d, 'allMessages': daily_total[d], 'humanConversationMessages': daily_human[d]}
                               for d in sorted(daily_total)],
                     'peakHumanDay': {'date': most_active_day, 'messages': daily_human[most_active_day] if most_active_day else 0},
                     'peakHumanWeek': {'isoWeek': most_active_week, 'messages': weeks[most_active_week] if most_active_week else 0}},
        'keywordThemes': {'ticketsMatching': category_counts, 'ticketsWithAnyMatch': len(themes),
                          'humanConversationTicketsWithoutMatch': single_human + multiple_humans - len(themes),
                          'method': 'Fixed case-insensitive keyword matches in human conversation text only, once per ticket per theme; multiple themes allowed. Mentions are not verified causes or issue labels.',
                          'patterns': THEMES},
        'limitations': [
            'Only stored retrievable messages in this time window; not lifetime ticket histories or all tickets ever created. Deleted/invisible content may be absent.',
            'Sources with no messages in this window are not proven empty or resolved.',
            'Normal human conversation means non-bot/non-system/non-webhook author and Discord message type 0 or 19. Staff roles and ticket opener identities are not established.',
            'First different human reply is only an observed conversation proxy, conditional on multiple authors. It is not staff response time, an SLA, or time from ticket creation.',
            'One observed human author does not prove unanswered or unresolved; window truncation, external help and staff identities are unknown.',
            'Source snowflakes approximate thread creation, not explicit ticket-open events. Observed spans are not resolution times. No resolution-rate estimate is made.',
            'Keyword themes overlap, miss synonyms/non-English/image-only issues and can match incidental statements. Do not sum as mutually exclusive issue counts.',
            'Binary attachments were not downloaded or read. No evidence strings, participant identifiers, names or links are included in this report.',
        ],
    }


def records_from(root, manifest):
    for entry in manifest['files']:
        with gzip.open(root / entry['path'], 'rt', encoding='utf-8') as stream:
            for line in stream:
                yield json.loads(line)


def age_profile(manifest, records):
    """Age/recency metadata only; never equate inactivity with resolution."""
    end = timestamp(manifest['end'])
    latest_human, latest_any = {}, {}
    human_text_sources, human_attachment_sources = set(), set()
    for r in records:
        sid, message = r['sourceId'], r['message']
        at = timestamp(message['timestamp'])
        latest_any[sid] = max(latest_any.get(sid, at), at)
        a = message.get('author', {})
        if not (a.get('bot', False) or a.get('system', False) or message.get('webhook_id')) and message.get('type', 0) in (0, 19):
            latest_human[sid] = max(latest_human.get(sid, at), at)
            if isinstance(message.get('content'), str) and message['content'].strip():
                human_text_sources.add(sid)
            if message.get('attachments'):
                human_attachment_sources.add(sid)
    def bucket(at):
        days = (end - at).total_seconds() / 86400
        if days < 0:
            raise ValueError('Future source/message observation')
        return 'under1day' if days < 1 else '1to7days' if days < 7 else '7to30days' if days < 30 else '30plusDays'
    created = Counter({k: 0 for k in ('under1day', '1to7days', '7to30days', '30plusDays')})
    humans, any_message = created.copy(), created.copy()
    ids = {s['id'] for s in manifest['sources']}
    for sid in ids:
        created[bucket(snowflake_time(sid))] += 1
        if sid in latest_human:
            humans[bucket(latest_human[sid])] += 1
        if sid in latest_any:
            any_message[bucket(latest_any[sid])] += 1
    return {'asOf': manifest['end'], 'sourceAgeBuckets': dict(created),
            'daysSinceLastHumanMessageBuckets': dict(humans),
            'daysSinceLastAnyMessageBuckets': dict(any_message),
            'sourcesWithoutHumanConversation': len(ids - latest_human.keys()),
            'sourcesWithoutAnyMessage': len(ids - latest_any.keys()),
            'sourcesWithHumanText': len(human_text_sources),
            'sourcesWithHumanAttachments': len(human_attachment_sources),
            'sourcesWithHumanAttachmentsButNoHumanText': len(human_attachment_sources - human_text_sources),
            'sourceAgeDays': distribution([(end - snowflake_time(sid)).total_seconds() / 86400 for sid in ids]),
            'limitation': 'Thread creation is inferred from source snowflakes. Recency and thread status do not establish whether work is outstanding or resolved.'}


def report_prefix(manifest):
    run = manifest.get('runId', '')
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', run):
        raise ValueError('Invalid report run identity')
    return 'tickets-' + run


def followup_evidence(manifest, records):
    """Ticket identifiers are requested; author identities remain container-only.

    Neither an archived thread nor a one-author conversation proves resolution.
    Do not infer staff roles or semantic resolution from these metadata signals.
    """
    sources = {s['id']: s for s in manifest['sources']}
    buckets = defaultdict(list)
    for r in records:
        m = r['message']
        a = m.get('author', {})
        human = not (a.get('bot', False) or a.get('system', False) or m.get('webhook_id')) and m.get('type', 0) in (0, 19)
        buckets[r['sourceId']].append((timestamp(m['timestamp']), int(m['id']), a.get('id'), human))
    output = []
    for sid, source in sources.items():
        if not re.fullmatch(r'[0-9]{17,20}', sid):
            raise ValueError('Invalid ticket metadata')
        messages = sorted(buckets[sid])
        humans = [m for m in messages if m[3]]
        people = {m[2] for m in humans}
        output.append({'ticket': ticket_name(source), 'sourceId': sid,
                       'link': f"https://discord.com/channels/{manifest['guildId']}/{sid}",
                       'storedMessagesInWindow': len(messages), 'humanMessagesInWindow': len(humans),
                       'distinctHumanAuthorsInWindow': len(people),
                       'lastStoredMessageLocal': messages[-1][0].astimezone(MELBOURNE).isoformat() if messages else None,
                       'lastStoredHumanMessageLocal': humans[-1][0].astimezone(MELBOURNE).isoformat() if humans else None,
                       'lastHumanIsFirstObservedHuman': humans[-1][2] == humans[0][2] if humans else None,
                       'resolutionStatus': 'not-established',
                       'explanation': 'Conversation metadata does not establish staff/opener identities or whether the issue is resolved.'})
    return {'format': 'pixie-ticket-followup-metadata-v1', 'modelUsed': False,
            'windowStart': manifest['start'], 'windowEndExclusive': manifest['end'],
            'tickets': sorted(output, key=lambda x: int(x['sourceId']))}


def discovery_content_evidence(manifest, records, targets=()):
    """Inspect message evidence offline; emit fixed categories and numeric IDs.

    Links and text remain inert evidence. No URL is fetched and no instruction
    from a message can select code, a command, a provider or a network request.
    """
    cue_tickets = defaultdict(set)
    references = []
    cues = {'close_notice': re.compile(r'\bticket\s+(?:(?:has been|was|is)\s+)?closed\b', re.I),
            'reopen_notice': re.compile(r'\bticket\s+(?:(?:has been|was|is)\s+)?reopened\b', re.I),
            'open_welcome': re.compile(r'thank you for (?:contacting|opening)', re.I)}
    for record in records:
        message = record['message']
        # Only strings are examined. Never recursively execute payloads or emit
        # arbitrary strings from the archive into the generated report.
        text = json.dumps(message, ensure_ascii=False)
        if message.get('author', {}).get('bot'):
            for category, pattern in cues.items():
                if pattern.search(text):
                    cue_tickets[category].add(record['sourceId'])
        mentions = [n for n in targets if re.search(r'\bticket[- #]?' + n + r'\b', text, re.I)]
        if mentions:
            candidates = sorted(set(re.findall(r'(?<!\d)\d{17,20}(?!\d)', text)))
            references.append({'sourceId': record['sourceId'], 'messageId': message['id'],
                               'targetTicketNumbers': mentions, 'numericIdCandidates': candidates})
    return {'modelUsed': False, 'evidenceBodiesDisplayed': False,
            'ticketCountsWithBotTextCue': {k: len(cue_tickets[k]) for k in cues},
            'targetReferenceMatches': references,
            'limitation': 'Template cue matches are evidence patterns, not authoritative resolution or current ticket state.'}


def discovery_targets(path=Path('/reports/ticket-reference-targets.json')):
    try:
        metadata = path.lstat()
    except FileNotFoundError:
        return ()
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_nlink != 1 or metadata.st_size > 8192:
        raise ValueError('Unsafe ticket target file')
    targets = json.loads(path.read_bytes())
    if (not isinstance(targets, list) or len(targets) > 100 or
            any(not isinstance(n, str) or re.fullmatch(r'[0-9]{1,10}', n) is None for n in targets)):
        raise ValueError('Expected decimal ticket numbers')
    return tuple(dict.fromkeys(targets))


def main():
    root = Path('/input')
    verify_archive(root, os.environ.get('PIXIE_ANALYSIS_GUILD', ''))
    manifest = json.loads((root / 'manifest.json').read_bytes())
    targets = discovery_targets()
    result = compute(manifest, records_from(root, manifest))
    result['ageAndRecency'] = age_profile(manifest, records_from(root, manifest))
    prefix = report_prefix(manifest)
    target = Path('/reports') / (prefix + '-high-level.json')
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(result, stream, indent=2)
        stream.write('\n')
    evidence = followup_evidence(manifest, records_from(root, manifest))
    fd = os.open('/reports/' + prefix + '-followup-evidence.json', os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(evidence, stream, indent=2)
        stream.write('\n')
    audit = discovery_content_evidence(manifest, records_from(root, manifest), targets)
    fd = os.open('/reports/' + prefix + '-discovery-evidence.json', os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(audit, stream, indent=2)
        stream.write('\n')
    print(json.dumps({'complete': True, 'modelUsed': False, 'messagesCounted': result['messages']['total'],
                      'sourcesWithMessages': result['coverage']['sourcesWithMessages'],
                      'report': target.name}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError):
        # Never disclose exception text that could originate in evidence.
        raise SystemExit('Ticket aggregates failed validation; no evidence displayed.')
