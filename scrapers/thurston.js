import fs from 'fs';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';

// The county moved the roster off www.co.thurston.wa.us (unreachable since
// ~2026-10-30) to this app, which www.thurstoncountywa.gov embeds in an iframe.
// Inmate numbers (Z0012345) are unchanged, so roster.json history carries over.
const BASE_URL = 'https://tcos.thurstoncountywa.gov/Sheriff/Roster';
const ROSTER_URL = BASE_URL;
const DETAIL_BASE = `${BASE_URL}/Detail/`;

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.5'
};

export function detailUrl(idnum) {
  return DETAIL_BASE + idnum;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const cellText = ($, td) => $(td).text().replace(/\s+/g, ' ').trim();

function joinName(last, first, middle) {
  const firstMiddle = [first, middle].filter(Boolean).join(' ');
  return firstMiddle ? `${last}, ${firstMiddle}` : last;
}

// One unpaginated page with two tables: everyone currently booked (linked to
// a detail page via idnum) and recent releases (last ~5 days, no idnum).
// ROSTER_HTML_FILE / DETAIL_HTML_DIR (<idnum>.html) let tests read saved pages
// instead of the live site.
export async function scrapeRoster() {
  const html = process.env.ROSTER_HTML_FILE
    ? fs.readFileSync(process.env.ROSTER_HTML_FILE, 'utf-8')
    : (await axios.get(ROSTER_URL, { headers: HEADERS, timeout: 20000 })).data;
  const $ = cheerio.load(html);

  // Cells are read by position, so check the headers first. A changed
  // in-custody table stops the run (names would land in the wrong fields and
  // people could be marked released); a changed releases table only drops the
  // county's release dates for this run, so detected times are kept.
  checkHeaders($, '#currentTable', CURRENT_HEADERS, true);
  const releasedOk = checkHeaders($, '#releasedTable', RELEASED_HEADERS, false);
  return { inmates: parseCurrent($), released: releasedOk ? parseReleased($) : [] };
}

// Column headers the parsers below expect, in order (checked 2026-12-10).
export const CURRENT_HEADERS = ['Last Name', 'First Name', 'Middle Name'];
export const RELEASED_HEADERS = ['Release Date', 'Last Name', 'First Name', 'Middle Name', 'Docket Number'];

const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase();

function checkHeaders($, table, expected, fatal) {
  const got = $(`${table} thead th`).map((_, th) => $(th).text()).get().map(t => t.replace(/\s+/g, ' ').trim());
  const ok = got.length === expected.length && got.every((h, i) => norm(h) === norm(expected[i]));
  if (ok) return true;
  const msg = `${table} headers changed: expected [${expected.join(' | ')}], got [${got.join(' | ')}]`;
  if (fatal) throw new Error(`${msg}. Nothing written.`);
  console.warn(`  WARNING: ${msg}. Skipping the county's release dates this run.`);
  return false;
}

function parseCurrent($) {
  const inmates = [];
  const seen = new Set();

  // #currentTable = in custody (one row per person, name split into
  // Last/First/Middle cells).
  $('#currentTable tbody tr').each((_, row) => {
    const href = $(row).find('a[href*="/Roster/Detail/"]').attr('href') || '';
    const m = href.match(/\/Detail\/([A-Za-z0-9]+)/);
    if (!m) return;
    const idnum = m[1];
    if (seen.has(idnum)) return;
    seen.add(idnum);

    const [last, first, middle] = $(row).find('td').map((_, td) => cellText($, td)).get();
    if (!last) return;

    inmates.push({ idnum, name: joinName(last, first, middle) });
  });

  return inmates;
}

// #releasedTable: Release Date / Last / First / Middle / Docket Number, one
// row per docket, so a person released on several cases appears several
// times. Grouped here into one release per person per day.
function parseReleased($) {
  const byKey = new Map();
  $('#releasedTable tbody tr').each((_, row) => {
    const [date, last, first, middle, docket] = $(row).find('td').map((_, td) => cellText($, td)).get();
    if (!date || !last || !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(date)) return;
    const name = joinName(last, first, middle);
    const key = `${name}|${date}`;
    if (!byKey.has(key)) byKey.set(key, { name, date, dockets: [] });
    if (docket && docket !== '—' && !byKey.get(key).dockets.includes(docket)) {
      byKey.get(key).dockets.push(docket);
    }
  });
  return [...byKey.values()];
}

// The new site prints bail as "$25,000 (BONDABLE)"; the old one printed
// "$25000, BONDABLE". Keep the old shape so data/roster.json stays uniform.
function normalizeBail(bail) {
  if (!bail) return null;
  const m = bail.match(/^\$([\d,]+)\s*\((.+)\)$/);
  return m ? `$${m[1].replace(/,/g, '')}, ${m[2]}` : bail;
}

// Inmate Detail page: one card per charge, each a <dl> of Court / Cause Number
// / Charge / Bail / Arrest Date. Warrant cards have Jurisdiction instead of
// Court and no cause number.
export async function scrapeDetail(idnum) {
  try {
    const html = process.env.DETAIL_HTML_DIR
      ? fs.readFileSync(path.join(process.env.DETAIL_HTML_DIR, `${idnum}.html`), 'utf-8')
      : (await axios.get(detailUrl(idnum), { headers: HEADERS, timeout: 20000 })).data;
    const $ = cheerio.load(html);

    const charges = [];

    $('main dl').each((_, dl) => {
      const fields = {};
      $(dl).find('dt').each((_, dt) => {
        const label = $(dt).text().replace(/\s+/g, ' ').trim().toLowerCase();
        fields[label] = $(dt).next('dd').text().replace(/\s+/g, ' ').trim() || null;
      });
      if (!fields.charge) return;
      charges.push({
        court: fields.court || fields.jurisdiction || null,
        causeNumber: fields['cause number'] || null,
        charge: fields.charge,
        bail: normalizeBail(fields.bail),
        arrestDate: fields['arrest date'] || null
      });
    });

    return { charges };
  } catch (err) {
    console.error(`  Detail fetch failed for ${idnum}:`, err.message);
    return null;
  }
}

// Fetch detail pages for a batch of idnums sequentially, with a small delay
// between requests out of courtesy to the county's server.
export async function scrapeDetailBatch(idnums) {
  const results = {};
  for (const idnum of idnums) {
    results[idnum] = await scrapeDetail(idnum);
    if (!process.env.DETAIL_HTML_DIR) await delay(400);
  }
  return results;
}
