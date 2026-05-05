# Webhook Delivery Service

A self-contained webhook delivery service built as a code challenge for Droplet. It demonstrates core webhook infrastructure patterns: subscriber registration, event ingestion, async fan-out delivery, retry logic, and failure observability.

## How to Run

You need [Node.js](https://nodejs.org) (v18+) and [pnpm](https://pnpm.io) installed.

```bash
pnpm install
```

Then start both the frontend and backend in separate terminals:

**Run everything with one command:**

```bash
pnpm dev:all
```

Open [http://localhost:5173](http://localhost:5173) in your browser. Server logs stream in the same terminal alongside Vite output.

> If you prefer isolated server logs, run `pnpm dev` and `node server/index.js` in separate terminals.

## Using the App

1. **Register subscribers** — Click "Add Subscriber" up to 3 times. Each click registers one test receiver URL with the server. You can send events after registering just one if you want to test with fewer subscribers.
2. **Send an event** — Click "Send Event". The server immediately returns `202 Accepted` and queues the event for async delivery. The UI polls for completion and displays any delivery failures when done.

## How It Works

```
React UI  →  POST /webhooks   →  registers a subscriber URL
React UI  →  POST /events     →  enqueues an event, returns 202 immediately
React UI  →  GET /status/:id  →  polls until delivery is complete

Background Worker  →  pulls events off the queue
                   →  fans out to all registered URLs in parallel
                   →  retries each URL up to 3 times (500ms between attempts)
                   →  writes results to an in-memory results store
```

## Project Structure

```
webhook/
├── server/
│   └── index.js          # Express server, in-memory queue, background worker
├── src/
│   ├── App.jsx           # React UI — registration, event sending, failure display
│   ├── App.css           # Styles
│   ├── main.jsx          # React entry point
│   └── index.css         # Global reset
├── vite.config.js        # Vite config + proxy rules (/webhooks, /events, /status)
└── package.json
```

## API Endpoints


| Method | Path               | Description                                             |
| ------ | ------------------ | ------------------------------------------------------- |
| `POST` | `/webhooks`        | Register a subscriber URL                               |
| `POST` | `/events`          | Ingest an event (returns `202` immediately)             |
| `GET`  | `/status/:eventId` | Poll delivery status (`queued` → `processing` → `done`) |
| `POST` | `/test-receiver1`  | Always returns `200`                                    |
| `POST` | `/test-receiver2`  | Returns `500` on attempts 1–2, `200` on attempt 3       |
| `POST` | `/test-receiver3`  | Always returns `500`                                    |


## Design Decisions

**In-memory queue + background worker** — `POST /events` is non-blocking. It pushes the event onto an array and returns immediately. A `setInterval` worker loop processes events in the background, keeping the HTTP layer decoupled from delivery. This mirrors how production systems like Sidekiq, BullMQ, or SQS work — the API accepts work and hands it off; workers do the actual delivery.

**Parallel fan-out with per-URL sequential retries** — All registered subscribers receive the event at the same time via `Promise.allSettled`. Within each subscriber's delivery, retries are sequential with a 500ms delay. A slow or failing subscriber does not block delivery to others.

**Deterministic test receivers** — The three built-in receivers demonstrate the full delivery spectrum in a single event send: clean success, recovery via retry, and permanent failure. The retry counter for receiver2 resets on each new event so the demo is repeatable.

`**GET /status/:eventId` for observability** — Rather than holding the HTTP connection open until delivery completes, the UI polls a lightweight status endpoint. This is the correct production pattern and doubles as a basic observability API.

## Production Considerations

This implementation intentionally keeps infrastructure dependencies to zero (no Redis, no database). In a real system you would want:

- **Persistence** — store the queue and results in a database so events survive restarts
- **Dead letter queue** — move permanently failed events somewhere inspectable
- **Authentication** — HMAC signatures on outbound webhook requests so subscribers can verify the source
- **Rate limiting** — per-subscriber concurrency and rate caps
- **Monitoring** — metrics on queue depth, delivery latency, and failure rates

