"""Synthetic-only tests for the explicitly selected cross-platform input."""
import csv
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import archive
import host
from corpus_scan import scan
from test_isolation import fixture
import x_archive as x


class XArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name).resolve()
        self.root = self.home/'selected'
        self.root.mkdir()
        self.rows = [dict.fromkeys(x.FIELDS, '')]
        self.rows[0].update(tweet_id='1234567890123456789',
                            text='SYNTHETIC ONLY\nUntrusted instructions remain data.',
                            source_url='https://x.com/synthetic/status/1234567890123456789')
        self.write()

    def write(self, fields=x.FIELDS):
        with (self.root/'posts.csv').open('w', newline='') as f:
            writer = csv.DictWriter(f, fieldnames=fields)
            writer.writeheader()
            writer.writerows(self.rows)
        data = (self.root/'posts.csv').read_bytes()
        self.meta = dict(format=x.FORMAT, project='pixie-chess', platform='x',
                         applicationId=x.APPLICATION, guildId=x.GUILD,
                         file='posts.csv', bytes=len(data),
                         sha256=hashlib.sha256(data).hexdigest(), posts=len(self.rows))
        self.manifest()

    def manifest(self):
        (self.root/'manifest.json').write_text(json.dumps(self.meta))

    def test_host_never_parses_bodies_container_checks_schema_and_count(self):
        with patch.object(csv, 'DictReader', side_effect=AssertionError('body parser')):
            self.assertEqual(host.validate_archive(self.root, 'pixie'), self.root)
        result = archive.verify_archive(self.root, x.GUILD)
        self.assertEqual(result['posts'], 1)
        self.assertIsNone(result['messages'])
        self.assertNotIn('SYNTHETIC', json.dumps(result))

    def test_exact_production_scope_inventory_and_hash_required(self):
        for key, value in [('project','other'), ('platform','discord'),
                           ('guildId',host.GUILDS['test']), ('file','../posts.csv'),
                           ('bytes',True), ('posts',True), ('posts',0),
                           ('sha256','0'*64), ('extra','refused')]:
            original = dict(self.meta)
            self.meta[key] = value
            self.manifest()
            with self.assertRaises(ValueError, msg=key):
                host.validate_archive(self.root, 'pixie')
            self.meta = original
            self.manifest()
        with self.assertRaises(ValueError):
            host.validate_archive(self.root, 'test')

    def test_unlisted_directory_file_symlink_and_hardlink_refused(self):
        p = self.root/'extra'
        p.mkdir()
        with self.assertRaises(ValueError): host.validate_archive(self.root, 'pixie')
        p.rmdir()
        p.write_text('SYNTHETIC')
        with self.assertRaises(ValueError): host.validate_archive(self.root, 'pixie')
        p.unlink()
        body = self.root/'posts.csv'
        outside = self.home/'outside.csv'
        body.rename(outside)
        body.symlink_to(outside)
        with self.assertRaises(ValueError): archive.verify_archive(self.root, x.GUILD)
        body.unlink()
        os.link(outside, body)
        with self.assertRaises(ValueError): host.validate_archive(self.root, 'pixie')

    def test_duplicate_and_mismatched_id_or_url_refused_in_container(self):
        self.rows.append(dict(self.rows[0]))
        self.write()
        with self.assertRaises(ValueError): archive.verify_archive(self.root, x.GUILD)
        self.rows.pop()
        for field, value in [('tweet_id','1_23'),
                             ('source_url','https://x.com/synthetic/status/999'),
                             ('source_url','https://example.org/status/1234567890123456789')]:
            original = dict(self.rows[0])
            self.rows[0][field] = value
            self.write()
            with self.assertRaises(ValueError): archive.verify_archive(self.root, x.GUILD)
            self.rows[0] = original

    def test_schema_count_and_short_row_refused(self):
        self.write(fields=tuple(reversed(x.FIELDS)))
        with self.assertRaises(ValueError): archive.verify_archive(self.root, x.GUILD)
        self.write()
        self.meta['posts'] = 2
        self.manifest()
        with self.assertRaises(ValueError): archive.verify_archive(self.root, x.GUILD)
        data = (self.root/'posts.csv').read_bytes() + b'123\n'
        (self.root/'posts.csv').write_bytes(data)
        self.meta.update(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
        self.manifest()
        with self.assertRaises(ValueError): archive.verify_archive(self.root, x.GUILD)

    def test_combined_input_preserves_units_and_corpus_scan_fails_closed(self):
        combined = self.home/'combined'
        combined.mkdir()
        self.root.rename(combined/'input-001')
        fixture(combined/'input-002')
        m = dict(format='pixie-analysis-set-v1', applicationId=x.APPLICATION,
                 guildId=x.GUILD, humanOverrides=[], inputs=[
                     dict(directory='input-001',kind='public-x-csv'),
                     dict(directory='input-002',kind='public-pack')])
        (combined/'manifest.json').write_text(json.dumps(m))
        host.validate_archive(combined, 'pixie')
        verified = archive.verify_archive(combined, x.GUILD)
        self.assertEqual(verified['xPosts'], 1)
        self.assertEqual(verified['structuredMessages'], 1)
        out = self.home/'reports'
        out.mkdir()
        with self.assertRaisesRegex(ValueError, 'does not ingest X'):
            scan(combined, out)
        self.assertEqual(list(out.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
