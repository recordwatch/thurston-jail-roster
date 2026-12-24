import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { computeStats, formatDuration } from '../utils/stats'

function formatShortDate(d) {
  if (!d) return ''
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`
}

function BarList({ items, maxItems = 10 }) {
  const max = Math.max(1, ...items.map(i => i.count))
  return (
    <div className="bar-list">
      {items.slice(0, maxItems).map(item => (
        <div className="bar-row" key={item.name}>
          <div className="bar-label">{item.name}</div>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(item.count / max) * 100}%` }} />
          </div>
          <div className="bar-count">{item.count}</div>
        </div>
      ))}
    </div>
  )
}

export default function Stats() {
  const [entries, setEntries] = useState(null)

  useEffect(() => {
    fetch('./data/change_log.json').then(r => r.json()).then(setEntries)
  }, [])

  const stats = useMemo(() => (entries ? computeStats(entries) : null), [entries])

  if (!stats) {
    return (
      <div>
        <div className="loading">Loading statistics...</div>
      </div>
    )
  }

  const maxDow = Math.max(1, ...stats.bookingsByDayOfWeek.map(d => d.count))

  return (
    <div className="stats-page">
      <section className="lede" aria-label="Statistics Dashboard">
        <p className="serif">
          Statistics Dashboard
          <span className="lede-sub">
            Data from the Thurston County Jail Roster{stats.earliestBooking ? ` since ${formatShortDate(stats.earliestBooking)}` : ''}
          </span>
        </p>
      </section>

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-card-num">{stats.totalBookings}</div>
          <div className="stat-card-label">Total Bookings Tracked</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-num">{stats.totalReleases}</div>
          <div className="stat-card-label">
            Total Releases Tracked{stats.notSeenInCustody > 0 && ` (${stats.notSeenInCustody} not seen in custody)`}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-card-num">{stats.currentPopulation}</div>
          <div className="stat-card-label">Current Population</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-num">{stats.avgDailyPopulation.toFixed(1)}</div>
          <div className="stat-card-label">Avg Daily Population</div>
        </div>
        <div className="stat-card">
          <div className="stat-card-num">{stats.recidivismRate.toFixed(1)}%</div>
          <div className="stat-card-label">
            Recidivism Rate ({stats.repeatPeople} of {stats.distinctPeople} people booked more than once)
          </div>
        </div>
      </div>

      <section className="stats-section">
        <h3>Most Common Charges</h3>
        <BarList items={stats.mostCommonCharges} />
      </section>

      <section className="stats-section">
        <h3>Bookings by Day of Week</h3>
        <div className="stats-note">By the day this monitor first saw each booking. People already held when tracking began are left out, since their booking day isn't published.</div>
        <div className="bar-list">
          {stats.bookingsByDayOfWeek.map(d => (
            <div className="bar-row" key={d.day}>
              <div className="bar-label">{d.day}</div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${(d.count / maxDow) * 100}%` }} />
              </div>
              <div className="bar-count">{d.count}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="stats-section">
        <h3>Time Served Statistics</h3>
        <div className="stats-note">
          Counted from when this monitor first saw each person (it checks every 30 minutes) to release, only for bookings it saw happen.
          {stats.launchReleases > 0 && ` The ${stats.launchReleases} releases of people already held when tracking began${stats.earliestBooking ? ` on ${formatShortDate(stats.earliestBooking)}` : ''} are left out: their real booking time isn't published, and the arrest dates on their charges are often old.`}
        </div>
        <div className="stats-grid">
          <div className="stat-card">
            <div className="stat-card-num">{formatDuration(stats.timeServed.meanMs)}</div>
            <div className="stat-card-label">Mean Time Served</div>
          </div>
          <div className="stat-card">
            <div className="stat-card-num">{formatDuration(stats.timeServed.medianMs)}</div>
            <div className="stat-card-label">Median Time Served</div>
          </div>
          <div className="stat-card">
            <div className="stat-card-num">{formatDuration(stats.timeServed.shortestMs)}</div>
            <div className="stat-card-label">Shortest Stay</div>
          </div>
          {stats.timeServed.longestCurrent && (
            <div className="stat-card">
              <div className="stat-card-num">{formatDuration(stats.timeServed.longestCurrent.ms)}</div>
              <div className="stat-card-label">Longest Current Stay — {stats.timeServed.longestCurrent.name}</div>
            </div>
          )}
        </div>
      </section>

      <div className="stats-footer">
        <Link to="/deepstats" className="back-link">Deep Analytics →</Link>
      </div>
    </div>
  )
}
