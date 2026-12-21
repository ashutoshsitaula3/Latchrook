import { test } from 'node:test'
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { summarizeTrials, resultCode } from '../src/verify.js'
import assert from 'node:assert/strict'
function temp(t) {
  const base = mkdtempSync(tmpdir() + '/latchrook-release-')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  return base
}
test('minimum overlap never hides missing evidence', () => {
  const decide = (...values) =>
    resultCode([
      summarizeTrials(
        values.map((verdict) => ({ verdict })),
        true,
        3,
      ),
    ])
  assert.equal(decide('pass', 'na', 'pass', 'na', 'pass'), 0)
  assert.equal(decide('pass', 'pass', 'na'), 2)
  assert.equal(decide('pass', 'pass', 'pass', 'inconclusive'), 2)
  assert.equal(decide('fail', 'na', 'pass'), 1)
})
test('live server blocks destructive pruning and releases its lock', async (t) => {
  const env = { ...process.env, DATA_DIR: temp(t), PORT: '0' }
  const server = spawn(process.execPath, ['server.js'], { env })
  t.after(() => server.kill())
  await once(server.stdout, 'data')
  const prune = () => spawnSync(process.execPath, ['prune.js', '--apply'], { env, encoding: 'utf8' })
  const blocked = prune()
  assert.match(blocked.stderr, /Data directory in use/)
  assert.notEqual(blocked.status, 0)
  server.kill()
  await once(server, 'close')
  assert.equal(prune().status, 0)
})
test('CLI init, validation, JUnit and annotations', async (t) => {
  const dir = temp(t)
  const config = dir + '/lab.json'
  const invoke = (...args) => spawnSync(process.execPath, ['cli.js', ...args], { encoding: 'utf8' })
  assert.equal(invoke('--init', '--config', config).status, 0)
  assert.equal(invoke('--init', '--config', config).status, 2)
  assert.match(invoke('--config', config, '--min-overlapped', '0').stderr, /--min-overlapped/)
  const server = spawn(process.execPath, ['examples/receiver.js', 'unique'], {
    env: { ...process.env, PORT: '0' },
  })
  t.after(() => server.kill())
  const base = String((await once(server.stdout, 'data'))[0]).trim()
  const run = invoke(
    base + '/orders',
    base + '/count',
    '--concurrency',
    '2',
    '--junit',
    dir + '/test.xml',
    '--annotations',
  )
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stderr, /::notice/)
  assert.match(readFileSync(dir + '/test.xml', 'utf8'), /failures="0" errors="0"/)
  const report = JSON.parse(run.stdout)
  assert.ok(report.rows[3].noDuplicate >= 3)
  const retry = report.rows[3]
  assert.equal(retry.na, retry.trials.filter(t => t.verdict === 'na').length)
  const injected = summarizeTrials([{ verdict: 'na' }, ...Array(3).fill({ verdict: 'pass' })], true, 3)
  assert.equal(injected.na, 1)
  assert.equal(injected.verdict, 'pass')
})
test('5 ms stale read exits 1, 16 ms unique index exits 0, crashed claim exits 1', () => {
  const lines = execFileSync(process.execPath, ['examples/check.js'], { encoding: 'utf8' })
  assert.match(lines, /naive . exit 1/)
  assert.match(lines, /unique . exit 0/)
  assert.match(lines, /claim-first . exit 1/)
})
