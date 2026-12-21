import { cpus, platform, arch } from 'node:os'
import { fixture } from './adaptive.js'
import { verify } from '../src/verify.js'

// Equal-tailed Clopper–Pearson intervals by inversion of the binomial CDF.
export function interval(k, n) {
  function quantile(hits) {
    if (!hits) return 0
    let lo = 0, hi = 1
    for (let i = 0; i < 55; i++) {
      const p = (lo + hi) / 2
      let mass = (1 - p) ** n, sum = mass
      for (let j = 1; j < hits; j++) {
        mass *= (n - j + 1) / j * p / (1 - p)
        sum += mass
      }
      if (sum > .975) lo = p
      else hi = p
    }
    return (lo + hi) / 2
  }
  return [quantile(k), 1 - quantile(n - k)].map(x => x.toFixed(4))
}

if (import.meta.main) {
  const n = Number(process.argv[2] ?? 10)
  if (!Number.isInteger(n) || n < 1 || n > 100) throw Error('Use 1–100 sessions per fixture')
  console.log('#', JSON.stringify({ node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, n }))
  console.log('fixture\tprocesses\texpected\tsessions\texit0\texit1\texit2\tfalsePositives\tmissedBugs\texit1Lower95\texit1Upper95\tmedianDetectionMs')
  for (const [mode, expected, instances = 1] of [
    ['no-unique',1], ['double-write',1], ['ack-then-apply',1], ['split-write',1],
    ['claim-first',1], ['stale-barrier',1], ['naive',1], ['unique',0], ['correct-barrier',0],
    ['stale-latent',2], ['sync-two-instance',2,1], ['sync-two-instance',1,2],
  ]) {
    const totals = [0,0,0], times = []
    for (let i = 0; i < n; i++) {
      await fixture(mode, async cfg => {
        const start = performance.now()
        const result = await verify({ ...cfg, targets: cfg.targets.slice(0,instances), rounds: 'auto' }, 'custom')
        totals[result.exitCode]++
        if (result.exitCode === 1) times.push(performance.now() - start)
      })
    }
    times.sort((a,b) => a-b)
    const mid = Math.floor(times.length / 2)
    const median = times.length ? ((times[mid] + times[(times.length-1)>>1])/2).toFixed(1) : '-'
    console.log([mode,instances,expected,n,...totals,expected !== 1 ? totals[1] : 0,
      expected === 1 ? n - totals[1] : 0,...interval(totals[1], n),median].join('\t'))
    if ((expected !== 1 && totals[1]) || (expected !== 0 && totals[0])) process.exitCode = 1
  }
}
