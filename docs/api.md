# Workbench internals

## Architecture

```mermaid
flowchart TD
 A[Dashboard] --> B[API and supervisor]
 B --> Q[(SQLite queue and reports)]
 Q --> W[Two workers]
 W --> R[Loopback relay]
 B --> V[Verify runner]
 V --> R
 R --> S[Local receivers]
 S --> D[(Shop and test effects)]
 V --> P[Count probe]
 P --> D
```

The supervisor starts two worker processes with three active slots apiece and two local receiver processes. Background workers claim jobs under short SQLite write transactions. Each claim has a 10-second lease token. After expiration a different worker can reschedule that job. An old token cannot overwrite the new result. The supervisor backs off worker restarts up to 30 seconds. Restart the app if a receiver exits.

Network errors, 408, 429 and 5xx responses use exponential backoff. Defaults are RETRY_MS=3000, MAX_ATTEMPTS=4 and JITTER=0.15. Set JITTER=0 for repeatable scheduling. After the final failure the job is marked dead. The offline scenario supports a one-job recovery with the shop restored. The original dead job stays visible. The internal shop authenticates requests with a private HMAC protocol and a 60-second timestamp tolerance. Regular shop orders and receipts are committed together. Both the queue and Verify use relay.js to drop actual replies. The queue's shop-specific first-reply rule is independent of Verify's scripted drop.

## API and storage

| Method | Route | Purpose |
| --- | --- | --- |
| POST | /api/events | Create a job with mode and data containing order_id, item and quantity |
| POST | /api/resend or /api/recover | Supply an existing event id |
| POST | /api/burst or /api/demo | Supply copies (10, 25, 50, 100) or an empty object for the demo |
| POST | /api/verify | kind atomic, racy, shared or configured custom. rounds 1, 3 or 6, delay 0–50 ms and seed |
| GET | /api/runs or /api/run?id=… | Latest 50 run summaries or one full report |
| GET | /api/overview or /api/event?id=… | Recent events, saved orders or one trace |
| GET | /api/stream | Server-sent notifications trigger dashboard refreshes |

POST requests require application/json. Optional Idempotency-Key values are scoped to the route for 24 hours. Reusing a key with changed normalized input returns 409. Verify caches completed results. Overlapping runs can receive 409 while another run is active. An interruption before a report commits can lead to a new run on retry. The raw API retains the legacy verdict field for v3 clients. For compatibility, verdict=pass and clear remain machine fields. Read label, noDuplicate, na, unknown, lost and failed together. New CLI reports use descriptive verdicts. Earlier saved runs keep the original measurement rules.

Run one application per DATA_DIR, default data/. Stop before upgrading and back up both databases. The versioned SQLite migrations accept older schemas and refuse queue versions above 5 and receiver versions above 4. Use `npm run prune -- --days 30` for a dry run. A separate SQLite exclusive lock blocks simultaneous apply and server operation, and the operating system releases it on process exit. With the server stopped, append `--apply` to remove matching completed history, receipts, old reports, expired keys and old shared fixture records. Active jobs and the order ledger are retained. Expired keys also clear lazily on keyed operations. Pruning the two databases is not globally atomic. There is no automatic purge of the order ledger.
