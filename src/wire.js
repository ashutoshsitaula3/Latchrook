import { createHmac, timingSafeEqual } from 'node:crypto'

export function signed(secret, body, attempt, scenario, now = Date.now()) {
  const timestamp = String(now)
  const signature = createHmac('sha256', secret)
    .update(JSON.stringify([timestamp, attempt, scenario, body]))
    .digest('hex')
  return {
    'x-latchrook-time': timestamp,
    'x-attempt': attempt,
    'x-scenario': scenario,
    'x-latchrook-signature': signature,
  }
}
export function authentic(secret, body, h, now = Date.now()) {
  const current = 'x-latchrook-time' in h || 'x-latchrook-signature' in h
  const legacy = 'x-replay-time' in h || 'x-replay-signature' in h
  if (current === legacy) return false
  const time = current ? h['x-latchrook-time'] : h['x-replay-time']
  const sig = current ? h['x-latchrook-signature'] : h['x-replay-signature']
  if (!/^\d{13}$/.test(time) || Math.abs(now - Number(time)) > 60000 || !/^[0-9a-f]{64}$/.test(sig))
    return false
  const expected = signed(secret, body, h['x-attempt'], h['x-scenario'], time)
  return timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected['x-latchrook-signature'], 'hex'))
}

export function localUrl(value) {
  const url = new URL(value)
  if (
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw Error('Only local HTTP test endpoints are supported')
  url.hostname = '127.0.0.1'
  return url.href
}

export function outgoing(config, id, body, ts = Math.floor(Date.now() / 1000)) {
  const h = { 'content-type': 'application/json' }
  for (const [key, value] of Object.entries(config.headers || {})) {
    const k = key.toLowerCase()
    if (
      !/^[a-z0-9-]+$/.test(k) ||
      /^(host|connection|transfer-encoding|content-length|upgrade|expect|origin|proxy-.*|idempotency-key|webhook-.*|stripe-signature)$/.test(
        k,
      ) ||
      typeof value !== 'string' ||
      /[\r\n]/.test(value)
    )
      throw Error('Invalid or reserved header')
    h[k] = value
  }
  h['idempotency-key'] = id
  const { preset, signingKey: key } = config
  if (!preset || preset === 'none') return h
  if (!key) throw Error('Missing test signing key')
  if (preset === 'stripe') {
    const mac = createHmac('sha256', key)
      .update(ts + '.' + body)
      .digest('hex')
    h['stripe-signature'] = 't=' + ts + ',v1=' + mac
  } else if (preset === 'standard') {
    if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(key)) throw Error('Expected whsec_ and a base64 test key')
    const bytes = Buffer.from(key.slice(6), 'base64')
    if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== key.slice(6).replace(/=+$/, ''))
      throw Error('Invalid base64 key')
    h['webhook-id'] = id
    h['webhook-timestamp'] = String(ts)
    h['webhook-signature'] =
      'v1,' +
      createHmac('sha256', bytes)
        .update(id + '.' + ts + '.' + body)
        .digest('base64')
  } else throw Error('Unknown signing preset')
  return h
}
