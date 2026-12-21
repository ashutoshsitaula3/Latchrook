import { DatabaseSync } from 'node:sqlite'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { realpathSync, statSync } from 'node:fs'

const exec = promisify(execFile)

// Neither table nor column accepts SQL expressions. Values are bound separately.
export function sqliteCounter(file, table = 'orders', column = 'event') {
  if (![table, column].every(s => /^[A-Za-z_][A-Za-z_0-9]*$/.test(s)))
    throw Error('Invalid SQLite identifier')
  const db = new DatabaseSync(realpathSync(file), {
    readOnly: true, enableDoubleQuotedStringLiterals: false, timeout: 500,
  })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
    const stmt = db.prepare(`SELECT count(*) AS count FROM "${table}" WHERE "${column}"=?`)
    return { read: id => stmt.get(id), close: () => db.close() }
  } catch (error) {
    db.close()
    throw error
  }
}

// A trusted helper is a local program, never a command supplied by a receiver.
export function commandCounter(file, timeout = 1500, input) {
  const script = realpathSync(file)
  const data = input ? realpathSync(input) : null
  if (!statSync(script).isFile() || (data && (!statSync(data).isFile() || data.includes('*')))) throw Error('Use a literal input path')
  const args = data ? ['--permission', '--allow-fs-read=' + data, script] : ['--permission', script]
  return async id => {
    const { stdout } = await exec(process.execPath, [...args, id, ...(data ? [data] : [])], {
      env: {}, timeout, killSignal: 'SIGKILL', maxBuffer: 4096, shell: false,
    })
    if (!/^\d+$/.test(stdout.trim())) throw new SyntaxError('Expected an integer count')
    return { count: Number(stdout.trim()) }
  }
}

// Return only fixed codes. Exceptions may include local paths, SQL or payloads.
export function probeIssue(error, kind) {
  if (error?.name === 'TimeoutError' || error?.killed) return 'timeout'
  if (error instanceof SyntaxError) return 'malformed'
  if (kind === 'sqlite' || error?.code?.startsWith?.('ERR_SQLITE')) return 'database'
  if (kind === 'command') return 'helper'
  if (Number.isInteger(error?.httpStatus)) return 'http-' + error.httpStatus
  return 'connection'
}

export async function observe(read, kind) {
  try {
    const sample = await read()
    if (sample === undefined) return { probeError: 'empty' }
    if (!Number.isSafeInteger(sample?.count) || sample.count < 0) return { probeError: 'malformed' }
    return { sample }
  } catch (error) {
    return { probeError: probeIssue(error, kind) }
  }
}

// At least two reads separated by the stability window. Bound changing probes.
// A duplicate is positive evidence even if a later read would hide it.
export async function settle(read, ms = 30, kind) {
  if (!Number.isInteger(ms) || ms < 1 || ms > 2000) throw Error('Invalid stability window')
  const counts = []
  let previous, since
  for (let i = 0; i < 8; i++) {
    const { sample, probeError } = await observe(read, kind)
    if (probeError) return { counts, status: 'unavailable', probeError }
    counts.push(sample.count)
    if (sample.count > 1) return { counts, sample, status: 'duplicate' }
    const now = performance.now()
    const key = JSON.stringify([sample.count, sample.confirmedLost === true, sample.windows, sample.clock])
    if (key !== previous) {
      since = now
      previous = key
    } else if (now - since >= ms) return { counts, sample, status: 'stable' }
    if (i < 7) await wait(Math.max(1, Math.ceil((ms - (now - since)) / 2)))
  }
  return { counts, status: 'unstable' }
}
