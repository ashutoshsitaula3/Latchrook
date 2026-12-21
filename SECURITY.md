# Security and supported use

Latchrook is intended for one trusted user on a development machine. The current 5.x line is the maintained release. The browser demo is a recorded, self-contained HTML file.

## Boundaries

- The local HTTP API has no user accounts. Browser host and origin checks are additional safeguards. Local processes can still call the API. Do not forward the port, expose it on a public interface or deploy the backend on a shared host.
- Local HTTP only. Redirects are disabled. A loopback service can itself trigger real downstream work. Use a disposable receiver and synthetic orders. Never use production secrets.
- Only internal shop requests use the private application signing protocol. The CLI can sign synthetic events with disposable keys. Keep private config files out of version control and prefer environment variables over command-line secrets.
- A receiver's probe is trusted to count committed business effects. A wrong, stale or dishonest probe can mislead the report. A zero observation on its own cannot establish a lost write.
- Reports contain timing information and synthetic identifiers. Review any export before sharing. The Pages workflow publishes a new isolated capture, with no live API or database.
- Back up both SQLite files before upgrades or pruning. The directory lock prevents simultaneous destructive pruning and server operation. It does not guard against unrelated applications modifying the files.

## Reporting

Use GitHub private vulnerability reporting if enabled. Otherwise contact the maintainer privately before publishing sensitive details. Include the affected version, operating system, expected behavior and a minimal synthetic reproduction. Do not send access tokens, database dumps or real webhook payloads.

## Probes

Use an isolated database copy or disposable local store. SQLite counters use a read-only connection and bound event IDs. Never run an untrusted helper. A command probe is user-supplied code running locally. Node permissions and a timeout limit accidents but do not sandbox malicious code or guarantee that a helper cannot access a network. Select a single input file, never an entire directory. HTTP probes must be side-effect free. Saved plans omit URLs and secrets, but exported evidence can still contain sensitive operational details.
