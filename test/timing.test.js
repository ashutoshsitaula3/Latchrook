import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { timing, trial, summarizeTrials, resultCode } from '../src/verify.js'

test('receiver clock requires positive intersection between two valid intervals', () => {
  for (const w of [
    null,
    'bad',
    [[2, 1]],
    [[0, NaN]],
    [[0, Infinity]],
    [[1, '2']],
    [[1, 2, 3]],
    Array(65).fill([0, 2]),
  ]) {
    assert.deepEqual(timing(w), { receiverOverlap: null, windowStatus: 'invalid' })
  }
  assert.equal(timing(undefined).windowStatus, 'absent')
  for (const w of [
    [],
    [[0, 1]],
    [
      [1, 2],
      [0, 1],
    ],
    [
      [0, 2],
      [1, 1],
    ],
  ])
    assert.equal(timing(w).receiverOverlap, false)
  assert.equal(
    timing([
      [8, 9],
      [4, 8],
      [5, 6],
    ]).receiverOverlap,
    true,
  )
  assert.equal(timing(Array(64).fill([0, 1])).receiverOverlap, true)
})

test('receiver windows qualify or veto a race, with explicit fallback for malformed probes', async (t) => {
  let observation
  const server = createServer((req, res) => {
    req.resume()
    if (req.method === 'GET') return res.end(JSON.stringify(observation))
    setTimeout(() => res.end(), 20)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const target = 'http://127.0.0.1:' + server.address().port
  const attempt = async (windows, count = 1) => {
    observation = { windows, count }
    return trial({ target, probe: target, concurrency: 2 }, 'custom', 2)
  }
  const yes = await attempt([
    [0, 2],
    [1, 3],
  ])
  const no = await attempt([
    [0, 1],
    [1, 2],
  ])
  const absent = await attempt()
  const bad = await attempt([[2, 1]])
  const summarize = (...ts) => summarizeTrials(ts, true, 3)
  const code = (...ts) => resultCode([summarize(...ts)])
  assert.equal(no.relayOverlap, true)
  assert.equal(no.receiverOverlap, false)
  assert.equal(no.verdict, 'na')
  assert.equal(yes.evidence, 'receiver')
  assert.equal(code(yes, yes, no), 2)
  assert.equal(code(yes, yes, yes), 0)
  assert.equal(code(yes, yes, yes, await attempt([], 0)), 2)
  assert.equal(code(await attempt([], 2)), 1)
  assert.equal(code(absent, bad, yes), 0)
  assert.equal(summarize(absent, bad, yes).evidence, 'mixed')
  assert.match(summarize(absent, bad, yes).label, /invalid windows ignored/)
  assert.match(absent.label, /relay overlap only/)
  assert.equal(bad.receiverOverlap, null)
  const dir = mkdtempSync(tmpdir() + '/timing-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  observation = { count: 1 }
  const xml = dir + '/result.xml'
  const cli = spawn(process.execPath, [
    'cli.js',
    target,
    target,
    '--allow-relay-only',
    '--junit',
    xml,
    '--annotations',
  ])
  let stdout = '',
    stderr = ''
  cli.stdout.on('data', (x) => (stdout += x))
  cli.stderr.on('data', (x) => (stderr += x))
  assert.equal((await once(cli, 'close'))[0], 0)
  for (const s of [stdout, stderr, readFileSync(xml, 'utf8')]) assert.match(s, /relay overlap only/)
})
