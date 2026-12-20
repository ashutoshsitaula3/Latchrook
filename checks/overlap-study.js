import { measure } from './measure.js'
await measure([
  ['stale-barrier', 0, 1],
  ['correct-barrier', 0, 1],
  ['stale-latent', 0, 1],
  ['stale-latent', 0, 4],
  ['stale-latent', 0, 1, 30, true],
  ['correct', 0, 1, 30],
  ['stale', 1, 1, 30],
  ['unique', 16, 1, 150],
])
