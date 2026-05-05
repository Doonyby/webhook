import { useState } from 'react'
import './App.css'

const BASE_URL = 'http://localhost:3001'

const TEST_URLS = [
  `${BASE_URL}/test-receiver1`,
  `${BASE_URL}/test-receiver2`,
  `${BASE_URL}/test-receiver3`,
]

const STATUS_IDLE      = 'idle'
const STATUS_SAVING    = 'saving'
const STATUS_SAVED     = 'saved'

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export default function App() {
  // Section 1: webhook registration
  // registeredCount tracks how many URLs have been registered (0, 1, 2, or 3)
  const [registeredCount, setRegisteredCount] = useState(0)
  const [registering, setRegistering] = useState(false)

  // Section 2: event sending
  const [eventStatus, setEventStatus] = useState('idle') // idle | sending | done
  const [failures, setFailures] = useState([])

  const allRegistered = registeredCount === TEST_URLS.length
  const hasRegistered = registeredCount > 0

  async function handleRegister() {
    if (allRegistered) return
    setRegistering(true)

    const nextIndex = registeredCount
    const url = TEST_URLS[nextIndex]

    await fetch('/webhooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })

    setRegisteredCount(c => c + 1)
    setRegistering(false)
  }

  async function handleSendEvent() {
    setEventStatus('sending')
    setFailures([])

    const res = await fetch('/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'test.event',
        data: { timestamp: new Date().toISOString() },
      }),
    })

    const { event_id } = await res.json()

    // Poll /status/:eventId until status === 'done'
    while (true) {
      await sleep(500)
      const statusRes = await fetch(`/status/${event_id}`)
      const statusData = await statusRes.json()

      if (statusData.status === 'done') {
        setFailures(statusData.failures ?? [])
        setEventStatus('done')

        // Reset button label back to idle after a short pause
        await sleep(2000)
        setEventStatus('idle')
        break
      }
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>Webhook Delivery Service</h1>
        <p className="app-subtitle">Register subscribers and fire events to see delivery in action.</p>
      </header>

      <main className="app-main">
        {/* ----------------------------------------------------------------- */}
        {/* Section 1: Register Webhook URLs                                   */}
        {/* ----------------------------------------------------------------- */}
        <section className="card">
          <h2>Step 1 — Register Webhook URLs</h2>
          <p className="card-description">
            Add test receiver URLs one at a time. Each click registers the next subscriber.
            You can send events with as few as one registered URL.
          </p>

          <button
            className="btn btn-primary"
            onClick={handleRegister}
            disabled={registering || allRegistered}
          >
            {allRegistered
              ? 'Max URLs have been generated'
              : registering
              ? 'Registering\u2026'
              : `Add Subscriber ${registeredCount + 1} of ${TEST_URLS.length}`}
          </button>

          {hasRegistered && (
            <ul className="url-status-list">
              {TEST_URLS.slice(0, registeredCount).map((url) => (
                <li key={url} className="url-status url-status--saved">
                  <span className="url-status-dot" />
                  <span className="url-status-text">{url} has been registered</span>
                </li>
              ))}
              {registering && (
                <li className="url-status url-status--saving">
                  <span className="url-status-dot" />
                  <span className="url-status-text">{TEST_URLS[registeredCount]} is saving&hellip;</span>
                </li>
              )}
            </ul>
          )}
        </section>

        {/* ----------------------------------------------------------------- */}
        {/* Section 2: Send Event                                              */}
        {/* ----------------------------------------------------------------- */}
        <section className="card">
          <h2>Step 2 — Send Event</h2>
          <p className="card-description">
            Fire a <code>test.event</code> to all registered subscribers. The server fans
            out delivery in parallel with up to 3 retry attempts per URL. Available once
            at least one subscriber is registered.
          </p>

          <button
            className="btn btn-secondary"
            onClick={handleSendEvent}
            disabled={!hasRegistered || eventStatus === 'sending'}
          >
            {eventStatus === 'sending' ? 'Sending Event\u2026' : 'Send Event'}
          </button>

          {eventStatus === 'done' && (
            <p className="event-sent-confirm">Event sent &amp; delivery complete.</p>
          )}

          {failures.length > 0 && (
            <div className="failure-panel">
              <h3 className="failure-panel-title">Delivery Failures</h3>
              <ul className="failure-list">
                {failures.map((f, i) => (
                  <li key={i} className="failure-item">
                    <span className="failure-url">{f.url}</span>
                    <span className="failure-meta">
                      {f.attempts} attempt{f.attempts !== 1 ? 's' : ''} &bull; last status{' '}
                      <code>{f.lastStatus ?? 'no response'}</code>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
