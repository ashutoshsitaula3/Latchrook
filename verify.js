import { randomUUID } from 'node:crypto'
import { signed, localUrl, outgoing } from './wire.js'
import { exchange } from './relay.js'

export const scripts = [
  { name: 'Sequential duplicate', steps: ['send', 'send'] },
  { name: 'Lost response', steps: ['drop', 'retry'] },
  { name: 'Concurrent duplicates', steps: ['parallel'], race: true },
  { name: 'Overlapping retry', steps: ['drop', 'retry'], race: true, offset: true },
]
const offsets = [0, 1, 2, 5, 10, 25],
  levels = [6, 2, 20]
const ok = (n) => n >= 200 && n < 300

// Compare intervals only within one receiver clock. Touching endpoints do not overlap.
export function timing(windows) {
  if (windows === undefined) return { receiverOverlap: null, windowStatus: 'absent' }
  if (
    !Array.isArray(windows) ||
    windows.length > 64 ||
    !windows.every((w) => Array.isArray(w) && w.length === 2 && w.every(Number.isFinite) && w[0] <= w[1])
  )
    return { receiverOverlap: null, windowStatus: 'invalid' }
  const receiverOverlap = windows.some(([a, b], i) =>
    windows.slice(i + 1).some(([c, d]) => Math.max(a, c) < Math.min(b, d)),
  )
  return { receiverOverlap, windowStatus: 'reported', windows }
}

export async function trial(config, kind, index, n = 0) {
  const external = kind === 'custom',
    script = scripts[index]
  const id = 'test_' + randomUUID()
  const body = config.template
    ? config.template.replaceAll('{{event_id}}', id)
    : JSON.stringify({
        id,
        type: 'order.created',
        data: { order_id: id, item: 'Replay test', quantity: 1 },
      })
  if (config.template && !config.template.includes('{{event_id}}'))
    throw Error('Include {{event_id}} in the body template')
  const offset = script.offset ? (config.offset ?? offsets[n % 6]) : null
  const steps = index === 2 ? Array(config.concurrency ?? levels[n % 3]).fill('parallel') : script.steps
  let seed = ((config.seed ?? 7) + n * 997 + index * 17) >>> 0
  const plans = steps.map((step, i) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    const delay = Math.floor((seed / 4294967296) * ((config.delay ?? 0) + 1))
    const shop = kind === 'shared' && i % 2 ? config.second : config.shop
    return {
      step,
      body,
      delay,
      url: external ? localUrl(config.target) : shop + '/fixture',
      headers: external
        ? outgoing(config, id, body)
        : {
            'content-type': 'application/json',
            'idempotency-key': id,
            ...signed(config.secret, body, randomUUID(), kind),
          },
    }
  })
  const attempts = await exchange(plans, offset)
  let observed = timing()
  let count = null,
    confirmedLost = false
  if (!external || config.probe) {
    try {
      const endpoint = new URL(external ? localUrl(config.probe) : config.shop + '/probe')
      const opts = { redirect: 'manual', signal: AbortSignal.timeout(2000) }
      if (external) endpoint.searchParams.set('event_id', id)
      else
        Object.assign(opts, {
          method: 'POST',
          body,
          headers: signed(config.secret, body, randomUUID(), kind),
        })
      const res = await fetch(endpoint, opts)
      if (res.ok) {
        const observation = await res.json()
        observed = timing(observation.windows)
        const value = observation.count
        confirmedLost = value === 0 && observation.confirmedLost === true
        if (Number.isSafeInteger(value) && value >= 0) count = value
      } else await res.body?.cancel()
    } catch {}
  }
  const overlapMs = Math.max(
    0,
    Math.round(
      (Math.min(...attempts.map((a) => a.end ?? 0)) -
        Math.max(...attempts.map((a) => a.forwarded ?? Infinity))) *
        1000,
    ) / 1000,
  )
  const relayOverlap = overlapMs > 0
  const evidence = observed.receiverOverlap === null ? 'relay' : 'receiver'
  // Receiver timing may disqualify a round, never rescue insufficient relay evidence.
  const overlap = relayOverlap && observed.receiverOverlap !== false
  const complete = attempts.every((a) => ok(a.receiver) && (a.step === 'drop' ? !a.sender : ok(a.sender)))
  const qualified = count === 1 && complete && (!script.race || overlap)
  const notApplicable = script.race && !overlap && complete && count === 1
  const signal = attempts.some((a) => !a.receiver)
    ? 'Incomplete responses'
    : new Set(attempts.map((a) => a.receiver)).size === 1
      ? 'Same HTTP status'
      : 'Different HTTP statuses'
  const reason = confirmedLost
    ? 'Probe confirmed lost work.'
    : count > 1
      ? 'Repeated side effects observed.'
      : !complete
        ? 'Missing or unsuccessful response.'
        : count === null
          ? 'No valid probe count.'
          : !count
            ? 'No effect observed yet.'
            : script.race && !overlap
              ? 'Required overlap not measured.'
              : 'One effect observed.'
  return {
    id,
    name: script.name,
    attempts,
    offset,
    ...observed,
    evidence,
    relayOverlap,
    overlapMs,
    overlap,
    count,
    signal,
    reason,
    confirmedLost,
    label:
      (confirmedLost
        ? 'Lost work confirmed'
        : count > 1
          ? 'Duplicate found'
          : qualified
            ? 'No duplicate observed'
            : notApplicable
              ? 'Not applicable'
              : 'Inconclusive') + (script.race ? ' · ' + sourceLabel([observed]) : ''),
    verdict: count > 1 || confirmedLost ? 'fail' : qualified ? 'pass' : notApplicable ? 'na' : 'inconclusive',
  }
}

function sourceLabel(trials) {
  const n = trials.filter((t) => t.receiverOverlap != null).length
  const source =
    n === 0
      ? 'relay overlap only'
      : n === trials.length
        ? 'receiver timing'
        : n + ' receiver timed, ' + (trials.length - n) + ' relay overlap only'
  return source + (trials.some((t) => t.windowStatus === 'invalid') ? ' · invalid windows ignored' : '')
}
export function summarizeTrials(trials, race, minimum) {
  const n = (verdict) => trials.filter((t) => t.verdict === verdict).length
  const clear = n('pass'),
    failed = n('fail'),
    unknown = n('inconclusive'),
    na = n('na')
  const lost = trials.filter((t) => t.confirmedLost).length
  const required = race ? minimum : trials.length
  const verdict = failed ? 'fail' : unknown || clear < required ? 'inconclusive' : 'pass'
  const label = failed
    ? lost
      ? 'Lost work confirmed'
      : 'Duplicate found'
    : unknown
      ? 'Inconclusive · missing evidence'
      : clear < required
        ? 'Inconclusive · insufficient overlap'
        : 'No duplicate observed in ' +
          clear +
          (race ? ' overlapped' : '') +
          ' round' +
          (clear === 1 ? '' : 's')
  return {
    ...(trials.find((t) => t.verdict === verdict) || trials[0]),
    verdict,
    label: label + (race ? ' · ' + sourceLabel(trials) : ''),
    evidence: trials.every((t) => t.evidence === 'receiver')
      ? 'receiver'
      : trials.some((t) => t.evidence === 'receiver')
        ? 'mixed'
        : 'relay',
    relayOverlapRounds: trials.filter((t) => t.relayOverlap).length,
    receiverOverlapRounds: trials.filter((t) => t.receiverOverlap).length,
    receiverTimedRounds: trials.filter((t) => t.receiverOverlap != null).length,
    required,
    failed,
    lost,
    clear,
    noDuplicate: clear,
    overlapped: trials.filter((t) => t.overlap).length,
    na,
    unknown,
    trials,
  }
}
export function resultCode(rows) {
  return rows.some((r) => r.failed) ? 1 : rows.some((r) => r.verdict !== 'pass') ? 2 : 0
}
export async function verify(config, kind = 'atomic') {
  const rounds = config.rounds ?? 1
  const minOverlapped = config.minOverlapped ?? Math.min(3, rounds)
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 60) throw Error('Choose 1–60 rounds')
  const rows = []
  for (let i = 0; i < scripts.length; i++) {
    const trials = []
    for (let n = 0; n < rounds; n++) trials.push(await trial(config, kind, i, n))
    rows.push(summarizeTrials(trials, scripts[i].race, minOverlapped))
  }
  return {
    run: randomUUID(),
    kind,
    rounds,
    minOverlapped,
    at: Date.now(),
    seed: config.seed ?? 7,
    delay: config.delay ?? 0,
    exitCode: resultCode(rows),
    rows,
  }
}
