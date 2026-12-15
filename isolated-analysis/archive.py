"""Validate untrusted archive bytes inside the container, without printing them."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
from input_set import FORMAT as SET_FORMAT, members as set_members
from x_archive import FORMAT as X_FORMAT, validate as validate_x_archive

APPLICATION = '1561958581408899144'
GUILDS = {'1483585682621337825', '1480800659451154554'}


def verify_archive(root, guild):
    root = Path(root)
    manifest_file = root / 'manifest.json'
    if manifest_file.is_symlink() or manifest_file.stat().st_size > 4 * 1024 * 1024:
        raise ValueError('Unsafe manifest')
    manifest = json.loads(manifest_file.read_bytes())
    if isinstance(manifest, dict) and manifest.get('format') == SET_FORMAT:
        if guild not in GUILDS:
            raise ValueError('Wrong archive scope')
        totals = [verify_archive(child, guild) for _, child in set_members(root, manifest, APPLICATION, guild)]
        return {'format': SET_FORMAT, 'inputs': len(totals), 'files': sum(t['files'] for t in totals),
                'messages': None, 'structuredMessages': sum(t.get('messages') or 0 for t in totals),
                'xPosts': sum(t.get('posts') or 0 for t in totals)}
    if isinstance(manifest, dict) and manifest.get('format') == X_FORMAT:
        return validate_x_archive(root, APPLICATION, guild, read_rows=True)
    if isinstance(manifest, dict) and manifest.get('format') == 'csv-latest-check':
        required = {'applicationId', 'guildId', 'format', 'sourceId', 'sourceFileName', 'file', 'bytes', 'sha256'}
        if (set(manifest) != required or guild not in GUILDS or manifest.get('applicationId') != APPLICATION or
                manifest.get('guildId') != guild or manifest.get('file') != 'messages.csv' or
                not isinstance(manifest.get('sourceId'), str) or not re.fullmatch(r'[0-9]{17,20}', manifest['sourceId']) or
                type(manifest.get('bytes')) is not int or not 1 <= manifest['bytes'] <= 128 * 1024 * 1024 or
                not isinstance(manifest.get('sha256'), str) or not re.fullmatch(r'[0-9a-f]{64}', manifest['sha256'])):
            raise ValueError('Invalid CSV comparison scope')
        filename = manifest.get('sourceFileName', '')
        match = re.fullmatch(r'_{1,3}[A-Za-z0-9_-]+-([0-9]{17,20})\.csv', filename)
        if not match or match.group(1) != manifest['sourceId']:
            raise ValueError('CSV source identity mismatch')
        path = root / 'messages.csv'
        if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1 or path.stat().st_size != manifest['bytes']:
            raise ValueError('Unsafe or mismatched CSV')
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(65536), b''):
                digest.update(chunk)
        if digest.hexdigest() != manifest['sha256']:
            raise ValueError('CSV checksum mismatch')
        expected = {'manifest.json', 'messages.csv'}
        actual = set()
        for folder, dirs, files in os.walk(root, followlinks=False):
            for name in dirs:
                item = Path(folder) / name
                if item.is_symlink():
                    raise ValueError('Unexpected CSV symlink')
            for name in files:
                item = Path(folder) / name
                if item.is_symlink() or not stat.S_ISREG(item.stat().st_mode) or item.stat().st_nlink != 1:
                    raise ValueError('Unexpected CSV file type')
                actual.add(item.relative_to(root).as_posix())
        if actual != expected:
            raise ValueError('Unexpected CSV bundle entry')
        return {'files': 1, 'messages': None, 'format': 'csv-latest-check', 'sourceId': manifest['sourceId']}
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
