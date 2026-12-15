"""Synthetic-only scoped corpus, integrity, deduplication and boundary tests."""
import gzip
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import archive
import host
from corpus_scan import scan
from test_isolation import fixture, csv_fixture


class InputSetTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name).resolve()
        self.root = self.home/'set'; self.root.mkdir()
        self.master = {'format': 'pixie-analysis-set-v1', 'applicationId': host.APPLICATION,
                       'guildId': host.GUILDS['pixie'], 'inputs': [], 'humanOverrides': []}
        for n in (1, 2):
            child = self.root/f'input-{n:03d}'; m = fixture(child)
            shard = child/m['files'][0]['path']
            record = json.loads(gzip.decompress(shard.read_bytes()))
            record['fetchedAt'] = f'2026-11-0{n}T00:00:00Z'
            record['message'].update(timestamp='2026-03-17T00:00:00Z', author={'id':'1483585682621337829','bot':False}, content=f'SYNTHETIC PRIVATE {n}')
            # Match the synthetic source/message timestamp exactly.
            record['message']['id'] = str(((1773705600000-1420070400000)<<22)+1)
            raw = (json.dumps(record)+'\n').encode(); blob = gzip.compress(raw); shard.write_bytes(blob)
            e = m['files'][0]; e.update(compressedBytes=len(blob),uncompressedBytes=len(raw),sha256=hashlib.sha256(blob).hexdigest(),uncompressedSha256=hashlib.sha256(raw).hexdigest())
            m.update(compressedBytes=len(blob),uncompressedBytes=len(raw))
            (child/'manifest.json').write_text(json.dumps(m))
            self.master['inputs'].append({'directory':child.name,'kind':'historical-tickets' if n==1 else 'active-tickets'})
        csv_fixture(self.root/'input-003')
        self.master['inputs'].append({'directory':'input-003','kind':'public-csv'})
        self.write()

    def write(self):
        (self.root/'manifest.json').write_text(json.dumps(self.master))

    def test_all_inputs_validate_and_scan_deduplicates_without_disclosing_evidence(self):
        host.validate_archive(self.root,'pixie')
        self.assertEqual(archive.verify_archive(self.root,host.GUILDS['pixie'])['inputs'],3)
        out=self.home/'reports';out.mkdir()
        result=scan(self.root,out)
        self.assertEqual(result['allRowsScanned'],4)
        self.assertEqual(result['uniqueMessages'],3)
        self.assertEqual(result['overlapOccurrences'],1)
        self.assertEqual(result['differentTextObservations'],1)
        self.assertNotIn('SYNTHETIC PRIVATE',json.dumps(result))
        with sqlite3.connect(out/result['index']) as db:
            self.assertEqual(db.execute("SELECT text FROM records WHERE kind='active-tickets'").fetchone()[0],'SYNTHETIC PRIVATE 2')
            self.assertGreater(db.execute('SELECT count(*) FROM variants').fetchone()[0],0)
        with self.assertRaises(ValueError):scan(self.root,out)

    def test_index_identity_changes_when_child_archive_changes(self):
        out=self.home/'reports';out.mkdir()
        first=scan(self.root,out)
        child=self.root/'input-002';mp=child/'manifest.json';m=json.loads(mp.read_text())
        m['exportedAt']='2026-11-03T00:00:00Z';mp.write_text(json.dumps(m))
        second=scan(self.root,out)
        self.assertNotEqual(first['index'],second['index'])
        self.assertEqual(first['uniqueMessages'],second['uniqueMessages'])

    def test_scope_extras_traversal_nested_sets_and_wrong_kind_refused(self):
        for bad in ['../escape','/outside','input-001/child']:
            old=self.master['inputs'][0]['directory'];self.master['inputs'][0]['directory']=bad;self.write()
            with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')
            self.master['inputs'][0]['directory']=old;self.write()
        with self.assertRaises(ValueError):host.validate_archive(self.root,'test')
        (self.root/'secret').write_text('synthetic')
        with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')
        (self.root/'secret').unlink()
        self.master['inputs'][0]['kind']='public-csv';self.write()
        with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')

    def test_corrupt_child_or_unlisted_secret_blocks_validation(self):
        p=self.root/'input-001'/'bot-token';p.write_text('SYNTHETIC NOT A TOKEN')
        with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')
        with self.assertRaises(ValueError):archive.verify_archive(self.root,host.GUILDS['pixie'])

    def test_nested_sets_duplicate_members_and_symlinked_children_are_refused(self):
        child=self.root/'input-001';meta=child/'manifest.json';original=meta.read_bytes()
        meta.write_text(json.dumps(self.master))
        with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')
        with self.assertRaises(ValueError):archive.verify_archive(self.root,host.GUILDS['pixie'])
        meta.write_bytes(original)
        self.master['inputs'].append(dict(self.master['inputs'][0]));self.write()
        with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')
        self.master['inputs'].pop();self.write()
        outside=self.home/'outside-member';child.rename(outside);child.symlink_to(outside,target_is_directory=True)
        with self.assertRaises(ValueError):host.validate_archive(self.root,'pixie')
        with self.assertRaises(ValueError):archive.verify_archive(self.root,host.GUILDS['pixie'])

    def test_local_scan_never_invokes_model_or_broker_and_requires_disabled_transfer(self):
        settings=self.home/'settings.json'
        data={'profile':'pixie','input':str(self.root),'reports':str(self.home/'Library/Application Support/Pixie Reader/isolated-analysis/pixie/reports'),'allowModelTransfer':False}
        settings.write_text(json.dumps(data));calls=[]
        with patch.object(host.Path,'home',return_value=self.home),patch.object(host,'docker_binary',return_value='docker'),patch.object(host,'local_context',return_value='desktop-linux'),patch.object(host.subprocess,'run',side_effect=lambda args,**kw:calls.append(args)):
            self.assertEqual(host.main(['--settings',str(settings),'corpus-scan']),0)
            self.assertEqual(calls[-1][-5:],['run','--rm','-T','--no-deps','corpus'])
            self.assertFalse(any('codex' in c or 'up' in c for c in calls))
            data['allowModelTransfer']=True;settings.write_text(json.dumps(data))
            with self.assertRaises(ValueError):host.main(['--settings',str(settings),'corpus-scan'])


if __name__=='__main__':unittest.main()
