"""Validate untrusted archive bytes inside the container, without printing them."""
import gzip
import hashlib
import json
from pathlib import Path
import re

APPLICATION = '1561958581408899144'
GUILDS = {'1483585682621337825', '1480800659451154554'}


def verify_archive(root, guild):
    root = Path(root)
    manifest_file = root / 'manifest.json'
    if manifest_file.is_symlink() or manifest_file.stat().st_size > 4 * 1024 * 1024:
        raise ValueError('Unsafe manifest')
    manifest = json.loads(manifest_file.read_bytes())
    if not isinstance(manifest, dict) or not isinstance(manifest.get('coverage'), dict):
        raise ValueError('Invalid manifest shape')
    if (guild not in GUILDS or manifest.get('applicationId') != APPLICATION or
            manifest.get('guildId') != guild or manifest.get('status') != 'complete' or
            manifest.get('coverage', {}).get('status') != 'complete' or manifest.get('format') != 'jsonl.gz'):
        raise ValueError('Wrong archive scope or incomplete coverage')
    files = manifest['files']
    if not isinstance(files, list) or len(files) > 100000:
        raise ValueError('Invalid shard inventory')
    expected = {'manifest.json'}
    total = compressed_total = raw_total = 0
    seen = set()
    for field in ('messages', 'uncompressedBytes', 'compressedBytes'):
        if type(manifest.get(field)) is not int or manifest[field] < 0:
            raise ValueError('Invalid archive total')
    for entry in files:
        if not isinstance(entry, dict):
            raise ValueError('Invalid shard entry')
        for field in ('messages', 'uncompressedBytes', 'compressedBytes'):
            if type(entry.get(field)) is not int or entry[field] <= 0:
                raise ValueError('Invalid shard count or size')
        name = entry['path']
        if (not re.fullmatch(r'[0-9]{17,20}/[0-9]{4}-[0-9]{2}\.jsonl\.gz', name) or
                name in expected or name.split('/')[0] != entry['sourceId']):
            raise ValueError('Unsafe or duplicate shard path')
        expected.add(name)
        path = root / name
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
            raise ValueError('Unsafe archive file')
        compressed = hashlib.sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(65536), b''):
                compressed.update(chunk)
        if compressed.hexdigest() != entry['sha256'] or path.stat().st_size != entry['compressedBytes']:
            raise ValueError('Compressed integrity mismatch')
        raw = hashlib.sha256()
        count = size = 0
        with gzip.open(path, 'rb') as stream:
            while True:
                line = stream.readline(16 * 1024 * 1024 + 1)
                if not line:
                    break
                if len(line) > 16 * 1024 * 1024 or not line.endswith(b'\n'):
                    raise ValueError('Invalid or oversized JSONL record')
                raw.update(line)
                size += len(line)
                if size > entry['uncompressedBytes']:
                    raise ValueError('Expanded size exceeds manifest')
                record = json.loads(line)
                if not isinstance(record, dict) or not isinstance(record.get('message'), dict):
                    raise ValueError('Invalid record shape')
                if (record.get('guildId') != guild or record.get('sourceId') != entry['sourceId'] or
                        record.get('rawMessagePreserved') is not True):
                    raise ValueError('Record scope or fidelity mismatch')
                message_id = record['message']['id']
                if not isinstance(message_id, str) or not re.fullmatch(r'[0-9]{17,20}', message_id):
                    raise ValueError('Invalid message identity')
                key = (guild, entry['sourceId'], message_id)
                if key in seen:
                    raise ValueError('Duplicate message identity')
                seen.add(key)
                count += 1
        if raw.hexdigest() != entry['uncompressedSha256'] or count != entry['messages'] or size != entry['uncompressedBytes']:
            raise ValueError('Expanded integrity mismatch')
        total += count
        raw_total += size
        compressed_total += path.stat().st_size
    for item in root.rglob('*'):
        if item.is_symlink() or (item.is_file() and item.relative_to(root).as_posix() not in expected):
            raise ValueError('Unexpected archive file')
    if (total != manifest['messages'] or raw_total != manifest['uncompressedBytes'] or
            compressed_total != manifest['compressedBytes']):
        raise ValueError('Archive totals mismatch')
    return {'files': len(files), 'messages': total}
