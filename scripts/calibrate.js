import { measure } from '../checks/measure.js'
const cells = [30, 10, 3, 1, 0]
  .flatMap((ms) => ['stale', 'correct'].map((k) => [k, ms]))
  .concat([
    ['lagging', 5],
    ['audit', 5],
  ])
await measure([1, 4].flatMap((p) => cells.map(([k, ms]) => [k, ms, p])))
