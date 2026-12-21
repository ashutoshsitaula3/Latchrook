// Capture only fresh synthetic fixtures. Never bundle the user's working database.
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { summarize } from '../public/trace.js'

const gates = JSON.parse(
  execFileSync(process.execPath, ['examples/gates.js', '--json'], { encoding: 'utf8' }),
)
const temp = mkdtempSync(tmpdir() + '/capture-')
const server = spawn(process.execPath, ['server.js'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, PORT: '0', DATA_DIR: temp, WEBHOOK_URL: '', PROBE_URL: '', RETRY_MS: '3000' },
})
try {
  const origin = String((await once(server.stdout, 'data'))[0])
    .trim()
    .split(' ')
    .at(-1)
  async function request(path, body) {
    const response = await fetch(
      origin + '/api/' + path,
      body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {},
    )
    if (!response.ok) throw Error('Failed to capture ' + path)
    return response.json()
  }
  const verify = {}
  for (const kind of ['atomic', 'racy', 'shared']) verify[kind] = await request('verify', { kind, rounds: 6 })
  const demo = (await request('demo', {})).id
  const runs = {},
    traces = {}
  for (const copies of [10, 25, 50, 100]) {
    runs[copies] = (await request('burst', { copies })).id
    // Isolate each run from the next.
    for (let n = 0; n < 150; n++) {
      await wait(150)
      const trace = await request('event?id=' + runs[copies])
      if (!summarize(trace).pending) break
    }
  }
  const overview = await request('overview')
  for (const event of overview.events) traces[event.id] = await request('event?id=' + event.id)
  for (const id of Object.values(runs)) {
    if (!summarize(traces[id]).passed) throw Error('Failed verification for ' + id)
  }
  const data = JSON.stringify({ demo, runs, traces, overview, verify, gates }).replaceAll('<', '\\u003c')
  const read = (file) => readFileSync('public/' + file, 'utf8')
  const js = read('trace.js') + '\n' + read('app.js').replace(/^import .*trace\.js.*$/m, '')
  const html = read('index.html')
    .replace(/<link [^>]*style\.css[^>]*>/, () => '<style>' + read('style.css') + '</style>')
    .replace(
      /<script [^>]*app\.js[^>]*><\/script>/,
      () =>
        '<script id="snapshot" type="application/json">' +
        data +
        '</script><script type="module">' +
        js +
        '</script>',
    )
  writeFileSync('Latchrook-Preview.html', html)
  console.log('Verified and saved four recorded runs.')
} finally {
  if (server.kill()) await once(server, 'exit')
  rmSync(temp, { recursive: true, force: true })
}
