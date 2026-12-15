import { useState, useEffect } from 'react'
import { HashRouter, Routes, Route } from 'react-router-dom'
import Header from './components/Header'
import ContactFooter from './components/ContactFooter'
import StatBar from './components/StatBar'
import BookingCard from './components/BookingCard'
import HistoryLog from './components/HistoryLog'
import Stats from './components/Stats'
import DeepStats from './components/DeepStats'
import { dayHeading, toIso } from './format'

// All pages read the same static JSON files that the scraper commits.
function useData() {
  const [data, setData] = useState({ log: null, status: null })
  useEffect(() => {
    Promise.all([
      fetch('./data/change_log.json').then(r => r.json()),
      fetch('./data/status.json').then(r => r.json())
    ]).then(([log, status]) => setData({ log, status }))
  }, [])
  return data
}

// The lede under the masthead: the in-custody sentence, a page title where
// the page has one, and the name search (Mason's roster page layout).
function Page({ status, title, search, setSearch, children }) {
  return (
    <>
      <section className="lede" aria-label={title || 'Search'}>
        {title
          ? <p className="serif">{title.text}{title.sub && <span className="lede-sub">{title.sub}</span>}</p>
          : status && <StatBar status={status} />}
        {setSearch && (
          <>
            <label className="sr-only" htmlFor="name-search">Search by name</label>
            <input
              id="name-search"
              type="search"
              placeholder="Search by name..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="search-input"
            />
          </>
        )}
      </section>
      {children}
    </>
  )
}

// The stored time a row is sorted and grouped by (bookingDate or releasedAt).
// With no booking date (a person never matched to an arrest date) the day we
// first saw them is used, so they don't land under "Date unknown".
const timeOf = (e, field) => toIso(e[field] || e.bookingDate || e.firstSeen)

// Releases taken from the county's released list have no idnum.
const entryKey = e => e.idnum || `${e.name}|${e.releasedAt}`

function BookingList({ entries, groupBy }) {
  if (entries.length === 0) return <div className="empty">No records match your search.</div>

  const groups = []
  let current = null
  for (const e of entries) {
    const label = dayHeading(timeOf(e, groupBy))
    if (!current || current.label !== label) {
      current = { label, entries: [] }
      groups.push(current)
    }
    current.entries.push(e)
  }

  return (
    <div className="log">
      <div className="log-count">{entries.length} record{entries.length !== 1 ? 's' : ''}</div>
      {groups.map(g => (
        <section key={g.label}>
          <h2 className="date-label serif">{g.label}</h2>
          {g.entries.map(e => <BookingCard key={entryKey(e)} entry={e} />)}
        </section>
      ))}
    </div>
  )
}

// field: which time to sort and group by (bookingDate or releasedAt).
function FilteredPage({ log, info, status, field }) {
  const [search, setSearch] = useState('')
  if (!log) return <Page status={info}><div className="loading">Loading records...</div></Page>

  const q = search.toLowerCase()
  const entries = log
    .filter(e => e.status === status && e.name?.toLowerCase().includes(q))
    .sort((a, b) => timeOf(b, field).localeCompare(timeOf(a, field)))

  return (
    <Page status={info} search={search} setSearch={setSearch}>
      <BookingList entries={entries} groupBy={field} />
    </Page>
  )
}

function HistoryPage({ log }) {
  const [search, setSearch] = useState('')
  return (
    <Page
      title={{ text: 'Booked and Released Log', sub: 'Record of all bookings and releases, newest first' }}
      search={search} setSearch={setSearch}
    >
      {log ? <HistoryLog entries={log} search={search} /> : <div className="loading">Loading records...</div>}
    </Page>
  )
}

export default function App() {
  const { log, status } = useData()
  return (
    <HashRouter>
      <div className="app">
        <Header />
        <Routes>
          <Route path="/" element={<FilteredPage log={log} info={status} status="in_custody" field="bookingDate" />} />
          <Route path="/released" element={<FilteredPage log={log} info={status} status="released" field="releasedAt" />} />
          <Route path="/history" element={<HistoryPage log={log} />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/deepstats" element={<DeepStats />} />
        </Routes>
        <ContactFooter />
      </div>
    </HashRouter>
  )
}
