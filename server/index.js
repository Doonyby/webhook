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

// cors() with no options allows all origins — intentionally permissive for demo purposes
app.use(cors())
app.use(express.json())

// ---------------------------------------------------------------------------
// In-memory stores
// Note: in production these would live in a database with TTL / expiry.
// ---------------------------------------------------------------------------

const webhooks = []     // { id, url, registeredAt }
const eventQueue = []   // { event_id, type, data, enqueuedAt }
const results = {}      // { [event_id]: { status, failures, completedAt } }

// Tracks hit counts for /test-receiver2 keyed by delivery cycle (event_id).
// Using a Map instead of a global counter makes each cycle's attempts fully
// independent, even if multiple cycles somehow overlap.
const receiver2HitsByCycle = new Map()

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
        headers: {
          'Content-Type': 'application/json',
          // Passed so test receivers can scope their behaviour to this cycle
          'X-Delivery-Cycle': eventId,
        },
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
// workerRunning ensures only one delivery cycle runs at a time, preventing
// concurrent cycles from corrupting shared state or interleaving their logs.
// ---------------------------------------------------------------------------

let workerRunning = false

setInterval(async () => {
  if (workerRunning || eventQueue.length === 0) return
  workerRunning = true

  const event = eventQueue.shift()
  const { event_id, type, data, enqueuedAt } = event

  try {
    results[event_id] = { status: 'processing', failures: [], completedAt: null }
    log('WORKER', `processing event=${event_id} type=${type} queue_remaining=${eventQueue.length}`)

    const payload = {
      event_id,
      type,
      data,
      enqueuedAt,
      deliveredAt: new Date().toISOString(),
    }

    const deliveryPromises = webhooks.map(({ url }) => deliverWithRetry(event_id, url, payload))
    const settled = await Promise.allSettled(deliveryPromises)

    // Clean up this cycle's receiver2 counter
    receiver2HitsByCycle.delete(event_id)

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
  } finally {
    workerRunning = false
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

  if (webhooks.some(w => w.url === url)) {
    return res.status(409).json({ error: 'url already registered' })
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

// Fails on the first 2 attempts per delivery cycle, succeeds on attempt 3.
// Uses X-Delivery-Cycle header to scope attempts to the specific event being
// delivered, so concurrent or back-to-back events don't interfere.
app.post('/test-receiver2', (req, res) => {
  const cycleId = req.headers['x-delivery-cycle'] ?? 'direct'
  const count = (receiver2HitsByCycle.get(cycleId) ?? 0) + 1
  receiver2HitsByCycle.set(cycleId, count)

  if (count <= 2) {
    log('RECEIVER2', `cycle=${cycleId} attempt=${count} — responding 500 (simulated failure)`)
    return res.status(500).json({ error: 'simulated failure', attempt: count })
  }
  log('RECEIVER2', `cycle=${cycleId} attempt=${count} — responding 200 (recovered after retries)`)
  res.status(200).json({ received: true, receiver: 2, recoveredOnAttempt: count })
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
