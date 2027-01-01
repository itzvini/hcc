'use strict';

// Where club events are kept (rules in lib/events.js, flow in lib/events-service.js).
//
// Five small tables, each a key, the columns we search by, and the row itself as JSON. A
// week has at most 28 slots, so the service reads the rows it needs and decides in plain
// JS. Every write runs inside tx(), one at a time across all servers (an advisory lock),
// so two people tapping the same slot in the same second can't both get it.
//
// Without Postgres the same tables live in memory, for local work and the tests.
//
// PRIVACY: a row holds its people's Highrise id, Discord id and wallet. None of them ever
// leaves the server: the service builds what the page may see.

const LOCK = 7141101; // advisory lock key for club events, used nowhere else

const TABLES = {
  events: { name: 'club_events',        key: 'id',      cols: { week: 'TEXT', slot: 'TEXT', starts_at: 'BIGINT', status: 'TEXT' } },
  weeks:  { name: 'club_event_weeks',   key: 'week',    cols: {} },
  points: { name: 'club_event_points',  key: 'id',      cols: { hr: 'TEXT' } },
  holds:  { name: 'club_event_holds',   key: 'discord', cols: {} },
  outbox: { name: 'club_event_outbox',  key: 'id',      cols: { open: 'BOOLEAN', at: 'BIGINT' } },
};
const colsOf = {
  events: r => [r.week, r.slot, r.startsAt, r.status],
  weeks:  () => [],
  points: r => [r.hr],
  holds:  () => [],
  outbox: r => [!r.sentAt && !r.failed, r.at],
};

async function init(pool) {
  if (!pool) return;
  for (const t of Object.values(TABLES)) {
    const cols = Object.entries(t.cols).map(([c, type]) => `${c} ${type},`).join(' ');
    await pool.query(`CREATE TABLE IF NOT EXISTS ${t.name} (${t.key} TEXT PRIMARY KEY, ${cols} data JSONB NOT NULL)`);
  }
  await pool.query('CREATE INDEX IF NOT EXISTS club_events_starts_idx ON club_events (starts_at)');
  // The last fence behind "one event a slot": a second booking can't be saved at all.
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS club_events_slot_idx ON club_events (slot) WHERE status = 'booked' AND slot IS NOT NULL`);
  await pool.query('CREATE INDEX IF NOT EXISTS club_event_points_hr_idx ON club_event_points (hr)');
  await pool.query('CREATE INDEX IF NOT EXISTS club_event_outbox_open_idx ON club_event_outbox (at) WHERE open');
}

// The reads and writes the service uses, over one connection (or the pool, for reads).
function pgOps(q) {
  const rows = async (sql, params) => (await q.query(sql, params)).rows.map(r => r.data);
  const get = async (t, key) => (await rows(`SELECT data FROM ${TABLES[t].name} WHERE ${TABLES[t].key} = $1`, [key]))[0] || null;
  const put = async (t, row) => {
    const { name, key, cols } = TABLES[t];
    const names = [key, ...Object.keys(cols), 'data'];
    await q.query(
      `INSERT INTO ${name} (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})
       ON CONFLICT (${key}) DO UPDATE SET ${names.slice(1).map(c => `${c} = EXCLUDED.${c}`).join(', ')}`,
      [row[key], ...colsOf[t](row), JSON.stringify(row)]);
  };
  return {
    get, put,
    events: (from, to) => rows('SELECT data FROM club_events WHERE starts_at >= $1 AND starts_at < $2 ORDER BY starts_at, id', [from, to]),
    pointsOf: hr => rows('SELECT data FROM club_event_points WHERE hr = $1', [hr]),
    holds: () => rows('SELECT data FROM club_event_holds', []),
    dropHold: discord => q.query('DELETE FROM club_event_holds WHERE discord = $1', [discord]),
    waiting: limit => rows('SELECT data FROM club_event_outbox WHERE open ORDER BY at, id LIMIT $1', [limit]),
  };
}

function memOps(mem) {
  const copy = v => (v == null ? null : structuredClone(v));
  const all = (t, keep) => [...mem[t].values()].filter(keep).map(copy);
  return {
    get: async (t, key) => copy(mem[t].get(key)),
    put: async (t, row) => {
      if (t === 'events' && row.status === 'booked' && row.slot
          && [...mem.events.values()].some(e => e.id !== row.id && e.slot === row.slot && e.status === 'booked')) throw new Error('slot taken');
      mem[t].set(row[TABLES[t].key], copy(row));
    },
    events: async (from, to) => all('events', e => e.startsAt >= from && e.startsAt < to).sort((a, b) => a.startsAt - b.startsAt || (a.id < b.id ? -1 : 1)),
    pointsOf: async hr => all('points', p => p.hr === hr),
    holds: async () => all('holds', () => true),
    dropHold: async discord => { mem.holds.delete(discord); },
    waiting: async limit => all('outbox', o => !o.sentAt && !o.failed).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).slice(0, limit),
  };
}

// { read, tx }: `read` for looking, `tx(work)` for anything that writes. work(ops) either
// finishes whole or changes nothing.
function createStore(getPool) {
  const mem = Object.fromEntries(Object.keys(TABLES).map(t => [t, new Map()]));
  let line = Promise.resolve(); // in memory, writes simply wait their turn
  return {
    get read() { const pool = getPool(); return pool ? pgOps(pool) : memOps(mem); },
    async tx(work) {
      const pool = getPool();
      if (!pool) {
        const run = line.then(async () => {
          const before = Object.fromEntries(Object.entries(mem).map(([t, m]) => [t, new Map(m)]));
          try { return await work(memOps(mem)); }
          catch (err) { Object.assign(mem, before); throw err; }
        });
        line = run.catch(() => {});
        return run;
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK]);
        const out = await work(pgOps(client));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally { client.release(); }
    },
  };
}

module.exports = { createStore, init };
