# LLM Session Transcript

This document is a transcript of the AI-assisted development session used to build this project, included per the Droplet submission guidelines.

**Model:** Claude Sonnet 4.6 (via Cursor)
**Date:** Tuesday, May 5, 2026

---

## Session 1 — Project Initialization

**User:** Can you init a project by pnpm installing a react+vite app in this folder, init git and immediately change the name and email of the git config to user.name=doonyby / user.email=doonyby@gmail.com. Then can git remote add origin git@github.com:Doonyby/webhook.git, commit and push up your initial commit with a comment of "Initializing webhook dev challenge".

**Assistant:** Scaffolded a React+Vite app with `pnpm create vite . --template react` (React 19, Vite 8), installed all 137 packages, initialized git with local identity set to `doonyby` / `doonyby@gmail.com`, added the remote, and committed 16 files with the message "Initializing webhook dev challenge". Pushed to `origin/main`.

---

## Session 2 — Webhook Education & Architecture Planning

**User:** Can you take a look at DROPLETREADME.md and WEBHOOK_DELIVERY.md? I've never built anything even close to a webhook, so I could use some education. How exactly is this webhook supposed to work? When the spec says "register a new webhook URL", does that mean when you visit a certain URL it hooks into the browser?

**Assistant:** Explained that a webhook is not browser-related — it's server-to-server HTTP communication. The analogy: instead of calling the pizza place every 2 minutes ("is my order ready?"), you give them your phone number and they call you. A webhook URL is your phone number. The challenge asks us to build the middle layer — the delivery infrastructure itself — similar to what Stripe or GitHub use under the hood.

The three roles: an **event source** that fires events at our service, **our service** which fans out delivery to all registered URLs, and **subscribers** who registered a URL to receive events.

---

**User:** So I can have a simple UI that generates/registers fake URLs with a /webhooks API call, and a button to send an event to a /events API call. The /webhooks endpoint saves a URL to memory and /events loops through the URLs and sends the event?

**Assistant:** Confirmed that mental model is exactly right. Sharpened a few details:
- `POST /webhooks` with body `{ "url": "..." }` → server stores it
- `POST /events` with body `{ "type": "...", "data": {...} }` → server loops through stored URLs and POSTs the payload to each
- Outlined what separates "it works" from a great solution: retries, parallel fan-out, delivery logs, HMAC signatures

---

## Session 3 — Detailed Feature Planning

**User:** Let's plan this out. I like the /server folder approach and self-contained test receivers. Let me try to build out a list: (1) UI with a button that registers 3 test URLs one by one, with saving/registered status messages, disabling at max 3. (2) A "Send Event" button with sending/sent states and a failure-only alert panel. (3) Express server with /webhooks, /events, /test-receiver1/2/3 endpoints with appropriate logging. test-receiver1 succeeds, test-receiver2 takes a couple retries, test-receiver3 always fails. (4) Retry logic with 3 attempts before giving up, and error messaging back to the UI for failures. Am I missing anything?

**Assistant:** Plan confirmed as solid. Added five gaps to fill:
1. **`concurrently`** to run Vite + Express with one command
2. **Vite proxy** for `/webhooks` and `/events` → no CORS config needed
3. **test-receiver2 retry specifics**: fail attempts 1–2, succeed on attempt 3 (deterministic, repeatable)
4. **Retry strategy**: 3 total attempts, 500ms between, sequential per URL
5. **Parallel vs sequential fan-out**: parallel across URLs, sequential retries within each URL

---

**User:** I like the parallel structure. But because of the async behavior with retries, should we use BullMQ/Redis to handle multiple events so we don't bog down the system? Maybe a worker to take events off the queue?

**Assistant:** Great instinct — queues are exactly how production webhook services work. Presented three options: (1) Full BullMQ + Redis (production-grade, needs Docker), (2) In-memory queue with worker (same pattern, no infrastructure), (3) Simple Promise.all inline.

**User selected:** In-memory async queue with worker.

Explained the resulting architecture: `POST /events` returns `202 Accepted` immediately and enqueues the event. A `setInterval` worker loop runs in the background, pulling events off the queue and fanning out in parallel. A new `GET /status/:eventId` endpoint lets the UI poll for completion. This is the correct production pattern — the API accepts work and the workers do the delivery.

---

## Session 4 — Implementation

The plan was confirmed and implementation proceeded across these todos:

1. **Dependencies** — Added `express`, `cors`, `concurrently` via pnpm. Added `"dev:all"` script to `package.json`.
2. **Vite proxy** — Added proxy config for `/webhooks`, `/events`, `/status` → `http://localhost:3001`.
3. **`server/index.js`** — Built the Express server with:
   - Three in-memory stores: `webhooks[]`, `eventQueue[]`, `results{}`
   - `deliverWithRetry()` helper: up to 3 attempts, 500ms delay, tracks `lastStatus`
   - Background worker (`setInterval` 100ms) with `Promise.allSettled` fan-out
   - All 6 endpoints: `POST /webhooks`, `POST /events`, `GET /status/:eventId`, and 3 test receivers
   - Detailed logging for every delivery attempt, retry, and final outcome
4. **`src/App.jsx`** — Built the UI with register section (sequential URL registration with saving/registered states), event send button (polls status until done), and failure panel.
5. **`src/App.css`** — Dark-themed UI with pulsing dot animations for in-progress states.

**End-to-end smoke test confirmed:**
```
receiver1 → 200 on attempt 1 (happy path)
receiver2 → 500, 500, 200 (retry demo working)
receiver3 → 500, 500, 500 → failure reported with lastStatus: 500
```

---

## Session 5 — Refinements

**User:** Update the README with run instructions and structure. Also change registration to be incremental — one click = one URL, not all three at once. That way users can test with 1, 2, or 3 subscribers.

**Assistant:**
- Rewrote `README.md` with run instructions, architecture diagram, API endpoint table, design decisions, and production considerations.
- Refactored `App.jsx` registration: replaced the array-of-statuses state with a single `registeredCount` (0–3). Each click registers the next URL. Button label dynamically shows "Add Subscriber N of 3". Send Event enabled after just 1 registration.

---

**User:** pnpm dev:all is working. Can you fix the README — it incorrectly says to use two separate terminals.

**Assistant:** Updated `README.md` to make `pnpm dev:all` the primary command. Two-terminal approach noted as optional.

---

## Session 6 — Code Review Round 1

**User:** /code-reviewer

**Reviewer findings (must-fix):**
1. `receiver2Attempts` race condition — global counter reset by worker, incremented by route handler. Concurrent events corrupt the count.
2. No `try/catch` in React fetch calls — buttons can freeze permanently if a request fails.
3. No `workerRunning` guard — two interval ticks can process events concurrently.

**Reviewer findings (should-fix):**
4. Dead code — `STATUS_IDLE`, `STATUS_SAVING`, `STATUS_SAVED` constants defined but unused after refactor.
5. No duplicate URL deduplication in `POST /webhooks`.
6. `setEventStatus('idle')` stale-closure race — 2-second timer can clobber a new send started during the window.
7. Missing `changeOrigin: true` in Vite proxy.
8. Unbounded in-memory growth (noted; acceptable for demo with comment).

**Nits:** `key={i}` → `key={f.url}`, add `"server"` script, comment on permissive `cors()`, include `enqueuedAt` in payload.

**User:** Yes please (fix all).

**Fixes applied to `server/index.js`:**
- `workerRunning` boolean flag in `setInterval` — sequential processing enforced with `try/finally`
- `receiver2HitsByCycle` Map replaces global counter — keyed by `X-Delivery-Cycle: eventId` header, fully isolated per cycle, deleted after delivery settles
- `POST /webhooks` returns 409 on duplicate URL
- `enqueuedAt` included in delivery payload
- In-memory growth comment added
- `cors()` permissive comment added

**Fixes applied to `src/App.jsx`:**
- Dead constants removed
- `handleRegister` wrapped in `try/catch/finally` — button never freezes
- `handleSendEvent` wrapped in `try/catch` — error state surfaced in UI
- Bounded polling loop: `MAX_POLL_ATTEMPTS = 30` (15 seconds max)
- `sendIdRef` stale-closure fix — 2s reset only fires if no newer send has started
- `key={f.url}` in failure list
- `BASE_URL` comment explaining why it's port 3001 (server-to-server, bypasses Vite proxy)

**Other fixes:**
- `changeOrigin: true` added to all Vite proxy entries
- `"server": "node server/index.js"` script added to `package.json`

---

## Session 7 — Queue Demo Enhancement

**User:** We can't truly test our queue system because the UI disables "Send Event" while a send is in progress. Can we remove that so rapid clicks test the real queue?

**Assistant:** Removed `eventStatus === 'sending'` from the button's `disabled` prop. Each click fires its own independent fetch + polling loop with a unique `event_id`. The `sendIdRef` mechanism already handles concurrent sends correctly — only the latest completed send resets the UI to idle. The server's `workerRunning` guard ensures the queue processes events sequentially, which is exactly the behavior being demonstrated.

---

## Session 8 — Code Review Round 2

**User:** /code-reviewer — review the fixes and the concurrent-send change.

**Reviewer findings:** All 14 fixes correctly and completely applied. The concurrent-send change is logically correct — `sendIdRef` handles it properly. One remaining gap:

**`handleRegister` ignores HTTP error responses** — `setRegisteredCount` fires even on 4xx responses, causing UI/server state divergence if the server returns 409 or 400.

**User:** Yes please (fix it).

**Fix applied:** Added `if (!res.ok) throw new Error(...)` check before `setRegisteredCount(c => c + 1)`.

---

## Summary of AI-Assisted Decisions

| Decision | Rationale |
|---|---|
| In-memory queue + background worker | Shows production queue/worker pattern without requiring Redis/Docker as a dependency |
| `GET /status/:eventId` polling | Correct production pattern — decouples HTTP acceptance from async delivery |
| `X-Delivery-Cycle` header for receiver2 | Isolates attempt counts per event, eliminating the global counter race condition |
| `workerRunning` boolean guard | Makes worker truly sequential using Node's event loop atomicity |
| `sendIdRef` for UI | Prevents stale async closures from clobbering newer send state |
| Incremental URL registration | Lets demo operator show 1, 2, or 3 subscriber scenarios without resetting |
| Parallel fan-out with sequential retries | Correct production semantics — slow subscribers don't block healthy ones |
| Send Event never disabled | Enables real queue depth demonstration — fire rapidly and watch events process in order |
