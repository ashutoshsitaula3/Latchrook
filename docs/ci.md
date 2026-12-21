# Check a local receiver in GitHub Actions

Use an isolated test server with a count probe and genuine timing windows. The following steps run the included unique-index fixture after checkout and Node 24 setup. Replace the fixture with your own local server when ready.

```yaml
- name: Check webhook retries
  shell: bash
  run: |
    PORT=4000 node examples/receiver.js unique &
    pid=$!
    trap 'kill "$pid" 2>/dev/null || true' EXIT
    curl --retry 10 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:4000/count?event_id=ready
    node cli.js http://127.0.0.1:4000/orders http://127.0.0.1:4000/count --annotations --junit result.xml
```

Both exit 1 and exit 2 stop the job. A warning-only override is inappropriate for a strict gate.
