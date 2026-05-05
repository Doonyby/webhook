import { useRef, useState } from 'react'
import './App.css'

// BASE_URL is the address the *server* calls when delivering events to these
// test receivers — it bypasses the Vite proxy intentionally. UI API calls use
// relative paths (/webhooks, /events, /status) which Vite proxies to port 3001.
const BASE_URL = 'http://localhost:3001'

const TEST_URLS = [
  `${BASE_URL}/test-receiver1`,
  `${BASE_URL}/test-receiver2`,
  `${BASE_URL}/test-receiver3`,
]

const MAX_POLL_ATTEMPTS = 30 // 15 seconds at 500ms intervals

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
  const [sendError, setSendError] = useState(null)

  // Used to cancel the stale 2-second reset if a new send starts during the window
  const sendIdRef = useRef(0)

  const allRegistered = registeredCount === TEST_URLS.length
  const hasRegistered = registeredCount > 0

  async function handleRegister() {
    if (allRegistered) return
    setRegistering(true)

    const nextIndex = registeredCount
    const url = TEST_URLS[nextIndex]

    try {
      await fetch('/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      })
      setRegisteredCount(c => c + 1)
    } catch (err) {
      console.error('Failed to register webhook:', err)
    } finally {
      setRegistering(false)
    }
  }

  async function handleSendEvent() {
    const sendId = ++sendIdRef.current
    setEventStatus('sending')
    setFailures([])
    setSendError(null)

    try {
      const res = await fetch('/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'test.event',
          data: { timestamp: new Date().toISOString() },
        }),
      })

      const { event_id } = await res.json()

      // Poll /status/:eventId until status === 'done' or we time out
      let pollAttempts = 0
      while (pollAttempts < MAX_POLL_ATTEMPTS) {
        pollAttempts++
        await sleep(500)

        const statusRes = await fetch(`/status/${event_id}`)
        const statusData = await statusRes.json()

        if (statusData.status === 'done') {
          setFailures(statusData.failures ?? [])
          setEventStatus('done')

          // Reset button label after 2s, but only if no newer send has started
          await sleep(2000)
          if (sendIdRef.current === sendId) {
            setEventStatus('idle')
          }
          return
        }
      }

      // Timed out waiting for delivery
      setSendError('Delivery timed out. Check server logs.')
      setEventStatus('idle')
    } catch (err) {
      console.error('Send event failed:', err)
      setSendError('Request failed. Is the server running?')
      setEventStatus('idle')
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

          {sendError && (
            <p className="event-send-error">{sendError}</p>
          )}

          {failures.length > 0 && (
            <div className="failure-panel">
              <h3 className="failure-panel-title">Delivery Failures</h3>
              <ul className="failure-list">
                {failures.map((f) => (
                  <li key={f.url} className="failure-item">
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
