import { useState } from 'react'
import { displayName } from '../names'
import { formatDate, formatDateTime, msBetween } from '../format'

function calcTimeHeld(start, end) {
  const ms = msBetween(start, end)
  if (!(ms > 0)) return null
  const totalMins = Math.floor(ms / 60000)
  const days  = Math.floor(totalMins / 1440)
  const hours = Math.floor((totalMins % 1440) / 60)
  const mins  = totalMins % 60
  if (days > 0)  return `${days}d ${hours}h ${mins}m`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

// One person as a ruled row that opens to show details, as on Mason's roster
// page. Same fields as before; only the layout changed.
export default function BookingCard({ entry }) {
  // Details are only built once a row is opened (the Released page is long).
  const [open, setOpen] = useState(false)

  const isReleased = entry.status === 'released'
  // Only on the county's Recently Released list: no idnum, booking or charges.
  const releaseOnly = entry.source === 'released-list'
  const timeHeld = isReleased ? calcTimeHeld(entry.firstSeen, entry.releasedAt) : null

  return (
    <details className="inmate-row" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="inmate-name">{displayName(entry.name)}</span>
        <span className="inmate-meta">
          {timeHeld && <span className="inmate-held">Held {timeHeld}</span>}
          <span className="inmate-time">
            {releaseOnly ? 'Not seen in custody by this monitor' : `Booked ${formatDateTime(entry.bookingDate || entry.firstSeen)}`}
          </span>
          <span className={`tag ${isReleased ? 'tag-released' : 'tag-custody'}`}>
            {isReleased ? 'Released' : 'In Custody'}
          </span>
        </span>
        <svg className="chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6"/></svg>
      </summary>

      {open && <div className="inmate-details">
        <div className="detail-row">
          {releaseOnly ? (
            <>
              <span className="detail-label">Docket</span>
              <span className="detail-value">#{entry.dockets?.join(', ') || 'not listed'}</span>
            </>
          ) : (
            <>
              <span className="detail-label">ID</span>
              <span className="detail-value">#{entry.idnum || entry.bookingNumber}</span>
            </>
          )}
        </div>
        {isReleased && entry.releasedAt && (
          <div className="detail-row">
            <span className="detail-label">Released</span>
            <span className="detail-value">
              {formatDateTime(entry.releasedAt)}
              {timeHeld && <span className="inmate-held"> · Time held: {timeHeld}</span>}
            </span>
          </div>
        )}

        {releaseOnly ? (
          <div className="charges">
            <h4 className="detail-label">Charges</h4>
            <div className="charge-row charge-sub">Not published. The monitor never saw this person in custody (a stay shorter than its 30-minute check, or during a source outage), so this release comes from the county's released list, which gives only the name, release date and docket number.</div>
          </div>
        ) : entry.charges && entry.charges.length > 0 ? (
          <div className="charges">
            <h4 className="detail-label">Charges ({entry.charges.length})</h4>
            {entry.charges.map((c, i) => (
              <div key={i} className="charge-row">
                <div className="charge-violation">{c.charge || 'Charge pending'}</div>
                {c.court && (
                  <div className="charge-sub">{c.court}{c.causeNumber && ` — Cause #${c.causeNumber}`}</div>
                )}
                {c.bail && <div className="charge-sub">Bail: {c.bail}</div>}
                {c.arrestDate && <div className="charge-sub">Arrest date: {formatDate(c.arrestDate)}</div>}
              </div>
            ))}
          </div>
        ) : (
          <div className="charges">
            <h4 className="detail-label">Charges</h4>
            <div className="charge-row charge-sub">Not yet available — check back shortly.</div>
          </div>
        )}
      </div>}
    </details>
  )
}
