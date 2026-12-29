# Thurston County Jail Roster — Project Context

## Standing rules (every session, before any work)
1. Always paste the full, real diff (`git diff` output). Never a summary.
2. Commit and push on your own when there is a justified reason (changed 2026-12-27 by the user: do not wait for a "commit" reply). Paste the full diff and a brief summary in the reply. Still stop and ask first for anything destructive or outside your own working branch: force-push, deleting or rewriting stored data, merging, credentials.
3. A release labeled `county` must have a release date that actually parses
   as a real calendar day. Otherwise it's `detected` (our scrape time).
4. Test edge cases and list the actual cases run: blank, unparseable, small
   populations, reappearance (a released person listed again), empty or error
   pages.
5. Flag anything uncertain and ask, instead of deciding silently.
6. `git pull` before auditing, so the checkout matches deployed `main`.
7. After pushing a data backfill, wait for the next scrape run and confirm
   the backfilled counts survived before calling it done.

## Pending verification
Built and merged but not yet seen in production. Remove an item once it's
confirmed, noting the date and evidence.
1. **Safety guards** (added 2026-12-10): none has tripped in production yet.
   The first time one does (a "missing — skipping", "Got 0 inmates", "headers
   changed" or "Could not parse" line), check the run wrote nothing and went
   red only after 24 hours without a success.

**Verified:**
- 2026-12-27: Release labels (added 2026-12-10). On `main` (data commit 5a6bdd65, 09:13 UTC) change_log.json has 1,318 released: 1,115 `detected` (all with a time) + 203 `county` (all date-only, all real calendar days, 11/03 to 12/24). roster.json has 1,182 released: 987 `detected` + 195 `county`. 0 released records with no label, 0 in-custody records with a label. Every released roster record matches a change_log entry on label and time (1,070 checked; 123 idnums have more than one log entry, so compare against all of them). Counts are above the 12-10 dry run (963 + 173 and 865 + 169).

## Audit status
Audited 2026-12-09/10 (source map, guards, data quality). The live in-custody
table (261) and Recently Released table matched the parser column for column;
stored data had no release followed by a return within an hour and log/roster
agreed. Fixed: mass-release check, empty page fails, corrupt files stop the
run, charges retry (batch 1); header checks and `releaseSource` labels (batch
2). Still open, user's decision: `bookingDate` is the earliest arrest date
(see Known issues).

## What it is
A public jail roster monitor for Thurston County, WA. Scrapes the Sheriff's Office roster search page every 30 minutes, tracks bookings and releases, and displays them on a public website.

## URLs
- **Live site:** https://thurston.wajaildata.org (custom domain added 2026-11-28; the old github.io URL redirects here)
- **GitHub repo:** https://github.com/recordwatch/thurston-jail-roster (all repos live under the `recordwatch` org — no more `theonlytacocat`)
- **Source data:** Thurston County Sheriff — https://tcos.thurstoncountywa.gov/Sheriff/Roster (embedded by https://www.thurstoncountywa.gov/departments/sheriff/corrections-bureau/corrections-facility-roster-search). Moved 2026-11-07 from the old `www.co.thurston.wa.us/...roster-search.asp?mod=fourth` page, which went unreachable ~2026-10-30 (no scrapes succeeded Nov 3–7). Inmate numbers are the same `Z0012345` format, so history carried over

## Architecture
- **Scraper:** `scrape.js` — standalone Node.js script, run by GitHub Actions. **cron-job.org** starts it through `workflow_dispatch` every 30 min; there is no GitHub `schedule` (removed 2026-11, when GitHub's cron ran only every 5-8 hours)
- **Frontend:** React + Vite, served as static files on GitHub Pages (`gh-pages` branch)
- **Data storage:** JSON files committed to git in `data/` — no server, no database
- **Hosting cost:** $0

## Key technical notes
- No CAPTCHA — plain HTTP with **axios + cheerio** (same style as Kitsap), no Playwright needed
- The roster page is a single unpaginated page: `#currentTable` (in custody, Last/First/Middle cells, linked to detail) and `#releasedTable` (last ~5 days of releases: release date, name, docket number — no idnum, no detail link)
- Detail pages are one `<dl>` card per charge. Warrant cards say `Jurisdiction` instead of `Court` (stored in `court`) and have no cause number. Bail prints as `$25,000 (BONDABLE)`; the scraper normalizes it to the old `$25000, BONDABLE` shape
- Each inmate has an `idnum` (e.g. `Z0072311`), used in place of a booking number — it's the only stable identifier the site exposes
- Detail pages (`/Sheriff/Roster/Detail/<idnum>`) only expose **charge info**: court, cause number, charge, bail, arrest date. Unlike Pierce/Kitsap, Thurston does **not** expose age/sex/race/height/weight/photo — the frontend and data model reflect that. It also has no release-type codes (RPR/RCC/etc.) like Mason, so `/stats` and `/deepstats` are built only from what Thurston does expose (see below)
- `bookingDate` is derived as the earliest `arrestDate` across a person's charges, since the roster has no explicit booking date field
- Release detection is diff-based (if an `idnum` drops off the roster page, it's marked released), then checked against `#releasedTable` by full name each run (`scrape.js`):
  - if the diff caught a release on a later day than the county's date (outage, or a release just before midnight), `releasedAt` becomes the county's date, stored **date-only** (`11/05/2026`, no time — the county publishes none; the history log shows the date instead of a time)
  - a release for someone the monitor never saw in custody (stay shorter than the 30-min interval, or booked during an outage) becomes a `source: 'released-list'` entry: `idnum: null`, `firstSeen`/`bookingDate: null`, `charges: []`, `dockets: [...]`, keyed `REL-<date>-<name>` in roster.json. The frontend labels these "Not seen in custody by this monitor"
  - skipped if that name is still in custody (released on one docket, held on another); a diff release more than 7 days after the county date counts as a different stay
- Detail fetching is incremental to be polite to a small county server: new bookings get detail fetched in a capped batch (30), and a rolling backfill (40/run) fills in detail for anyone still missing it — mirrors Pierce's approach rather than Kitsap's full-refresh-every-run approach, since Thurston's roster (~280 people) is much larger than Kitsap's
- **Safety guards (added 2026-12-10, audit):**
  - **Mass-release check:** a run stops with nothing written when more than 10% **and** more than 5 of last run's in-custody people are missing from the page, counted by `idnum`, so new bookings can't hide a loss. Backtest: 250 run pairs from 2026-11-07 to 12-09, the most who left between two runs was 12 of 268 (4.5%), 0 trips. For a real large drop, run the workflow by hand with `allow_large_drop` (sets `ALLOW_LARGE_DROP=1`).
  - **Empty page:** 0 people on the roster always fails the run (it used to exit 0, so a layout change would have saved nothing and stayed green).
  - **Corrupt data file:** if `change_log.json` or `roster.json` won't parse, the run stops instead of starting from empty and overwriting history. A missing file still starts fresh.
  - **Charges retry:** `hasDetail` is set only when the detail page had at least one charge. An empty or failed page is retried next run. Before this, 23 bookings (stays of 0.5–42 days, 2 in 2026-11) were marked done with no charges and never retried; they can't be recovered, since detail pages disappear after release.
- **Header checks:** both tables' `<thead>` headers are compared (spacing and case ignored) with `CURRENT_HEADERS` / `RELEASED_HEADERS` in `scrapers/thurston.js` before any cell is read by position. A changed in-custody table stops the run with nothing written; a changed Recently Released table logs a warning and skips the county's dates for that run, so releases keep their detected time.
- **`releaseSource`:** `detected` = the run that noticed the person gone (`MM/DD/YYYY, HH:MM:SS`); `county` = a date from the Recently Released table (date-only), whether it replaced a late detected time or created a `released-list` entry. A county date must be a real calendar day (`isRealDate()`), or that row is skipped with a warning. Releases from before the label (2026-12-10) are labeled by shape on the next run (`labelReleaseSources()`): only the county list ever wrote date-only values. It only fills a missing label.
- **Tests:** `npm test` (`test/thurston.test.js`, 19 cases) runs `scrape.js` against saved pages in a temp folder via `DATA_DIR`, `ROSTER_HTML_FILE` and `DETAIL_HTML_DIR` (those three are test-only; the workflow never sets them). Of the first 11 (batch 1), 6 fail on the pre-audit code; of the 8 header/label tests (batch 2), 7 fail on batch-1 code (the 8th checks that spacing and case differences still pass).

## Key files
- `scrape.js` — main scraper script, writes all `data/*.json` files
- `scrapers/thurston.js` — roster + detail page scraping logic (axios/cheerio)
- `utils.js` — `nowPST()` helper with `hourCycle: 'h23'` (prevents midnight 24:xx bug)
- `data/change_log.json` — full history of all bookings/releases
- `data/roster.json` — current roster state, keyed by `idnum`
- `data/status.json` — `{inCustody, lastUpdated}`
- `.github/workflows/scrape.yml` — GitHub Actions workflow (scrape + build + deploy)
- `frontend/src/App.jsx` — React app, HashRouter, fetches from `./data/*.json`
- `frontend/vite.config.js` — `base: './'` for GitHub Pages compatibility

## Data format
- `change_log.json` is an array of booking entries, newest first
- Each entry: `idnum`, `bookingNumber` (alias of idnum), `name`, `status` (in_custody/released), `firstSeen`, `releasedAt`, `releaseSource` (released only: `county`/`detected`, see above), `bookingDate`, `charges[]`, `hasDetail`
- Each charge: `{ court, causeNumber, charge, bail, arrestDate }`
- `name` format: `LAST, FIRST MIDDLE`
- `firstSeen` format: "MM/DD/YYYY, HH:MM:SS" (PST)

## Color scheme
- Gray look since 2026-12-29, shared with wajaildata.org: palette in `frontend/src/theme.css` (from `mason-jail-roster` `GRAY_COLORS`), Barlow Condensed headings, Lato body, Cardo italic names in a lighter card, charcoal top bar
- Light only: dark mode and its toggle were removed 2026-12-29 (user's call); page is cream `#F2EFE6`
- Red, yellow and green are only for data, never decoration; no blue

## Related projects
- **Kitsap Jail Roster** — https://recordwatch.github.io/ksco-scraper/
- **Pierce County Jail Roster** — https://recordwatch.github.io/pierce-jail-roster/
- **Mason County Jail Roster** — https://alexasroster.com (also serves the wajaildata.org hub page)
- **Washington Jail Data hub** — https://wajaildata.org — landing page linking all county monitors; served from `mason-jail-roster/server.js` around line 822 (`.nav-section`). Add a new `<a class="nav-btn">` entry there once this site is live.

## Stats pages (unlisted)
- `#/stats` and `#/deepstats` are routed in `App.jsx` but deliberately not linked from the nav
- `frontend/src/utils/stats.js` — all computation, client-side from `change_log.json` (`computeStats`, `computeDeepStats`)
- `frontend/src/components/Stats.jsx`, `DeepStats.jsx` — the pages; styles are the `.stats-*` / `.bar-*` classes in `index.css`
- Charges are bucketed into 9 categories + Other by an ordered keyword list (`CHARGE_CATEGORIES`, first match wins). Thurston charge text is raw, so this is heuristic
- Bail is parsed from the per-charge string (`"$1000, BONDABLE"`, `"NO BAIL"`). The data only says bail was *set*, not that it was posted, so labels say "bail set", not "paid"
- Recidivism matches people by exact name string, so it undercounts (name variants) and the tracking window is short
- There is intentionally no bookings-by-date chart (removed — see known issue below); only day-of-week

## Known issues / TODO
- **Fix booking dates.** `bookingDate` is the earliest charge `arrestDate`, not a real booking timestamp. Consequences: day-of-week stats reflect arrest dates; ~107 entries (as of 2026-12) have `bookingDate: null` — mostly `source: 'released-list'` entries never seen in custody, which have no booking date or charges; the rest fall back to `firstSeen`. `/stats` excludes released-list entries from Total Bookings and shows them as a note on Total Releases; the Stats header "since <date>" shows old arrest dates (e.g. 1/21/2024) rather than when tracking began; time served is measured from this date. Decide on a better source (e.g. `firstSeen` for people booked since tracking began, arrest date only as a fallback) and apply it consistently in `scrape.js` and `stats.js`.
- A 298-bookings-on-one-day spike was reported on `/stats` once and never reproduced (real max was ~18/day) — probably a stale build. Re-check if it reappears.

## Local dev gotcha
`frontend/public/data/` is gitignored and only refreshed by CI (`cp data/*.json frontend/public/data/`). Before previewing locally, run that copy or the dev server shows stale data.

## Remaining setup
- Confirm the Thurston link is on the wajaildata.org hub (`mason-jail-roster/server.js` `.nav-section`); the site itself is live at thurston.wajaildata.org
