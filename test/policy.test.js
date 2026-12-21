import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { fixture } from '../checks/adaptive.js'
import { zeroEventReference, summarizeTrials } from '../src/verify.js'
const run = promisify(execFile)
test('default CLI stops before a fourth trial without timing and points to instrumentation', async () => {
  await fixture(
    'stale-latent',
    async ({ targets, probe }) => {
      const result = await run(process.execPath, ['cli.js', ...targets, probe, '--annotations']).catch(
        (e) => e,
      )
      const report = JSON.parse(result.stdout)
      assert.equal(result.code, 2)
      assert.equal(report.stopReason, 'missing-receiver-timing')
      assert.deepEqual(report.roundsUsed, [1, 1, 1])
      assert.equal(report.minOverlapped, 3)
      assert.match(result.stderr, /Adding timing to a probe/)
      assert.match(result.stderr, /::error title=Latchrook Concurrent/)
      const opt = await run(process.execPath, [
        'cli.js',
        ...targets,
        probe,
        '--allow-relay-only',
        '--annotations',
      ])
      assert.equal(JSON.parse(opt.stdout).exitCode, 0)
      assert.match(opt.stderr, /::warning title=Latchrook Concurrent/)
    },
    true,
  )
})
test('conflicting evidence flags fail before dispatch', async () => {
  await assert.rejects(
    run(process.execPath, [
      'cli.js',
      'http://localhost:1',
      '--require-receiver-timing',
      '--allow-relay-only',
    ]),
    (e) => e.code === 2 && e.stderr.includes('Cannot combine'),
  )
})
test('zero-event reference is conditional and never shown for relay-only or failed cases', () => {
  assert.throws(() => zeroEventReference(0))
  assert.ok(Math.abs(zeroEventReference(3) - 0.63159685) < 1e-7)
  const trial = { verdict: 'pass', evidence: 'receiver', receiverOverlap: true }
  const ts = Array(3).fill(trial)
  const row = summarizeTrials(ts, true, 3)
  assert.match(row.label, /63.2%/)
  assert.equal(summarizeTrials([...ts, { verdict: 'fail' }], true, 3).referenceUpper95, null)
  assert.equal(
    summarizeTrials([...ts, { verdict: 'pass', evidence: 'relay' }], true, 3).referenceUpper95,
    null,
  )
  assert.equal(summarizeTrials(ts, false, 3).referenceUpper95, null)
})
