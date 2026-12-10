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

const CUR_HEAD = ['Last Name', 'First Name', 'Middle Name'];
const REL_HEAD = ['Release Date', 'Last Name', 'First Name', 'Middle Name', 'Docket Number'];
const ths = hs => hs.map(h => `<th scope="col">${h}</th>`).join('');

function rosterPage(people, released = [], { curHead = CUR_HEAD, relHead = REL_HEAD } = {}) {
  const cur = people.map(p => `<tr><td><a href="/Sheriff/Roster/Detail/${p.idnum}">${p.last}</a></td><td>${p.first}</td><td>${p.middle}</td></tr>`).join('');
  const rel = released.map(r => `<tr><td>${r.date}</td><td>${r.last}</td><td>${r.first}</td><td></td><td>${r.docket ?? '—'}</td></tr>`).join('');
  return `<html><body><main>
    <table id="currentTable"><thead><tr>${ths(curHead)}</tr></thead><tbody>${cur}</tbody></table>
    <table id="releasedTable"><thead><tr>${ths(relHead)}</tr></thead><tbody>${rel}</tbody></table>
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
function run(people, { released = [], details = {}, env = {}, headers = {} } = {}) {
  fs.writeFileSync(path.join(dir, 'roster.html'), rosterPage(people, released, headers));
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

// ── Column headers ───────────────────────────────────────────────────────────

test('in-custody headers changed: run fails and nothing is written', async () => {
  const people = many(5);
  assert.equal((await run(people)).code, 0);
  const before = [raw('change_log.json'), raw('roster.json')];
  for (const curHead of [['First Name', 'Last Name', 'Middle Name'], ['Last Name', 'First Name', 'Middle Name', 'Age'], ['Last Name', 'First Name']]) {
    const r = await run(people, { headers: { curHead } });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /#currentTable headers changed/);
    assert.deepEqual([raw('change_log.json'), raw('roster.json')], before);
  }
});

test('headers with different spacing or case still pass', async () => {
  const r = await run(many(3), { headers: { curHead: ['  last   name ', 'FIRST NAME', 'Middle\n Name'] } });
  assert.equal(r.code, 0, r.out);
});

test('released-list headers changed: run goes through, county dates skipped, release stays detected', async () => {
  const [a, b] = many(2);
  assert.equal((await run([a, b])).code, 0);
  // b leaves; the county list (with a renamed column) also lists b.
  const r = await run([a], { released: [{ date: '01/02/2026', last: b.last, first: b.first }], headers: { relHead: ['Date', 'Last Name', 'First Name', 'Middle Name', 'Docket Number'] } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#releasedTable headers changed.*Skipping/);
  const e = read('change_log.json').find(x => x.idnum === b.idnum);
  assert.equal(e.releaseSource, 'detected');
  assert.match(e.releasedAt, /, \d{2}:\d{2}:\d{2}$/);
  assert.equal(read('change_log.json').filter(x => x.source === 'released-list').length, 0);
});

// ── Release source labels ────────────────────────────────────────────────────

test('release noticed by the monitor is labeled detected in both files', async () => {
  const [a, b] = many(2);
  await run([a, b]);
  assert.equal((await run([a])).code, 0);
  assert.equal(read('change_log.json').find(x => x.idnum === b.idnum).releaseSource, 'detected');
  assert.equal(read('roster.json')[b.idnum].releaseSource, 'detected');
  assert.equal(read('roster.json')[a.idnum].releaseSource, undefined, 'still in custody: no label');
});

test("county's earlier date replaces a late detected time and is labeled county", async () => {
  const [a, b] = many(2);
  await run([a, b]);
  await run([a]);
  // Pretend b was seen from 12/01 and noticed gone on 12/05.
  const roster = read('roster.json'); const log = read('change_log.json');
  for (const e of [roster[b.idnum], log.find(x => x.idnum === b.idnum)]) Object.assign(e, { firstSeen: '12/01/2026, 08:00:00', releasedAt: '12/05/2026, 10:00:00' });
  fs.writeFileSync(path.join(dir, 'data', 'roster.json'), JSON.stringify(roster));
  fs.writeFileSync(path.join(dir, 'data', 'change_log.json'), JSON.stringify(log));
  const r = await run([a], { released: [{ date: '12/3/2026', last: b.last, first: b.first }] });
  assert.equal(r.code, 0, r.out);
  for (const e of [read('roster.json')[b.idnum], read('change_log.json').find(x => x.idnum === b.idnum)]) {
    assert.equal(e.releasedAt, '12/03/2026');
    assert.equal(e.releaseSource, 'county');
  }
});

test('release only on the county list is labeled county', async () => {
  const a = person(1);
  const r = await run([a], { released: [{ date: '12/09/2026', last: 'NEVERSEEN', first: 'PAT', docket: '26-1-999' }] });
  assert.equal(r.code, 0, r.out);
  const e = read('change_log.json').find(x => x.source === 'released-list');
  assert.equal(e.releasedAt, '12/09/2026');
  assert.equal(e.releaseSource, 'county');
});

test('county release with an impossible date is skipped, not labeled county', async () => {
  const a = person(1);
  const r = await run([a], { released: [{ date: '13/45/2026', last: 'NEVERSEEN', first: 'PAT' }, { date: '02/30/2026', last: 'OTHER', first: 'SAM' }] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /impossible date: NEVERSEEN, PAT 13\/45\/2026/);
  assert.equal(read('change_log.json').filter(x => x.source === 'released-list').length, 0);
});

test('old releases without a label: date-only real date -> county, anything else -> detected, existing labels kept', async () => {
  const a = person(1);
  await run([a]);
  const old = [
    ['A', '11/05/2026', 'county'],                // date-only from the county list
    ['B', '11/05/2026, 06:10:20', 'detected'],    // time we noticed
    ['C', '13/45/2026', 'detected'],              // date-shaped but impossible
    ['D', 'sometime', 'detected'],                // non-empty, unparseable
  ];
  const roster = read('roster.json'); const log = read('change_log.json');
  for (const [k, releasedAt] of old) {
    const e = { idnum: `OLD${k}`, name: `OLD ${k}`, status: 'released', releasedAt, firstSeen: '11/01/2026, 08:00:00', charges: [], hasDetail: true };
    roster[e.idnum] = { ...e }; log.push({ ...e });
  }
  const kept = { idnum: 'OLDE', name: 'OLD E', status: 'released', releasedAt: '11/06/2026', releaseSource: 'detected', firstSeen: '11/01/2026, 08:00:00', charges: [], hasDetail: true };
  roster.OLDE = { ...kept }; log.push({ ...kept });
  const blank = { idnum: 'OLDF', name: 'OLD F', status: 'released', releasedAt: '', firstSeen: '11/01/2026, 08:00:00', charges: [], hasDetail: true };
  roster.OLDF = { ...blank }; log.push({ ...blank });
  fs.writeFileSync(path.join(dir, 'data', 'roster.json'), JSON.stringify(roster));
  fs.writeFileSync(path.join(dir, 'data', 'change_log.json'), JSON.stringify(log));

  assert.equal((await run([a])).code, 0);
  for (const [k, , want] of old) {
    assert.equal(read('roster.json')[`OLD${k}`].releaseSource, want, `roster OLD${k}`);
    assert.equal(read('change_log.json').find(x => x.idnum === `OLD${k}`).releaseSource, want, `log OLD${k}`);
  }
  assert.equal(read('roster.json').OLDE.releaseSource, 'detected', 'existing label not overwritten');
  assert.equal(read('roster.json').OLDF.releaseSource, undefined, 'blank release time left unlabeled');
  // Second run changes nothing.
  const before = raw('roster.json');
  assert.equal((await run([a])).code, 0);
  assert.equal(JSON.parse(raw('roster.json')).OLDA.releaseSource, JSON.parse(before).OLDA.releaseSource);
});
