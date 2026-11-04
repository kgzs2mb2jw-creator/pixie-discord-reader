import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { csv, exportBundle } from '../src/output.mjs';
import { Store } from '../src/store.mjs';
import { normalize } from '../src/records.mjs';
import { GUILD, START, msg, temp } from './fixtures.mjs';

test('each formula trigger character is prefixed with a single quote', () => {
  for (const c of ['=', '+', '-', '@', '\t', '\r']) assert.equal(csv(`${c}SUM(A1)`), `"'${c}SUM(A1)"`);
  assert.equal(csv('=1+1'), `"'=1+1"`); assert.equal(csv('@cmd'), `"'@cmd"`);
});
test('leading whitespace before formulas is protected; ordinary text and quote are unchanged', () => {
  assert.equal(csv(' =1+1'), '"\' =1+1"');
  assert.equal(csv("'=1"), `"'=1"`);
  assert.equal(csv('hello = world'), '"hello = world"');
  assert.equal(csv('1521656278370357279'), '"1521656278370357279"');
  assert.equal(csv(''), '""'); assert.equal(csv(undefined), '""');
});
test('RFC 4180 escaping kept for quotes, commas and newlines (with and without prefix)', () => {
  assert.equal(csv('a "b", c\nd'), '"a ""b"", c\nd"');
  assert.equal(csv('=HYPERLINK("x","y")'), `"'=HYPERLINK(""x"",""y"")"`);
  assert.equal(csv('-a,b\r\nc'), `"'-a,b\r\nc"`);
});
test('raw opt-out leaves triggers untouched but still quotes', () => {
  for (const c of ['=', '+', '-', '@', '\t', '\r']) assert.equal(csv(`${c}x`, { raw: true }), `"${c}x"`);
  assert.equal(csv('="a"', { raw: true }), '"=""a"""');
});
test('export: default neutralises Content and Author, --raw-csv exports exact text', t => {
  const dir = temp(t); const store = new Store(dir, { minFreeBytes: 0 }); t.after(() => store.close());
  const m = msg(1); m.content = '=cmd|"/c calc"!A1, "x"'; m.author.username = '+evil';
  store.transaction(() => store.putRecords([normalize(m, { id: '100', name: 'general' }, GUILD)]));
  const range = { guild: GUILD, start: START - 1000, end: START + 1e6 };
  const safe = exportBundle(store, { ...range, destination: join(dir, 'exports', 'safe.csv'), format: 'csv' });
  const raw = exportBundle(store, { ...range, destination: join(dir, 'exports', 'raw.csv'), format: 'csv', rawCsv: true });
  const s = readFileSync(safe.output, 'utf8'), r = readFileSync(raw.output, 'utf8');
  assert.ok(s.startsWith('ID,Author,Author ID,Content,Timestamp\r\n') && r.startsWith('ID,Author,Author ID,Content,Timestamp\r\n'));
  assert.ok(s.includes(`"'+evil"`) && s.includes(`"'=cmd|""/c calc""!A1, ""x"""`));
  assert.ok(r.includes('"+evil"') && r.includes('"=cmd|""/c calc""!A1, ""x"""'));
  assert.equal(safe.csvMode, 'formula-neutralised'); assert.equal(raw.csvMode, 'raw');
});
