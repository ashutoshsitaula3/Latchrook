import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { trial, summarizeTrials, resultCode } from './verify.js'

export function schedules(seed, size, targets, maxCopies = 12, jitter = 8) {
  let state = seed >>> 0
  const pick = n => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state * n / 4294967296)
  }
  return Array.from({ length: size }, (_, i) => {
    const count = i === 0 ? maxCopies : 2 + pick(maxCopies - 1)
    const start = pick(targets)
    const order = Array.from({ length: count }, (_, k) => (start + k) % targets)
    for (let k = count - 1; k > 0; k--) {
      const j = pick(k + 1)
      ;[order[k], order[j]] = [order[j], order[k]]
    }
    const delays = order.map(() => i === 0 ? 0 : pick(jitter + 1))
    const offset = i === 0 ? 0 : pick(jitter + 1)
    return { order, delays, offset }
  })
}

function validate(s, targets) {
  const times = n => Number.isInteger(n) && n >= 0 && n <= 1000
  if (!Array.isArray(s?.order) || !Array.isArray(s.delays) || s.order.length < 2 ||
      s.order.length > 50 || s.delays.length !== s.order.length ||
      !s.order.every(n => Number.isInteger(n) && n >= 0 && n < targets) ||
      !s.delays.every(times) || !times(s.offset)) throw Error('Invalid schedule')
  return s
}

// Keep a reduction only after two fresh events reproduce the same failure.
// Minimize the number of sends first, then try eliminating all delays.
export async function reduceFailure(original, reproduces, decisions = []) {
  let best = original, attempts = 0
  async function accept(candidate) {
    if (++attempts > 64) return false
    for (let trial = 1; trial <= 2; trial++) {
      const result = await reproduces(candidate)
      if (result !== true) {
        decisions.push({ candidate, accepted: false, trials: trial, reason: result || 'not-reproduced' })
        return false
      }
    }
    decisions.push({ candidate, accepted: true, trials: 2, reason: 'confirmed-twice' })
    best = candidate
    return true
  }
  // Try the smallest possible batch before spending a trial on every deletion.
  if (best.order.length > 3)
    await accept({ ...best, order: best.order.slice(0, 2), delays: best.delays.slice(0, 2) })
  for (let i = best.order.length - 1; i >= 0 && best.order.length > 2; i--) {
    const remove = a => a.filter((_, j) => j !== i)
    await accept({ ...best, order: remove(best.order), delays: remove(best.delays) })
  }
  if (best.offset || best.delays.some(Boolean))
    await accept({ ...best, offset: 0, delays: best.delays.map(() => 0) })
  return best
}

// Preserve the observed response set and any positive receiver-overlap evidence.
// A smaller example still cannot establish that the underlying cause is identical.
export function matchesFailure(original, next) {
  if (next.probeError) return 'probe-' + next.probeError
  if (next.verdict !== 'fail') return next.verdict === 'pass' ? 'not-reproduced' : 'inconclusive'
  if (next.confirmedLost !== original.confirmedLost) return 'failure-changed'
  if (original.receiverOverlap === true && next.receiverOverlap !== true) return 'overlap-lost'
  const responses = t => [...new Set(t.attempts.map(a => a.receiver + '/' + a.sender))].sort().join(',')
  if (responses(original) !== responses(next)) return 'responses-changed'
  return true
}

export async function search(cfg, size, replayId, directory = '.latchrook') {
  const targetCount = cfg.targets.length
  let plans, seed = cfg.seed
  if (replayId) {
    const invalid = message => Object.assign(new Error(message), { public: true })
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(replayId))
      throw invalid('Invalid run ID. Copy the UUID from a previous search.')
    let old
    try {
      old = JSON.parse(readFileSync(directory + '/' + replayId + '.json', 'utf8'))
      plans = [validate(old.reduced, targetCount)]
      if (old.targetCount !== targetCount || old.run !== replayId) throw Error()
    } catch {
      throw invalid('No matching saved failure. Use the original directory, run ID and target count.')
    }
    seed = old.seed
  } else plans = schedules(seed, size, targetCount, cfg.concurrency, cfg.delay)
  const run = randomUUID(), trials = []
  const execute = schedule => trial({
    ...cfg, schedule, concurrency: schedule.order.length,
    requireReceiverTiming: !cfg.allowRelayOnly,
  }, 'custom', 2)
  const reductions = []
  let reduced, original, trialRequests = 0, reductionRequests = 0, reductionTrials = 0
  for (const schedule of plans) {
    const t = await execute(schedule)
    trialRequests += t.attempts.length
    trials.push({ ...t, schedule })
    if (t.verdict !== 'fail') continue
    original = schedule
    reduced = replayId ? schedule : await reduceFailure(schedule, async next => {
      const check = await execute(next)
      reductionTrials++
      reductionRequests += check.attempts.length
      return matchesFailure(t, check)
    }, reductions)
    break
  }
  const row = summarizeTrials(trials, true, cfg.minOverlapped)
  const exitCode = resultCode([row])
  const record = { run, seed, targetCount, original, reduced, probeKind: cfg.probeKind,
    reductions, rejectedCandidates: reductions.filter(d => !d.accepted).length,
    trialRequests, reductionRequests, reductionTrials, deliveryAttempts: trialRequests + reductionRequests,
    evidence: row.evidence, exitCode, schedules: trials.map(t => t.schedule) }
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(directory + '/' + run + '.json', JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 })
  return { ...record, at: Date.now(), kind: 'search', rows: [row], rounds: trials.length,
    roundsUsed: [trials.length], minOverlapped: cfg.minOverlapped, requireReceiverTiming: !cfg.allowRelayOnly,
    summary: (row.failed ? (row.lost ? 'Lost work confirmed' : 'Duplicate found') :
      exitCode === 2 ? 'Inconclusive' : 'No duplicate found') +
      ' in ' + trials.length + ' schedule(s) · ' + row.evidence + ' evidence' }
}
