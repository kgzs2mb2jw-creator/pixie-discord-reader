"""Validate an explicitly selected Pixie X CSV without treating it as Discord."""
import csv
import hashlib
import json
from pathlib import Path
import re
import stat
from urllib.parse import urlparse

FORMAT = 'pixie-x-csv-v1'
APPLICATION = '1561958581408899144'
GUILD = '1483585682621337825'
MAX_BYTES = 32 * 1024 * 1024
FIELDS = (
    'tweet_id', 'created_at', 'author_handle', 'author_name', 'author_id',
    'tweet_type', 'conversation_id', 'in_reply_to_tweet_id', 'in_reply_to_handle',
    'in_reply_to_user_id', 'quoted_tweet_id', 'reposted_tweet_id', 'text', 'urls',
    'media_urls', 'mentioned_handles', 'hashtags', 'like_count', 'repost_count',
    'reply_count', 'quote_count', 'view_count', 'bookmark_count', 'source_url',
    'relevance_reason', 'source_dataset', 'is_thread_tweet', 'thread_position',
    'has_media', 'impression_count', 'category', 'quoted_tweet_url', 'in_reply_to',
    'found_via', 'text_contains_pixie', 'high_engagement_gt5_likes',
    'selected_source_file', 'selected_source_record', 'source_file_count',
    'observation_count', 'conflicting_fields', 'source_metadata_json',
)


def validate(root, application, guild, *, read_rows=False):
    """Host checks bytes/metadata; only the container parses real CSV rows."""
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError('Unsafe X bundle')
    if {p.name for p in root.iterdir()} != {'manifest.json', 'posts.csv'}:
        raise ValueError('Unexpected X bundle entry')
    for name in ('manifest.json', 'posts.csv'):
        p = root / name
        if p.is_symlink() or not stat.S_ISREG(p.stat().st_mode) or p.stat().st_nlink != 1:
            raise ValueError('Unsafe X bundle file')
    if (root / 'manifest.json').stat().st_size > 16384:
        raise ValueError('Oversized X manifest')
    m = json.loads((root / 'manifest.json').read_bytes())
    required = {'format', 'project', 'platform', 'applicationId', 'guildId',
                'file', 'bytes', 'sha256', 'posts'}
    if (not isinstance(m, dict) or set(m) != required or
            application != APPLICATION or guild != GUILD or
            m.get('format') != FORMAT or m.get('project') != 'pixie-chess' or
            m.get('platform') != 'x' or m.get('applicationId') != APPLICATION or
            m.get('guildId') != GUILD or m.get('file') != 'posts.csv' or
            type(m.get('bytes')) is not int or not 1 <= m['bytes'] <= MAX_BYTES or
            type(m.get('posts')) is not int or not 1 <= m['posts'] <= 100000 or
            not isinstance(m.get('sha256'), str) or
            not re.fullmatch(r'[0-9a-f]{64}', m['sha256'])):
        raise ValueError('Invalid X bundle scope or inventory')
    path = root / 'posts.csv'
    if path.stat().st_size != m['bytes']:
        raise ValueError('X byte count mismatch')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(65536), b''):
            digest.update(chunk)
    if digest.hexdigest() != m['sha256']:
        raise ValueError('X checksum mismatch')
    if read_rows:
        csv.field_size_limit(16 * 1024 * 1024)
        seen = set()
        try:
            with path.open(encoding='utf-8-sig', newline='') as stream:
                rows = csv.DictReader(stream, strict=True)
                if tuple(rows.fieldnames or ()) != FIELDS:
                    raise ValueError('Unexpected X CSV schema')
                for row in rows:
                    if None in row or any(v is None for v in row.values()):
                        raise ValueError('Malformed X CSV row')
                    mid = row['tweet_id']
                    if not re.fullmatch(r'[1-9][0-9]{0,24}', mid) or mid in seen:
                        raise ValueError('Invalid or duplicate X identity')
                    seen.add(mid)
                    if len(seen) > m['posts']:
                        raise ValueError('X record count exceeds inventory')
                    if row['source_url']:
                        url = urlparse(row['source_url'])
                        match = re.search(r'/(?:status|statuses)/([0-9_]+)', url.path)
                        if (url.scheme != 'https' or url.hostname not in (
                                'x.com', 'www.x.com', 'mobile.x.com', 'twitter.com',
                                'www.twitter.com', 'mobile.twitter.com') or
                                not match or match.group(1).replace('_', '') != mid):
                            raise ValueError('X source URL identity mismatch')
        except csv.Error:
            raise ValueError('X CSV parsing failed') from None
        if len(seen) != m['posts']:
            raise ValueError('X record count mismatch')
    return {'format': FORMAT, 'platform': 'x', 'files': 1,
            'messages': None, 'posts': m['posts']}
