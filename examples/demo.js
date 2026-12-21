// Exercise the installed CLI and live SQLite receivers in an isolated workspace.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cwd = mkdtempSync(join(tmpdir(), 'latchrook-'))
const local = path => fileURLToPath(new URL(path, import.meta.url))
async function experiment(unique, id) {
  const db = join(cwd, unique ? 'protected.sqlite' : 'broken.sqlite')
  const server = spawn(process.execPath, [local('./shop.js'), db, ...(unique ? ['--unique'] : [])],
    { cwd, env: { PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const closed = once(server, 'close')
  try {
    const url = await Promise.race([
      once(server.stdout, 'data').then(([line]) => String(line).trim()),
      closed.then(() => { throw Error('Demo receiver failed to start') }),
    ])
    async function run(...args) {
      const result = await promisify(execFile)(process.execPath,
        [local('../cli.js'), ...args, url, '--sqlite', db], { cwd, timeout: 15000 }).catch(error => error)
      assert.equal(result.code, unique ? 2 : 1, result.stderr)
      const report = JSON.parse(result.stdout)
      assert.equal(report.exitCode, result.code)
      return report
    }
    if (!unique) {
      const found = await run('search', '--concurrency', '6', '--seed', '7')
      assert.equal(found.rows[0].count, 6)
      assert.equal(found.reduced.order.length, 2)
      console.log('1  Broken shop    6 deliveries → 6 orders for one event')
      console.log('2  Reduction      ' + found.reductionRequests + ' extra deliveries across ' +
        found.reductionTrials + ' fresh events → saved a two-request schedule')
      id = found.run
    }
    const replay = await run('replay-run', id)
    assert.equal(replay.rows[0].count, unique ? 1 : 2)
    assert.equal(replay.deliveryAttempts, 2)
    console.log(unique ? '4  Unique index   2 deliveries → 1 order   · exit 2, timing unavailable'
      : '3  Reproduction   2 deliveries → 2 orders  · exit 1, duplicate confirmed')
    return id
  } finally {
    server.kill()
    await closed
  }
}
try {
  await experiment(true, await experiment(false))
  console.log('The unique index prevented a second insert in this sample. Counts alone cannot prove overlap.')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
