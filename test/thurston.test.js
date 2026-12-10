// End-to-end tests: run the real scrape.js against saved pages
// (ROSTER_HTML_FILE, DETAIL_HTML_DIR) in a throwaway DATA_DIR, so they never
// touch ./data or the county's server.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── Page builders (same markup shape as the live pages, made-up people) ──────

const person = n => ({ idnum: `Z${String(9000000 + n).padStart(7, '0')}`, last: `LAST${n}`, first: 'FIRST', middle: '' });
const many = (n, from = 1) => Array.from({ length: n }, (_, i) => person(from + i));

function rosterPage(people, released = []) {
  const cur = people.map(p => `<tr><td><a href="/Sheriff/Roster/Detail/${p.idnum}">${p.last}</a></td><td>${p.first}</td><td>${p.middle}</td></tr>`).join('');
  const rel = released.map(r => `<tr><td>${r.date}</td><td>${r.last}</td><td>${r.first}</td><td></td><td>${r.docket ?? '—'}</td></tr>`).join('');
  return `<html><body><main>
    <table id="currentTable"><thead><tr><th>Last</th><th>First</th><th>Middle</th></tr></thead><tbody>${cur}</tbody></table>
    <table id="releasedTable"><thead><tr><th>Release Date</th><th>Last</th><th>First</th><th>Middle</th><th>Docket Number</th></tr></thead><tbody>${rel}</tbody></table>
  </main></body></html>`;
}

function detailPage(charges) {
  const cards = charges.map(c => `<dl><dt>Court</dt><dd>THURSTON DISTRICT</dd><dt>Cause Number</dt><dd>26-1-001</dd>
    <dt>Charge</dt><dd>${c}</dd><dt>Bail</dt><dd>$5,000 (BONDABLE)</dd><dt>Arrest Date</dt><dd>12/01/2026</dd></dl>`).join('');
  return `<html><body><main>${cards}</main></body></html>`;
}

// ── Harness ──────────────────────────────────────────────────────────────────

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thurston-test-'));
  fs.mkdirSync(path.join(dir, 'detail'));
});

// details: { idnum: [charges] } -> writes detail pages; idnums left out have no
// page, which scrapeDetail treats as a failed fetch.
function run(people, { released = [], details = {}, env = {} } = {}) {
  fs.writeFileSync(path.join(dir, 'roster.html'), rosterPage(people, released));
  for (const [id, charges] of Object.entries(details)) {
    fs.writeFileSync(path.join(dir, 'detail', `${id}.html`), detailPage(charges));
  }
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(ROOT, 'scrape.js')], {
      env: {
        ...process.env, TZ: 'America/Los_Angeles',
        DATA_DIR: path.join(dir, 'data'),
        ROSTER_HTML_FILE: path.join(dir, 'roster.html'),
        DETAIL_HTML_DIR: path.join(dir, 'detail'),
        ALLOW_LARGE_DROP: '',
        ...env
      }
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
  });
}
const read = f => JSON.parse(fs.readFileSync(path.join(dir, 'data', f), 'utf8'));
const raw = f => fs.readFileSync(path.join(dir, 'data', f), 'utf8');
const withCharges = people => Object.fromEntries(people.map(p => [p.idnum, ['THEFT 3']]));
const released = () => read('change_log.json').filter(e => e.status === 'released').length;

// ── Empty page ───────────────────────────────────────────────────────────────

test('roster page with 0 rows: run fails and nothing is written', async () => {
  const people = many(10);
  assert.equal((await run(people, { details: withCharges(people) })).code, 0);
  const before = [raw('change_log.json'), raw('roster.json')];
  const r = await run([]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Got 0 inmates/);
  assert.deepEqual([raw('change_log.json'), raw('roster.json')], before);
});

// ── Mass-release guard ───────────────────────────────────────────────────────

test('11 of 100 missing: run fails, nobody released, nothing written', async () => {
  const people = many(100);
  assert.equal((await run(people)).code, 0);
  const before = [raw('change_log.json'), raw('roster.json')];
  const r = await run(people.slice(0, 89));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /11 of the 100 in custody last run are missing.*allow_large_drop/);
  assert.deepEqual([raw('change_log.json'), raw('roster.json')], before);
});

test('exactly 10 of 100 missing: goes through and releases them', async () => {
  const people = many(100);
  assert.equal((await run(people)).code, 0);
  const r = await run(people.slice(0, 90));
  assert.equal(r.code, 0, r.out);
  assert.equal(released(), 10);
});

test('small roster: 5 of 8 missing goes through (not more than 5 people)', async () => {
  const people = many(8);
  assert.equal((await run(people)).code, 0);
  assert.equal((await run(people.slice(0, 3))).code, 0);
  assert.equal(released(), 5);
});

test('ALLOW_LARGE_DROP=1 lets a real large drop through', async () => {
  const people = many(100);
  assert.equal((await run(people)).code, 0);
  const r = await run(people.slice(0, 50), { env: { ALLOW_LARGE_DROP: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ALLOW_LARGE_DROP: accepting 50 of 100 missing/);
  assert.equal(released(), 50);
});

test('new people replacing missing ones do not hide a large loss', async () => {
  const people = many(100);
  assert.equal((await run(people)).code, 0);
  // Same head count, but 20 of last run's people are gone.
  const r = await run([...people.slice(0, 80), ...many(20, 500)]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /20 of the 100 in custody last run are missing/);
});

// ── Corrupt data files ───────────────────────────────────────────────────────

test('corrupt change_log.json or roster.json: run fails and the file is left as it was', async () => {
  for (const file of ['change_log.json', 'roster.json']) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thurston-test-'));
    fs.mkdirSync(path.join(dir, 'detail'));
    const people = many(5);
    assert.equal((await run(people)).code, 0);
    fs.writeFileSync(path.join(dir, 'data', file), '{"truncated": ');
    const r = await run(people);
    assert.equal(r.code, 1, `${file}: ${r.out}`);
    assert.match(r.out, new RegExp(`Could not parse ${file.replace('.', '\\.')}`));
    assert.equal(raw(file), '{"truncated": ', `${file} untouched`);
  }
});

test('no data files yet: a first run starts fresh', async () => {
  const r = await run(many(3));
  assert.equal(r.code, 0, r.out);
  assert.equal(read('change_log.json').length, 3);
});

// ── Charges are retried until the detail page lists some ─────────────────────

test('detail page with no charges: not marked done, retried, filled in later', async () => {
  const p = person(1);
  const r1 = await run([p], { details: { [p.idnum]: [] } });
  assert.equal(r1.code, 0, r1.out);
  let e = read('change_log.json')[0];
  assert.equal(e.hasDetail, false);
  assert.deepEqual(e.charges, []);

  // Still no charges on the next run: stays queued, nothing overwritten.
  assert.equal((await run([p], { details: { [p.idnum]: [] } })).code, 0);
  assert.equal(read('change_log.json')[0].hasDetail, false);

  // Charges posted: picked up by the backfill, in both files.
  assert.equal((await run([p], { details: { [p.idnum]: ['DUI', 'DWLS 3'] } })).code, 0);
  e = read('change_log.json')[0];
  assert.equal(e.hasDetail, true);
  assert.deepEqual(e.charges.map(c => c.charge), ['DUI', 'DWLS 3']);
  assert.equal(e.charges[0].bail, '$5000, BONDABLE');
  assert.equal(e.bookingDate, '12/01/2026');
  const r = read('roster.json')[p.idnum];
  assert.equal(r.hasDetail, true);
  assert.equal(r.charges.length, 2);
});

test('detail page with charges: done on the first run', async () => {
  const p = person(2);
  assert.equal((await run([p], { details: { [p.idnum]: ['ASSAULT 4'] } })).code, 0);
  const e = read('change_log.json')[0];
  assert.equal(e.hasDetail, true);
  assert.equal(e.charges[0].charge, 'ASSAULT 4');
});

test('detail fetch fails: not marked done, retried next run', async () => {
  const p = person(3);
  const r = await run([p]); // no detail page -> failed fetch
  assert.equal(r.code, 0, r.out);
  assert.equal(read('change_log.json')[0].hasDetail, false);
  assert.equal((await run([p], { details: { [p.idnum]: ['THEFT 2'] } })).code, 0);
  assert.equal(read('change_log.json')[0].hasDetail, true);
});
