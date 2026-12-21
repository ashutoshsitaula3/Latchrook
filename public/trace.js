// A sender timeout cannot prove the shop failed. Keep delivery and order facts separate.
export function summarize({ event, jobs, attempts, receipts, order }) {
  const pending = jobs.filter((j) => ['queued', 'sending'].includes(j.state))
  const made = receipts.filter((r) => r.outcome === 'Created').length
  const duplicates = receipts.filter((r) => r.outcome === 'Duplicate ignored').length
  const saved = order?.event === event.id
  const conflict = receipts.some((r) => r.outcome === 'Conflicting order')
  const burst = jobs.filter((j) => j.kind === 'burst').length
  const dead = jobs.filter((j) => j.state === 'dead').length
  const completed = jobs.length - pending.length
  const failed = attempts.filter((a) => a.ended && !(a.status >= 200 && a.status < 300)).length
  const times = attempts
    .filter((a) => a.ended)
    .map((a) => a.ended - a.started)
    .sort((a, b) => a - b)
  const p95 = times.length ? times[Math.ceil(times.length * 0.95) - 1] : null
  const linked = new Set(receipts.map((r) => r.attempt))
  const accountedFor = attempts.length === receipts.length && attempts.every((a) => linked.has(a.id))
  const passed = Boolean(
    burst &&
      !pending.length &&
      !dead &&
      saved &&
      made === 1 &&
      duplicates === attempts.length - 1 &&
      failed >= 1 &&
      accountedFor,
  )
  let title,
    description,
    tone = 'neutral'
  if (event.mode === 'custom') {
    title = pending.length
      ? 'Delivery in progress'
      : jobs[0].state === 'delivered'
        ? 'Endpoint acknowledged'
        : 'Endpoint failed'
    description = 'Check your local receiver for the order. Latchrook can verify its HTTP response only.'
  } else if (burst) {
    title = pending.length
      ? 'Testing duplicate protection'
      : passed
        ? 'Passed · one order saved'
        : 'Review the results'
    description = pending.length
      ? completed +
        ' of ' +
        jobs.length +
        ' jobs finished. The first response is dropped to force a retry.'
      : passed
        ? 'Every job completed. The shop saved one order and ignored ' +
          duplicates +
          ' duplicate requests.'
        : 'Expected one saved order, a failed attempt and a duplicate receipt for every other attempt.'
    tone = pending.length ? 'neutral' : passed ? 'good' : 'bad'
  } else if (conflict) {
    title = 'Order ID conflict'
    description =
      'Another event used this ID with different order details. The shop kept the original order. Send a new ID to create a separate order.'
    tone = 'bad'
  } else if (saved) {
    title = duplicates ? 'One order saved · duplicates blocked' : 'Order saved'
    description = pending.length
      ? 'The shop committed the order. A retry can still arrive.'
      : dead
        ? 'The order exists even though a job failed. Inspect the receipts before resending.'
        : failed
          ? 'The sender saw a failure. The shop ledger confirms a single order.'
          : 'The shop recorded this order once.'
    tone = 'good'
  } else if (duplicates) {
    title = 'Existing order protected'
    description = 'A different event already saved this order with identical details.'
    tone = 'good'
  } else if (pending.length) {
    title = 'Waiting for delivery'
    description = 'No order has been saved by this event yet.'
  } else {
    title = 'Delivery stopped'
    description =
      event.mode === 'offline'
        ? 'Retries ran out. Retry with the shop online to recover this event.'
        : 'The shop rejected the checkout. Review its details before sending another event.'
    tone = 'bad'
  }
  return {
    title,
    description,
    tone,
    passed,
    pending: pending.length,
    completed,
    made,
    duplicates,
    p95,
    failed,
    burst,
  }
}
