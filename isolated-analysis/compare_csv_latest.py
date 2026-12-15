"""Emit only identity, timestamp, row count and SHA-256 for a CSV's latest row."""
import csv
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
import re
import sys

from archive import verify_archive

GUILD = '1483585682621337825'
MAX_BYTES = 128 * 1024 * 1024
MAX_FIELD = 64 * 1024 * 1024


def key(value):
    return re.sub(r'[^a-z0-9]', '', value.casefold())


def parse_time(value):
    text = value.strip()
    if text.endswith('Z'):
        text = text[:-1] + '+00:00'
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        raise ValueError('timezone-required')
    return parsed.astimezone(timezone.utc)


def inspect_latest(root='/input'):
    root = Path(root)
    bundle = verify_archive(root, GUILD)
    if bundle.get('format') != 'csv-latest-check':
        raise ValueError('wrong-format')
    manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
    path = root / 'messages.csv'
    if path.stat().st_size > MAX_BYTES:
        raise ValueError('csv-too-large')
    csv.field_size_limit(MAX_FIELD)
    digest_file = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(65536), b''):
            digest_file.update(block)
    if digest_file.hexdigest() != manifest['sha256']:
        raise ValueError('csv-integrity-mismatch')

    latest = None
    rows = 0
    with path.open('r', encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream)
        if not reader.fieldnames:
            raise ValueError('header-required')
        fields = {key(name): name for name in reader.fieldnames if name is not None}
        id_field = next((fields[k] for k in ('id', 'messageid') if k in fields), None)
        time_field = next((fields[k] for k in ('timestamp', 'createdat', 'created') if k in fields), None)
        content_field = next((fields[k] for k in ('content', 'messagecontent', 'text') if k in fields), None)
        if not id_field or not time_field or not content_field:
            raise ValueError('required-columns-missing')
        for row in reader:
            if None in row or any(v is None for v in row.values()):
                raise ValueError('malformed-row')
            message_id = row[id_field].strip()
            if not re.fullmatch(r'[1-9][0-9]{16,19}', message_id):
                raise ValueError('invalid-id')
            timestamp = parse_time(row[time_field])
            snowflake_ms = (int(message_id) >> 22) + 1420070400000
            if abs(timestamp.timestamp() * 1000 - snowflake_ms) > 5000:
                raise ValueError('timestamp-id-mismatch')
            content = row[content_field]
            if not isinstance(content, str):
                raise ValueError('invalid-content-field')
            rows += 1
            candidate = (timestamp, int(message_id), message_id, content)
            if latest is None or candidate[:2] > latest[:2]:
                latest = candidate
    if latest is None:
        raise ValueError('no-message-rows')
    timestamp, _, message_id, content = latest
    return {
        'status': 'complete', 'sourceId': manifest['sourceId'], 'messageId': message_id,
        'timestamp': timestamp.isoformat().replace('+00:00', 'Z'), 'rowsChecked': rows,
        'contentUtf8Bytes': len(content.encode('utf-8')),
        'contentSha256': hashlib.sha256(content.encode('utf-8')).hexdigest(),
        'messageBodyOutput': False,
    }


def compare_latest(root, live_channel_id, live_message_id, live_timestamp, live_sha256):
    exported = inspect_latest(root)
    live_time = parse_time(live_timestamp)
    exported_time = parse_time(exported['timestamp'])
    id_matches = exported['messageId'] == live_message_id
    time_matches = exported_time == live_time
    content_matches = exported['contentSha256'] == live_sha256
    channel_matches = exported['sourceId'] == live_channel_id
    return {
        'status': 'match' if channel_matches and id_matches and time_matches and content_matches else 'different',
        'sourceId': exported['sourceId'], 'rowsChecked': exported['rowsChecked'],
        'exportLatestMessageId': exported['messageId'], 'exportLatestTimestamp': exported['timestamp'],
        'liveLatestMessageId': live_message_id, 'liveLatestTimestamp': live_time.isoformat().replace('+00:00', 'Z'),
        'channelMatches': channel_matches, 'messageIdMatches': id_matches, 'timestampMatches': time_matches,
        'contentMatches': content_matches, 'messageBodyOutput': False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live-channel-id', required=True)
    parser.add_argument('--live-message-id', required=True)
    parser.add_argument('--live-timestamp', required=True)
    parser.add_argument('--live-sha256', required=True)
    args = parser.parse_args()
    try:
        if (not re.fullmatch(r'[1-9][0-9]{16,19}', args.live_channel_id) or
                not re.fullmatch(r'[1-9][0-9]{16,19}', args.live_message_id) or
                not re.fullmatch(r'[0-9a-f]{64}', args.live_sha256)):
            raise ValueError('invalid-live-metadata')
        result = compare_latest('/input', args.live_channel_id, args.live_message_id, args.live_timestamp, args.live_sha256)
        print(json.dumps(result, sort_keys=True))
        return 0
    except (OSError, UnicodeError, csv.Error, ValueError, KeyError, TypeError):
        print(json.dumps({'status': 'refused', 'code': 'CSV_FORMAT_OR_INTEGRITY', 'messageBodyOutput': False}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
