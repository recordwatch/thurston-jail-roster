import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { scrapeRoster, scrapeDetailBatch } from './scrapers/thurston.js';
import { nowPST } from './utils.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// DATA_DIR lets tests run the real scraper against a throwaway folder.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const ROSTER_FILE = path.join(DATA_DIR, 'roster.json');
const LOG_FILE    = path.join(DATA_DIR, 'change_log.json');
const STATUS_FILE = path.join(DATA_DIR, 'status.json');

// The roster site is un-paginated but lists 250+ people at once. Fetching
// detail for everyone in one run is slow and impolite to a small county
// server, so new bookings are detail-fetched in a capped batch and older
// entries missing detail get backfilled a little at a time each run.
const DETAIL_BATCH_LIMIT = 30;
const BACKFILL_BATCH = 40;

// A missing file is a fresh start; a file that's there but won't parse stops
// the run. Falling back to {} / [] there would overwrite all history on the
// next write (before 2026-12-10 it did exactly that, silently).
function readJSON(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    console.error(`Could not parse ${path.basename(file)} (${err.message}) — stopping so history isn't overwritten.`);
    process.exit(1);
  }
}

// If more than this fraction of the people in custody last run (and more than
// MAX_DROP_PEOPLE people) are missing from the page by inmate number, assume
// the page is broken or partial rather than a mass release, and stop before
// marking anyone released. Backtest 2026-11-07..12-09, 250 run pairs: at most
// 12 of 268 people (4.5%) left between two runs, including multi-hour gaps,
// so 10% never trips on a normal day. ALLOW_LARGE_DROP=1 lets one run through
// when a big drop is real (workflow_dispatch input allow_large_drop).
const MAX_DROP_RATIO = 0.10;
const MAX_DROP_PEOPLE = 5;

function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data));
}

// Earliest arrest date across a person's charges, used as a stand-in for a
// booking date since the roster doesn't expose one directly.
function earliestArrestDate(charges) {
  const dates = (charges || [])
    .map(c => c.arrestDate)
    .filter(Boolean)
    .map(d => ({ raw: d, t: new Date(d).getTime() }))
    .filter(d => !isNaN(d.t));
  if (dates.length === 0) return null;
  dates.sort((a, b) => a.t - b.t);
  return dates[0].raw;
}

// Calendar day of "11/5/2026" or "11/05/2026, 06:10:20" as a day count, for
// comparing dates without time zones getting involved.
function dayNumber(str) {
  const m = (str || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? Date.UTC(+m[3], +m[1] - 1, +m[2]) / 86400000 : null;
}

// "11/5/2026" -> "11/05/2026", matching nowPST()'s date part. The county
// publishes no release time, so these stay date-only.
function padDate(str) {
  const [m, d, y] = str.split('/');
  return `${m.padStart(2, '0')}/${d.padStart(2, '0')}/${y}`;
}

// True only for a date-only "MM/DD/YYYY" that is a real calendar day
// (13/45/2026 and 02/30/2026 are not).
function isRealDate(str) {
  const m = (str || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[3], +m[1] - 1, +m[2]));
  return d.getUTCFullYear() === +m[3] && d.getUTCMonth() === +m[1] - 1 && d.getUTCDate() === +m[2];
}

// Where each release time came from: 'county' = a date from the county's
// released list (always a parsed MM/DD/YYYY, stored date-only), 'detected' =
// the moment this monitor noticed the person gone. Releases from before the
// label existed (2026-12-10) are labeled by shape: only the county's list
// ever wrote a date-only value, so date-only = 'county', anything else =
// 'detected'. Only fills a missing label, so it's a no-op once done.
function labelReleaseSources(roster, log) {
  for (const e of [...Object.values(roster), ...log]) {
    if (e.status !== 'released' || e.releaseSource || !e.releasedAt) continue;
    e.releaseSource = isRealDate(e.releasedAt) ? 'county' : 'detected';
  }
}

// A diff-detected release more than this many days after the county's
// release date is treated as a different stay, not the same release.
const MAX_DETECT_LAG_DAYS = 7;

async function run() {
  console.log(`[${nowPST()}] Running Thurston County scrape...`);

  let roster = readJSON(ROSTER_FILE, {});
  let log    = readJSON(LOG_FILE, []);

  let inmates, released;
  try {
    ({ inmates, released } = await scrapeRoster());
  } catch (err) {
    console.error('Roster fetch failed:', err.message);
    process.exit(1);
  }

  // Zero rows means the page didn't load or its layout changed. It used to
  // exit 0, which counted as a successful scrape, so a layout change would
  // have gone unnoticed forever. Now it fails, and the 24-hour health rule
  // decides when to alert.
  if (inmates.length === 0) {
    console.error('Got 0 inmates — the page is empty or its layout changed. Nothing written.');
    process.exit(1);
  }

  const wasInCustody = Object.values(roster).filter(e => e.status === 'in_custody' && e.idnum);
  const onPage = new Set(inmates.map(i => i.idnum));
  const missing = wasInCustody.filter(e => !onPage.has(e.idnum)).length;
  const bigDrop = missing > MAX_DROP_PEOPLE && missing > wasInCustody.length * MAX_DROP_RATIO;
  if (bigDrop && process.env.ALLOW_LARGE_DROP !== '1') {
    console.error(`Got ${inmates.length} inmates; ${missing} of the ${wasInCustody.length} in custody last run are missing — skipping to avoid false releases. Nothing written. If this is real, run the workflow by hand with allow_large_drop.`);
    process.exit(1);
  }
  if (bigDrop) console.log(`  ALLOW_LARGE_DROP: accepting ${missing} of ${wasInCustody.length} missing (${inmates.length} listed).`);

  const currentIds  = new Set(inmates.map(i => i.idnum));
  const previousIds = new Set(Object.keys(roster));
  const returning = inmates.filter(i => roster[i.idnum]?.status === 'released');
  console.log(`  Roster page: ${inmates.length} | returning (marked released but on page): ${returning.length}`);
  returning.forEach(i => console.log(`    RETURNING: ${i.name} (${i.idnum})`));

  const newBookings = inmates.filter(
    i => !previousIds.has(i.idnum) || roster[i.idnum]?.status === 'released'
  );
  console.log(`  ${newBookings.length} new booking(s) found`);

  let detailMap = {};
  if (newBookings.length > 0 && newBookings.length <= DETAIL_BATCH_LIMIT) {
    console.log(`  Fetching details for ${newBookings.length} new booking(s)...`);
    detailMap = await scrapeDetailBatch(newBookings.map(i => i.idnum));
  } else if (newBookings.length > DETAIL_BATCH_LIMIT) {
    console.log(`  Skipping details (${newBookings.length} new bookings — likely first run)`);
  }

  for (const inmate of newBookings) {
    console.log(`  NEW: ${inmate.name}`);
    const detail = detailMap[inmate.idnum];
    const charges = detail?.charges || [];
    // Only "done" once the page actually listed charges. A page with none
    // (charges not posted yet, or a bad load) used to set hasDetail anyway, so
    // the person was never re-fetched: 23 bookings ended with no charges at
    // all, stays of 13 hours to 42 days. Now they stay in the backfill queue.
    const hasDetail = charges.length > 0;

    const entry = {
      idnum:         inmate.idnum,
      bookingNumber: inmate.idnum,
      name:          inmate.name,
      status:        'in_custody',
      firstSeen:     nowPST(),
      releasedAt:    null,
      bookingDate:   earliestArrestDate(charges),
      charges,
      hasDetail,
    };

    roster[inmate.idnum] = entry;
    log.unshift(entry);
  }

  // Backfill details for older entries that were skipped on a busy run.
  const needsBackfill = e => !e.hasDetail;
  const backfillIds = Object.values(roster)
    .filter(e => needsBackfill(e) && e.status === 'in_custody')
    .slice(0, BACKFILL_BATCH)
    .map(e => e.idnum);

  if (backfillIds.length > 0) {
    console.log(`  Backfilling details for ${backfillIds.length} existing booking(s)...`);
    const backfillMap = await scrapeDetailBatch(backfillIds);
    for (const id of backfillIds) {
      const detail = backfillMap[id];
      if (!detail || detail.charges.length === 0) continue; // retry next run
      const bookingDate = roster[id].bookingDate || earliestArrestDate(detail.charges);
      roster[id] = {
        ...roster[id],
        charges: detail.charges,
        bookingDate,
        hasDetail: true,
      };
      const logEntry = log.find(e => e.idnum === id);
      if (logEntry) Object.assign(logEntry, { charges: detail.charges, bookingDate, hasDetail: true });
    }
    console.log('  Backfill done.');
  }

  // Releases — in previous roster but no longer on the current page.
  const releasedIds = [...previousIds].filter(id => !currentIds.has(id) && roster[id]?.status === 'in_custody');

  for (const id of releasedIds) {
    const inmate = roster[id];
    console.log(`  RELEASED: ${inmate.name}`);
    roster[id].status        = 'released';
    roster[id].releasedAt    = nowPST();
    roster[id].releaseSource = 'detected';
    const logEntry = log.find(e => e.idnum === id);
    if (logEntry) {
      logEntry.status        = 'released';
      logEntry.releasedAt    = roster[id].releasedAt;
      logEntry.releaseSource = 'detected';
    }
  }

  // The county's Recently Released list (last ~5 days, by name, no idnum):
  // - when we noticed a release after the county's date (an outage, or a
  //   release just before midnight), use the county's date;
  // - record releases of people the monitor never saw in custody (stays
  //   shorter than the scrape interval, or bookings during an outage).
  let corrected = 0;
  let added = 0;
  for (const rel of released) {
    // Only a real calendar date can become a 'county' release time.
    if (!isRealDate(padDate(rel.date))) {
      console.warn(`  WARNING: skipping county release with an impossible date: ${rel.name} ${rel.date}`);
      continue;
    }
    const relDay = dayNumber(rel.date);
    const same = Object.values(roster).filter(e => e.name === rel.name);

    // Released on one docket but still held on another.
    if (same.some(e => e.status === 'in_custody' && dayNumber(e.firstSeen) <= relDay)) continue;

    const match = same.find(e => {
      const out = dayNumber(e.releasedAt);
      if (out === null) return false;
      if (e.source === 'released-list') return out === relDay;
      return dayNumber(e.firstSeen) <= relDay && out >= relDay && out - relDay <= MAX_DETECT_LAG_DAYS;
    });

    if (match) {
      if (dayNumber(match.releasedAt) > relDay) {
        const logEntry = log.find(e => e.idnum === match.idnum && e.releasedAt === match.releasedAt);
        console.log(`  RELEASE DATE: ${match.name} ${match.releasedAt} -> ${rel.date}`);
        match.releasedAt = padDate(rel.date);
        match.releaseSource = 'county';
        if (logEntry) Object.assign(logEntry, { releasedAt: match.releasedAt, releaseSource: 'county' });
        corrected++;
      }
      continue;
    }

    console.log(`  RELEASED (never seen in custody): ${rel.name} ${rel.date}`);
    const entry = {
      idnum:         null,
      bookingNumber: rel.dockets[0] || null,
      dockets:       rel.dockets,
      name:          rel.name,
      status:        'released',
      firstSeen:     null,
      releasedAt:    padDate(rel.date),
      bookingDate:   null,
      charges:       [],
      hasDetail:     false,
      source:        'released-list',
      releaseSource: 'county',
    };
    roster[`REL-${entry.releasedAt}-${rel.name}`] = entry;
    log.unshift(entry);
    added++;
  }

  labelReleaseSources(roster, log);

  writeJSON(ROSTER_FILE, roster);
  writeJSON(LOG_FILE, log);

  const inCustody = Object.values(roster).filter(i => i.status === 'in_custody').length;
  writeJSON(STATUS_FILE, { inCustody, lastUpdated: nowPST() });

  console.log(`[${nowPST()}] Done. ${newBookings.length} new, ${releasedIds.length} released. ${added} release(s) only on the county's released list, ${corrected} release date(s) corrected. ${inCustody} in custody.`);
}

run().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
