import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fixture } from '../checks/adaptive.js'
import { verify, probeTiming } from '../src/verify.js'
async function cli(...args) {
  const child = spawn(process.execPath, ['cli.js', ...args])
  let out = '',
    err = ''
  child.stdout.on('data', (c) => (out += c))
  child.stderr.on('data', (c) => (err += c))
  const [exit] = await once(child, 'close')
  return { exit, err, report: out ? JSON.parse(out) : null }
}

test('multi-target clock policy rejects ambiguous timing', () => {
  const windows = [
    [1, 5],
    [2, 6],
  ]
  for (const clock of [undefined, 'monotonic', ['epoch-ms', 'local']]) {
    const t = probeTiming({ windows, clock }, true)
    assert.equal(t.receiverOverlap, null)
    assert.equal(t.windowStatus, 'incompatible-clock')
  }
  assert.equal(probeTiming({ windows, clock: 'epoch-ms' }, true).receiverOverlap, true)
  assert.equal(probeTiming({ windows }, false).receiverOverlap, true)
})

test('relay fallback warns once and strict mode refuses uninstrumented rounds', async () => {
  await fixture(
    'unique',
    async ({ targets, probe }) => {
      const args = [...targets, probe, '--rounds', '6', '--annotations']
      const fixed = await cli(...args)
      assert.equal(fixed.exit, 2)
      const a = await cli(...args, '--allow-relay-only')
      assert.equal(a.exit, 0)
      assert.match(a.err, /::warning title=Latchrook Concurrent/)
      assert.equal(a.err.match(/Receiver concurrency is unverified/g).length, 1)
      const b = await cli(...args, '--require-receiver-timing')
      assert.equal(b.exit, 2)
      assert.equal(b.report.rows[2].unknown, 1)
      assert.equal(b.report.rows.length, 3)
      assert.match(b.err, /::error title=Latchrook Concurrent/)
    },
    true,
  )
})

test('auto stops on confirmed failure even without timing', async () => {
  await fixture(
    'stale-barrier',
    async (cfg) => {
      const r = await verify({ ...cfg, rounds: 'auto', requireReceiverTiming: true }, 'custom')
      assert.equal(r.exitCode, 1)
      assert.equal(r.rows.at(-1).failed, 1)
      assert.equal(r.rows.length, 3)
    },
    true,
  )
})

test('auto caps disjoint windows and reports actual rounds', async () => {
  await fixture('stale-latent', async (cfg) => {
    const r = await cli(...cfg.targets, cfg.probe)
    assert.equal(r.exit, 2)
    assert.deepEqual(r.report.roundsUsed, [1, 1, 60, 60])
    assert.equal(r.report.minOverlapped, 3)
  })
})
test('repeated targets route across separate workers with a common count probe', async () => {
  await fixture('sync-two-instance', async ({ targets, probe }) => {
    const r = await cli(
      '--target',
      targets[0],
      '--target',
      targets[1],
      '--probe',
      probe,
      '--rounds',
      '1',
      '--require-receiver-timing',
    )
    assert.ok([1, 2].includes(r.exit))
    const row = r.report.rows[2]
    assert.equal(row.evidence, 'receiver')
    assert.deepEqual(
      row.attempts.map((a) => a.instance),
      [1, 2, 1, 2, 1, 2],
    )
    assert.equal(row.clock, 'epoch-ms')
  })
})
test('every repeated target is loopback validated before delivery', async () => {
  const r = await cli('--target', 'http://127.0.0.1:1', '--target', 'https://example.org')
  assert.equal(r.exit, 2)
  assert.match(r.err, /Target must be a local/)
})
