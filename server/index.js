/*
 * Webhook Delivery Service — Express server
 *
 *        ___________
 *       |           |
 *  ====>|   PIPE    |====>
 *       |___________|
 *
 */

import express from 'express'
import cors from 'cors'
import { randomUUID } from 'crypto'

const app = express()
const PORT = 3001

app.use(cors())
app.use(express.json())

// ---------------------------------------------------------------------------
// In-memory stores
// ---------------------------------------------------------------------------

const webhooks = []     // { id, url, registeredAt }
const eventQueue = []   // { event_id, type, data, enqueuedAt }
const results = {}      // { [event_id]: { status, failures, completedAt } }

// Per-event attempt counters for test-receiver2 (reset each delivery cycle)
let receiver2Attempts = 0

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(label, ...args) {
  const ts = new Date().toISOString()
  console.log(`[${ts}] [${label}]`, ...args)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function deliverWithRetry(eventId, url, payload) {
  const MAX_ATTEMPTS = 3
  const RETRY_DELAY_MS = 500
  let lastStatus = null

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      })

      lastStatus = res.status
      log('DELIVERY', `event=${eventId} url=${url} attempt=${attempt} status=${res.status}`)

      if (res.ok) {
        return { url, success: true, attempts: attempt, lastStatus: res.status }
      }

      if (attempt < MAX_ATTEMPTS) {
        log('RETRY', `event=${eventId} url=${url} attempt=${attempt} failed (${res.status}), retrying in ${RETRY_DELAY_MS}ms...`)
        await sleep(RETRY_DELAY_MS)
      }
    } catch (err) {
      log('ERROR', `event=${eventId} url=${url} attempt=${attempt} threw: ${err.message}`)
      if (attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_DELAY_MS)
      }
    }
  }

  log('FAILED', `event=${eventId} url=${url} exhausted all ${MAX_ATTEMPTS} attempts`)
  return { url, success: false, attempts: MAX_ATTEMPTS, lastStatus }
}

// ---------------------------------------------------------------------------
// Background worker — polls eventQueue every 100ms
// ---------------------------------------------------------------------------

setInterval(async () => {
  if (eventQueue.length === 0) return

  const event = eventQueue.shift()
  const { event_id, type, data } = event

  results[event_id] = { status: 'processing', failures: [], completedAt: null }
  log('WORKER', `processing event=${event_id} type=${type} queue_remaining=${eventQueue.length}`)

  // Reset the receiver2 counter for each new delivery cycle
  receiver2Attempts = 0

  const payload = { event_id, type, data, deliveredAt: new Date().toISOString() }

  const deliveryPromises = webhooks.map(({ url }) => deliverWithRetry(event_id, url, payload))
  const settled = await Promise.allSettled(deliveryPromises)

  const failures = []
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      const r = result.value
      if (!r.success) {
        failures.push({ url: r.url, attempts: r.attempts, lastStatus: r.lastStatus })
      }
    } else {
      failures.push({ url: 'unknown', attempts: 0, lastStatus: null, error: result.reason?.message })
    }
  }

  results[event_id] = {
    status: 'done',
    failures,
    completedAt: new Date().toISOString(),
  }

  log('WORKER', `event=${event_id} done — failures: ${failures.length}`)
  if (failures.length > 0) {
    failures.forEach(f => log('WORKER', `  FAILED url=${f.url} attempts=${f.attempts} lastStatus=${f.lastStatus}`))
  }
}, 100)

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

// POST /webhooks — register a new webhook URL
app.post('/webhooks', (req, res) => {
  const { url } = req.body

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'url is required' })
  }

  const entry = { id: randomUUID(), url, registeredAt: new Date().toISOString() }
  webhooks.push(entry)

  log('WEBHOOKS', `registered url=${url}`)
  log('WEBHOOKS', `all registered URLs: [${webhooks.map(w => w.url).join(', ')}]`)

  res.status(201).json(entry)
})

// POST /events — enqueue an event for delivery
app.post('/events', (req, res) => {
  const { type = 'generic.event', data = {} } = req.body
  const event_id = `evt_${randomUUID().slice(0, 8)}`

  eventQueue.push({ event_id, type, data, enqueuedAt: new Date().toISOString() })
  results[event_id] = { status: 'queued', failures: [], completedAt: null }

  log('EVENTS', `enqueued event=${event_id} type=${type} queue_size=${eventQueue.length}`)

  res.status(202).json({ event_id, status: 'queued' })
})

// GET /status/:eventId — check delivery status of an event
app.get('/status/:eventId', (req, res) => {
  const { eventId } = req.params
  const result = results[eventId]

  if (!result) {
    return res.status(404).json({ error: 'event not found' })
  }

  res.json({ event_id: eventId, ...result })
})

// ---------------------------------------------------------------------------
// Test receivers
// ---------------------------------------------------------------------------

// Always succeeds
app.post('/test-receiver1', (req, res) => {
  log('RECEIVER1', `received event — responding 200`)
  res.status(200).json({ received: true, receiver: 1 })
})

// Fails on the first 2 attempts per delivery cycle, succeeds on attempt 3+
app.post('/test-receiver2', (req, res) => {
  receiver2Attempts++
  if (receiver2Attempts <= 2) {
    log('RECEIVER2', `attempt=${receiver2Attempts} — responding 500 (simulated failure)`)
    return res.status(500).json({ error: 'simulated failure', attempt: receiver2Attempts })
  }
  log('RECEIVER2', `attempt=${receiver2Attempts} — responding 200 (recovered after retries)`)
  res.status(200).json({ received: true, receiver: 2, recoveredOnAttempt: receiver2Attempts })
})

// Always fails
app.post('/test-receiver3', (req, res) => {
  log('RECEIVER3', `received event — responding 500 (permanent failure)`)
  res.status(500).json({ error: 'permanent failure', receiver: 3 })
})

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

app.listen(PORT, () => {
  log('SERVER', `webhook delivery service running on http://localhost:${PORT}`)
  log('SERVER', `endpoints: POST /webhooks  POST /events  GET /status/:eventId`)
  log('SERVER', `test receivers: /test-receiver1 /test-receiver2 /test-receiver3`)
})
