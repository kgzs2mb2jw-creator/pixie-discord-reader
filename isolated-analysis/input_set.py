"""Strict metadata-only envelope for a bounded set of existing Pixie archives."""
import json
from pathlib import Path
import re
import stat
from x_archive import FORMAT as X_FORMAT

FORMAT = 'pixie-analysis-set-v1'


def members(root, manifest, application, guild):
    root = Path(root)
    if (set(manifest) != {'format', 'applicationId', 'guildId', 'inputs', 'humanOverrides'} or
            manifest.get('format') != FORMAT or manifest.get('applicationId') != application or
            manifest.get('guildId') != guild or not isinstance(manifest.get('inputs'), list) or
            not 1 <= len(manifest['inputs']) <= 16):
        raise ValueError('Invalid scoped analysis set')
    names = set()
    result = []
    for entry in manifest['inputs']:
        if (set(entry) != {'directory', 'kind'} or
                not re.fullmatch(r'input-[0-9]{3}', str(entry.get('directory', ''))) or
                entry['kind'] not in ('public-csv', 'public-pack', 'historical-tickets', 'active-tickets', 'dormant-tickets', 'renamed-tickets', 'public-x-csv') or
                entry['directory'] in names):
            raise ValueError('Invalid analysis set member')
        names.add(entry['directory'])
        child = root / entry['directory']
        if child.is_symlink() or not child.is_dir():
            raise ValueError('Unsafe analysis set member')
        meta = child / 'manifest.json'
        if meta.is_symlink() or not meta.is_file() or meta.stat().st_nlink != 1 or meta.stat().st_size > 4 * 1024 * 1024:
            raise ValueError('Unsafe child manifest')
        data = json.loads(meta.read_bytes())
        expected = (X_FORMAT if entry['kind'] == 'public-x-csv' else
                    'csv-latest-check' if entry['kind'] == 'public-csv' else 'jsonl.gz')
        if data.get('format') != expected:
            raise ValueError('Nested sets or mismatched member formats refused')
        if entry['kind'] == 'public-csv' and data.get('sourceId') not in ('1483585685888962625', '1484049827791769730'):
            raise ValueError('Unexpected public CSV source')
        result.append((entry, child))
    if {p.name for p in root.iterdir()} != names | {'manifest.json'}:
        raise ValueError('Unlisted analysis set files')
    info = (root / 'manifest.json').lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('Unsafe analysis set manifest')
    overrides = manifest['humanOverrides']
    if not isinstance(overrides, list) or len(overrides) > 1000:
        raise ValueError('Invalid human overrides')
    for item in overrides:
        if (set(item) != {'sourceId', 'ticketNumber', 'resolution', 'confirmedDate'} or
                not re.fullmatch(r'[0-9]{17,20}', str(item.get('sourceId', ''))) or
                type(item.get('ticketNumber')) is not int or item['ticketNumber'] < 1 or
                item.get('resolution') != 'resolved' or
                not re.fullmatch(r'20[0-9]{2}-[0-9]{2}-[0-9]{2}', str(item.get('confirmedDate', '')))):
            raise ValueError('Invalid scoped human correction')
    return result
