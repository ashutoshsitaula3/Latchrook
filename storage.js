import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

function open(path) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
  return {
    db,
    run: (sql, ...args) => db.prepare(sql).run(...args),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    one: (sql, ...args) => db.prepare(sql).get(...args),
    atomic(fn) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = fn()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
}

function migrate(conn, steps) {
  conn.atomic(() => {
    const version = conn.one('PRAGMA user_version').user_version
    if (version > steps.at(-1)[0]) throw Error('Database is newer than this build')
    for (const [n, step] of steps) {
      if (version < n) {
        step()
        conn.db.exec('PRAGMA user_version=' + n)
      }
    }
  })
}
export function openQueue(
  path,
  { base = 3000, limit = 4, jitter = 0.15, random = Math.random, leaseMs = 10000 } = {},
) {
  if (
    !Number.isInteger(base) ||
    base < 1 ||
    base > 60000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10 ||
    !(jitter >= 0 && jitter <= 1) ||
    !Number.isInteger(leaseMs) ||
    leaseMs < 100
  )
    throw Error('Invalid queue settings')
  const delay = (tries) => Math.round(base * 2 ** (tries - 1) * (1 + jitter * (2 * random() - 1)))
  const q = open(path)
  migrate(q, [
    [
      2,
      () =>
        q.db.exec(`
    CREATE TABLE IF NOT EXISTS events(
      id TEXT PRIMARY KEY, payload TEXT NOT NULL, mode TEXT NOT NULL,
      created INTEGER NOT NULL, destination TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(
      id INTEGER PRIMARY KEY, event TEXT REFERENCES events, kind TEXT,
      state TEXT CHECK(state IN ('queued','sending','delivered','dead')),
      due INTEGER, tries INTEGER DEFAULT 0, lease TEXT, last TEXT);
    CREATE INDEX IF NOT EXISTS ready ON jobs(state,due);
    CREATE INDEX IF NOT EXISTS by_event ON jobs(event,id);
    CREATE TABLE IF NOT EXISTS attempts(
      id TEXT PRIMARY KEY, job INTEGER REFERENCES jobs, number INTEGER,
      started INTEGER, ended INTEGER, status INTEGER, result TEXT,
      UNIQUE(job,number));
    CREATE INDEX IF NOT EXISTS recent ON attempts(started);
  `),
    ],
    [
      3,
      () => {
        if (!q.all('PRAGMA table_info(jobs)').some((c) => c.name === 'lease_expires')) {
          q.db.exec(
            "ALTER TABLE jobs ADD COLUMN lease_expires INTEGER; UPDATE jobs SET lease_expires=due WHERE state='sending'",
          )
        }
        q.db.exec(`CREATE INDEX IF NOT EXISTS expiry ON jobs(state,lease_expires);
    CREATE TABLE IF NOT EXISTS requests(route TEXT, token TEXT, input TEXT, response TEXT, PRIMARY KEY(route,token));
    `)
      },
    ],
    [
      4,
      () => {
        q.db.exec(`ALTER TABLE requests ADD COLUMN expires INTEGER;
    CREATE INDEX IF NOT EXISTS ttl ON requests(expires);
    CREATE TABLE runs(id TEXT PRIMARY KEY,at INTEGER,kind TEXT,report TEXT);
    CREATE INDEX runs_at ON runs(at);
    CREATE INDEX IF NOT EXISTS event_state ON jobs(event,state);`)
        q.run('UPDATE requests SET expires=?', Date.now() + 86400000)
      },
    ],
    [5, () => q.db.exec(`
      ALTER TABLE runs ADD COLUMN seed INTEGER;
      ALTER TABLE runs ADD COLUMN schedule TEXT;
      ALTER TABLE runs ADD COLUMN probe_kind TEXT;
      ALTER TABLE runs ADD COLUMN evidence TEXT;
      ALTER TABLE runs ADD COLUMN verdict INTEGER;
    `)],
  ])
  function once(route, token, input, fn) {
    if (!token) return fn()
    return q.atomic(() => {
      q.run('DELETE FROM requests WHERE expires<=?', Date.now())
      const prior = q.one('SELECT * FROM requests WHERE route=? AND token=?', route, token)
      if (prior) {
        if (prior.input !== input)
          throw Object.assign(Error('Key reused with different input'), { status: 409 })
        return JSON.parse(prior.response)
      }
      const value = fn()
      q.run(
        'INSERT INTO requests VALUES(?,?,?,?,?)',
        route,
        token,
        input,
        JSON.stringify(value),
        Date.now() + 86400000,
      )
      return value
    })
  }
  function enqueue(event, kind = 'manual') {
    return q.run(
      "INSERT INTO jobs(event,kind,state,due) VALUES(?,?,'queued',?)",
      event,
      kind,
      Date.now(),
    ).lastInsertRowid
  }
  function create(payload, mode, destination, copies = 1) {
    const insert = () => {
      const id = 'evt_' + randomUUID()
      q.run(
        'INSERT INTO events VALUES(?,?,?,?,?)',
        id,
        JSON.stringify(payload),
        mode,
        Date.now(),
        destination,
      )
      enqueue(id, 'initial')
      for (let i = 1; i < copies; i++) enqueue(id, 'burst')
      return id
    }
    return q.db.isTransaction ? insert() : q.atomic(insert)
  }
  // A short write transaction owns the claim. Never wait for HTTP inside it.
  function claim(now) {
    if (
      !q.one("SELECT 1 FROM jobs WHERE state='queued' AND due<=? LIMIT 1", now) &&
      !q.one("SELECT 1 FROM jobs WHERE state='sending' AND lease_expires<=? LIMIT 1", now)
    )
      return
    return q.atomic(() => {
      for (const old of q.all("SELECT * FROM jobs WHERE state='sending' AND lease_expires<=?", now)) {
        q.run("UPDATE attempts SET ended=?,result='Worker interrupted' WHERE id=?", now, old.lease)
        q.run(
          "UPDATE jobs SET state=?,lease=NULL,lease_expires=NULL,due=?,last='Interrupted' WHERE id=?",
          old.tries >= limit ? 'dead' : 'queued',
          now + delay(old.tries),
          old.id,
        )
      }
      const job = q.one(
        `SELECT j.*,e.payload,e.destination,e.mode FROM jobs j
        JOIN events e ON e.id=j.event WHERE state='queued' AND due<=? ORDER BY due,j.id LIMIT 1`,
        now,
      )
      if (!job) return
      job.lease = randomUUID()
      job.tries++
      q.run(
        "UPDATE jobs SET state='sending',lease=?,tries=?,lease_expires=? WHERE id=?",
        job.lease,
        job.tries,
        now + leaseMs,
        job.id,
      )
      q.run(
        'INSERT INTO attempts(id,job,number,started) VALUES(?,?,?,?)',
        job.lease,
        job.id,
        job.tries,
        now,
      )
      return job
    })
  }
  function finish(job, status, result, now) {
    q.atomic(() => {
      const retryable = !status || status >= 500 || [408, 429].includes(status)
      const state =
        status >= 200 && status < 300 ? 'delivered' : retryable && job.tries < limit ? 'queued' : 'dead'
      const due = now + delay(job.tries)
      const changed = q.run(
        'UPDATE jobs SET state=?,due=?,last=?,lease=NULL,lease_expires=NULL WHERE id=? AND lease=?',
        state,
        due,
        status ? String(status) : 'Network',
        job.id,
        job.lease,
      ).changes
      if (changed)
        q.run('UPDATE attempts SET ended=?,status=?,result=? WHERE id=?', now, status, result, job.lease)
    })
  }
  return { ...q, once, create, enqueue, claim, finish }
}

export function openReceiver(path) {
  const r = open(path)
  migrate(r, [
    [
      2,
      () =>
        r.db.exec(`
    CREATE TABLE IF NOT EXISTS orders(
      order_id TEXT PRIMARY KEY, event TEXT UNIQUE, payload TEXT, saved INTEGER);
    CREATE TABLE IF NOT EXISTS receipts(
      id INTEGER PRIMARY KEY, event TEXT, outcome TEXT, received INTEGER);
    CREATE INDEX IF NOT EXISTS by_source ON receipts(event);
  `),
    ],
    [
      3,
      () => {
        // Keep pre-upgrade receipts. Their matching attempt is unknown.
        if (!r.all('PRAGMA table_info(receipts)').some((field) => field.name === 'attempt')) {
          r.db.exec('ALTER TABLE receipts ADD COLUMN attempt TEXT')
        }
        r.db.exec('CREATE INDEX IF NOT EXISTS by_outcome ON receipts(outcome)')
      },
    ],
    [4, () => r.db.exec('CREATE TABLE shared_effects(event TEXT PRIMARY KEY,created INTEGER)')],
  ])
  function receive(event, payload, mode, attempt = null) {
    return r.atomic(() => {
      const first = !r.one('SELECT 1 FROM receipts WHERE event=?', event)
      let outcome
      if (mode === 'offline' || (mode === 'flaky' && first)) outcome = 'Unavailable'
      else if (mode === 'reject') outcome = 'Rejected'
      else {
        const inserted = r.run(
          `INSERT INTO orders VALUES(?,?,?,?)
          ON CONFLICT DO NOTHING`,
          payload.order_id,
          event,
          JSON.stringify(payload),
          Date.now(),
        ).changes
        const saved = r.one('SELECT payload FROM orders WHERE order_id=?', payload.order_id)
        outcome = inserted
          ? 'Created'
          : saved?.payload === JSON.stringify(payload)
            ? 'Duplicate ignored'
            : 'Conflicting order'
      }
      r.run(
        'INSERT INTO receipts(event,outcome,received,attempt) VALUES(?,?,?,?)',
        event,
        outcome,
        Date.now(),
        attempt,
      )
      return { outcome, first }
    })
  }
  return { ...r, receive }
}
