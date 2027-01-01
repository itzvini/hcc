'use strict';

// Storage layer for the Council application.
//
// Uses Postgres when DATABASE_URL is set (Railway injects this automatically when
// a Postgres plugin is attached). Otherwise falls back to an in-memory store so
// `npm start` works locally with zero setup — note that in-memory data is lost on
// restart, so the fallback is for local dev only, never production.

const crypto = require('node:crypto');
const { bracketsFor } = require('./eligibility');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Railway injects DATABASE_URL (internal host) in production. For local dev, the
// internal host isn't reachable, so fall back to DATABASE_PUBLIC_URL (the public
// proxy) when only that is set.
const connectionString = process.env.DATABASE_URL || process.env.DATABASE_PUBLIC_URL || '';
const usePg = !!connectionString;
let pool = null;

// --- in-memory fallback ---
const mem = {
  sessions: new Map(),       // id -> { id, discord_id, profile, eligibility, expires_at }
  applicants: new Map(),     // discord_id -> applicant row
  applications: new Map(),   // `${election}|${discord_id}` -> candidate application row
  ballots: new Map(),        // `${election}|${discord_id}|${bracket}|${round}|${choice}` -> ballot row
  pollVotes: new Map(),      // `${poll_id}|${discord_id}` -> poll vote row
  feedbackGuests: new Map(),   // 'formId|highriseId' -> minutes
  feedbackAnswers: new Map(),  // 'formId|highriseId' -> { answers, lang, done_at }
  voterSnapshots: new Map(), // label -> Map(wallet -> { creature_count, land_count, captured_at })
  floorSnapshots: new Map(), // `${day}|${collection}` -> { date, collection, eth_floor, usd_floor }
  marketDaily: new Map(),    // `${date}|${collection}` -> one day of the price chart
  marketSync: new Map(),     // source -> { source, covers_from, covers_to, day_count, ran_at }
  creatureSalesImx: new Map(), // txn_id -> one pre-migration Creature sale
  announcements: new Map(),  // message_id -> announcement row (mirrored from the Discord bot)
  announcementMedia: new Map(), // attachment_id -> { content_type, etag, bytes, size } (mirrored image bytes)
  announcementTranslations: new Map(), // `${message_id}:${lang}:${source_hash}` -> translation row
  collectionArt: new Map(),  // `${art_id}:${variant}` -> { content_type, etag, bytes, size }
  traitArt: new Map(),       // slug -> { art_id, content_type, etag, bytes, size }
  holderProfiles: new Map(), // discord_id -> public holder profile row (opt-in showcase)
  linkedWallets: new Map(),  // `${discord_id}|${wallet}` -> { discord_id, wallet, source, label, verified_at }
  landOrders: new Map(),     // order_hash -> one signed Seaport listing in our own LAND book
  gasGrants: [],             // gas-faucet payout ledger — { id, discord_id, highrise_id, wallet, amount_wei, tx_hash, status, reserved_at }
  gasLocks: new Map(),       // creature token_id -> { grant_id, wallet, tainted_until } — 30-day taint, not permanent
  sanctionsList: null,       // { addresses, published, checkedAt } — the OFAC list lib/sanctions.js screens with
  chainOwners: new Map(),    // `${collection}|${token_id}` -> { collection, tokenId, owner, block } (lib/chain-index.js)
  chainEstates: new Map(),   // estate_id -> { estateId, parcels, block }
  chainCursors: new Map(),   // chain -> { chain, block, syncedAt }
  auditLog: [],              // append-only event trail (bounded here; persisted in Postgres in prod)
};
let memGrantId = 0;

function memSweep() {
  const now = Date.now();
  for (const [id, s] of mem.sessions) {
    if (s.expires_at <= now) mem.sessions.delete(id);
  }
}

// Railway's public Postgres URLs need TLS but present a self-signed cert; the
// internal (*.railway.internal) host doesn't use TLS at all. Enable a relaxed
// TLS only when the URL asks for it, so both work.
function pgSsl(url) {
  if (/sslmode=require/i.test(url) || /[.]proxy[.]rlwy[.]net/i.test(url)) {
    return { rejectUnauthorized: false };
  }
  return false;
}

// Make a table's primary key cover `cols`, in one transaction so the table is never left
// without a key. A no-op once the key already holds every column. Table and column names
// come from this file only, never from input.
async function widenPrimaryKey(table, cols) {
  const { rows } = await pool.query(`
    SELECT c.conname, array_agg(a.attname::text) AS cols
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = $1::regclass AND c.contype = 'p'
    GROUP BY c.conname`, [table]);
  const pk = rows[0];
  if (pk && cols.every(col => pk.cols.includes(col))) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (pk) await client.query(`ALTER TABLE ${table} DROP CONSTRAINT "${pk.conname}"`);
    await client.query(`ALTER TABLE ${table} ADD PRIMARY KEY (${cols.join(', ')})`);
    await client.query('COMMIT');
    console.log(`[db] ${table} primary key is now (${cols.join(', ')})`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Every election read and write names its election. A missing one throws instead of
// quietly reading or writing across elections.
function electionNo(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error('db: election number required');
  return n;
}

async function init() {
  if (!usePg) {
    console.warn('[db] DATABASE_URL not set — using in-memory store (data lost on restart).');
    return;
  }
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString,
    ssl: pgSsl(connectionString),
    max: 5,
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      id          TEXT PRIMARY KEY,
      discord_id  TEXT NOT NULL,
      profile     JSONB NOT NULL,
      eligibility JSONB,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at  TIMESTAMPTZ NOT NULL
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS applicants (
      discord_id       TEXT PRIMARY KEY,
      discord_username TEXT,
      eth_wallet       TEXT,
      creature_count   INTEGER NOT NULL DEFAULT 0,
      land_count       INTEGER NOT NULL DEFAULT 0,
      total_count      INTEGER NOT NULL DEFAULT 0,
      bracket          TEXT,
      can_run          BOOLEAN NOT NULL DEFAULT false,
      first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      checked_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS applications (
      discord_id       TEXT PRIMARY KEY,
      discord_username TEXT,
      eth_wallet       TEXT,
      bracket          TEXT,
      display_name     TEXT,
      pitch            TEXT,
      answers          JSONB NOT NULL DEFAULT '{}'::jsonb,
      status           TEXT NOT NULL DEFAULT 'draft',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      submitted_at     TIMESTAMPTZ
    );
  `);
  // VAA positions (per-proposition stance + rationale). Added after the table existed,
  // so use ADD COLUMN IF NOT EXISTS rather than relying on the CREATE above.
  await pool.query(`ALTER TABLE applications ADD COLUMN IF NOT EXISTS positions JSONB NOT NULL DEFAULT '{}'::jsonb;`);
  // Candidate's Highrise avatar URL (server-derived from the session profile, never
  // client-supplied) — shown on candidate cards once names go public.
  await pool.query(`ALTER TABLE applications ADD COLUMN IF NOT EXISTS avatar TEXT;`);

  // Official election ballots — one row per PICK. A race elects `seats` seats and a
  // voter may cast up to that many distinct picks in it (one per seat): the Member
  // race elects 2, so up to 2 rows per voter; single-seat and confirmation races cap
  // at 1. `choice` is the chosen candidate's discord_id, or in a confirmation race the
  // token '__seat__' / '__reopen__'. June's picks were final once cast (insert-only).
  // From election 2 a voter can change picks until voting closes (setBallots): a kept
  // pick keeps its row, a dropped one is deleted, a new one is inserted with a new
  // receipt; rows are never UPDATEd. The voter↔choice link exists only to enforce the per-race
  // cap + de-dupe; it never leaves the server (API returns the caller's own picks and
  // aggregate tallies only).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ballots (
      discord_id TEXT NOT NULL,
      bracket    TEXT NOT NULL,
      round      INTEGER NOT NULL DEFAULT 1,
      choice     TEXT NOT NULL,
      receipt    TEXT NOT NULL,
      cast_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (discord_id, bracket, round, choice)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS ballots_bracket_round_idx ON ballots (bracket, round);`);
  // Multi-seat support: the PK must include `choice` so a voter can hold more than one
  // pick per race. Older deploys created it as (discord_id,bracket,round) — widen it in
  // place. No data loss: existing single-pick rows stay unique under the wider key.
  const ballotPk = await pool.query(`
    SELECT a.attname FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = 'ballots'::regclass AND i.indisprimary`);
  if (ballotPk.rows.length && !ballotPk.rows.some(r => r.attname === 'choice')) {
    await pool.query('ALTER TABLE ballots DROP CONSTRAINT ballots_pkey');
    await pool.query('ALTER TABLE ballots ADD PRIMARY KEY (discord_id, bracket, round, choice)');
    console.log('[db] widened ballots PK to include choice (multi-seat voting)');
  }

  // Elections. The December 2026 vote for term two is the second election held on these
  // tables, so every application and ballot carries the election it belongs to. Rows from
  // before the column existed are the June 2026 election, number 1. Each key widens to
  // include the election, so a June candidate can file again and a June voter can vote
  // again. Nothing is moved or deleted: June's field, tallies and receipts stay as cast.
  await pool.query(`ALTER TABLE applications ADD COLUMN IF NOT EXISTS election INTEGER NOT NULL DEFAULT 1;`);
  await pool.query(`ALTER TABLE ballots ADD COLUMN IF NOT EXISTS election INTEGER NOT NULL DEFAULT 1;`);
  await widenPrimaryKey('applications', ['election', 'discord_id']);
  await widenPrimaryKey('ballots', ['election', 'discord_id', 'bracket', 'round', 'choice']);
  await pool.query(`CREATE INDEX IF NOT EXISTS ballots_election_bracket_round_idx ON ballots (election, bracket, round);`);

  // Official community-poll votes — one row per voter per poll. `choice` is one of
  // the poll definition's option ids (lib/polls.js). One holder, one vote, enforced
  // TWICE: per Discord account (the PK) and per linked wallet (the unique index), so
  // re-linking the same wallet to a second Discord account can't double-vote. Rows
  // are insert-only — a cast vote is FINAL (the published rule), no UPDATE path.
  // The voter↔choice link exists only to enforce that; the API publishes aggregate
  // tallies (after close) and the caller's own vote, never anyone else's.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS poll_votes (
      poll_id    TEXT NOT NULL,
      discord_id TEXT NOT NULL,
      wallet     TEXT NOT NULL,
      choice     TEXT NOT NULL,
      receipt    TEXT NOT NULL,
      cast_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (poll_id, discord_id)
    );
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS poll_votes_wallet_idx ON poll_votes (poll_id, wallet);`);

  // Event feedback (lib/feedback.js). feedback_guests is who was at the event, by Highrise
  // account, with the minutes they stayed: only they may answer. feedback_answers holds
  // one set of answers per guest, saved as they go. Neither table's Highrise id ever
  // reaches a browser, and the API returns nobody's answers but the caller's own.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS feedback_guests (
      form_id     TEXT NOT NULL,
      highrise_id TEXT NOT NULL,
      minutes     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (form_id, highrise_id)
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS feedback_answers (
      form_id     TEXT NOT NULL,
      highrise_id TEXT NOT NULL,
      answers     JSONB NOT NULL,
      lang        TEXT,
      started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      done_at     TIMESTAMPTZ,
      PRIMARY KEY (form_id, highrise_id)
    );
  `);

  // Official voter snapshot — the holder set frozen when the election is announced
  // (one row per wallet per snapshot label). Voting requires being in the snapshot
  // AND holding at vote time, which is how the continuous-holding rule is enforced
  // for the election: assets bought after the announcement can't vote.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS voter_snapshots (
      label          TEXT NOT NULL,
      wallet         TEXT NOT NULL,
      creature_count INTEGER NOT NULL DEFAULT 0,
      land_count     INTEGER NOT NULL DEFAULT 0,
      captured_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (label, wallet)
    );
  `);

  // Our own record of who owns each Creature, LAND parcel and estate, built from the chains'
  // Transfer logs by lib/chain-index.js. `block` is the block of the transfer that set the
  // owner; a write never replaces a newer one, so two servers overlapping during a deploy
  // can't roll an owner back. The cursor is the last block whose logs are fully applied.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chain_owners (
      collection TEXT NOT NULL,
      token_id   TEXT NOT NULL,
      owner      TEXT NOT NULL,
      block      BIGINT NOT NULL,
      PRIMARY KEY (collection, token_id)
    );
    CREATE TABLE IF NOT EXISTS chain_estates (
      estate_id TEXT PRIMARY KEY,
      parcels   JSONB NOT NULL,
      block     BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chain_cursors (
      chain      TEXT PRIMARY KEY,
      block      BIGINT NOT NULL,
      synced_at  TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // Daily market floor snapshots — one row per collection per day. The lowest
  // active listing can only be read for *today*, so we sample it daily and
  // accumulate the history here (the chart fills the pre-launch tail from sales).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS floor_snapshots (
      captured_on DATE NOT NULL,
      collection  TEXT NOT NULL,
      eth_floor   NUMERIC,
      usd_floor   NUMERIC,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (captured_on, collection)
    );
  `);

  // The price chart's own store: one row per collection per day, built once and then
  // extended a day at a time. The feeds behind it are not all permanent — the pre-migration
  // archive is a community mirror of a rollup that no longer exists, and an upstream that
  // rate-limits a sweep used to shorten the line — so what has been read once is kept.
  //
  // `eth_usd` is the rate that applied THAT DAY, stored alongside the ETH figures rather than
  // applied to them, so dollars stay right for a day whose rate we may no longer be able to
  // look up. `source` says which feed a row came from, so one can be re-read without touching
  // the others.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS market_daily (
      traded_on   DATE NOT NULL,
      collection  TEXT NOT NULL,
      low_eth     NUMERIC,
      high_eth    NUMERIC,
      vol_eth     NUMERIC,
      sales       INTEGER,
      floor_eth   NUMERIC,
      eth_usd     NUMERIC,
      source      TEXT,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (traded_on, collection)
    );
  `);

  // Every Creature sale from the Immutable X years, 2021 to the July 2025 migration. Four
  // fifths of the collection's price history is in here, and the only place left to read it
  // from is a community mirror of a rollup that has been switched off — so once read, it is
  // kept. Nothing about a settled trade on a dead rollup will ever change, hence the plain
  // insert-and-ignore: rows are added once and never updated.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS creature_sales_imx (
      txn_id    TEXT PRIMARY KEY,
      token_id  TEXT NOT NULL,
      sold_at   TIMESTAMPTZ NOT NULL,
      price_eth NUMERIC NOT NULL,
      usd_rate  NUMERIC,
      buyer     TEXT,
      seller    TEXT
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS creature_sales_imx_sold_at_idx ON creature_sales_imx (sold_at DESC);`);

  // Which backfills have finished, and the stretch of days each one actually covered. A
  // closed history is swept once in the life of the site, not once per restart; this is the
  // record that says so. Delete a row to make the next boot read that source again.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS market_sync (
      source      TEXT PRIMARY KEY,
      covers_from DATE,
      covers_to   DATE,
      day_count   INTEGER,
      ran_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // Append-only audit trail of every important event (logins, eligibility outcomes,
  // application drafts/submissions, auth failures). Lets us reconstruct exactly what
  // happened and when, and trace back any disputed or failed action. `ok` flags
  // failures so problems are a one-column filter; `detail` carries structured context.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id          BIGSERIAL PRIMARY KEY,
      at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      event       TEXT NOT NULL,
      discord_id  TEXT,
      ok          BOOLEAN NOT NULL DEFAULT true,
      detail      JSONB NOT NULL DEFAULT '{}'::jsonb
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS audit_log_event_idx ON audit_log (event);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS audit_log_discord_idx ON audit_log (discord_id);`);

  // Public Discord announcements mirrored here by the bot (see /api/announcements/ingest).
  // Keyed on the Discord message id so re-sends, edits and backfills are idempotent — an
  // edit UPDATEs the same row (never a second card) and a delete flips `deleted_at` (the
  // read path hides it) rather than dropping the audit trail. Only the announcements
  // channel's top-level messages ever land here; thread replies are rejected at ingest.
  // Snowflake ids are stored as TEXT so JS/JSON never loses their 64-bit precision.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcements (
      message_id     TEXT PRIMARY KEY,
      channel_id     TEXT NOT NULL,
      author_id      TEXT,
      author_name    TEXT,
      author_display TEXT,
      author_avatar  TEXT,
      content        TEXT NOT NULL DEFAULT '',
      attachments    JSONB NOT NULL DEFAULT '[]'::jsonb,
      embeds         JSONB NOT NULL DEFAULT '[]'::jsonb,
      posted_at      TIMESTAMPTZ NOT NULL,
      edited_at      TIMESTAMPTZ,
      deleted_at     TIMESTAMPTZ,
      ingested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS announcements_feed_idx ON announcements (posted_at DESC) WHERE deleted_at IS NULL;`);
  // Resolved mention names ({ "<id>": { type: 'role'|'user'|'channel', name } }) so the
  // client can render "@RealName" / "#channel" instead of opaque <@id> tags. Added after
  // the table shipped, so ADD COLUMN IF NOT EXISTS rather than relying on the CREATE.
  await pool.query(`ALTER TABLE announcements ADD COLUMN IF NOT EXISTS mentions JSONB NOT NULL DEFAULT '{}'::jsonb;`);

  // Image bytes mirrored from announcement attachments. Discord attachment URLs are
  // signed and expire ~24h after issuance, so we copy the bytes here at ingest (while
  // the URL is still fresh) and serve them from our own domain forever. Keyed on the
  // Discord attachment id (a snowflake, stable and already public), so a re-sent/edited
  // message that carries the same attachment reuses the stored row instead of downloading
  // again. `etag` is a content hash for cheap HTTP revalidation. Rows are only ever added,
  // never rewritten — the bytes for a given attachment id never change.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcement_media (
      id           TEXT PRIMARY KEY,
      message_id   TEXT NOT NULL,
      content_type TEXT NOT NULL,
      etag         TEXT NOT NULL,
      bytes        BYTEA NOT NULL,
      size         INTEGER NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  // Videos are too big to hand around as one value: a 4K clip is 60 MB, and a browser asks
  // for it a few megabytes at a time (Range requests, which Safari requires to play at all).
  // So a video's bytes live in fixed-size chunks here, its announcement_media row keeps the
  // metadata with an empty `bytes` and a `chunk_size`, and the serve route reads only the
  // chunks a request covers. Images keep their single-row shape (chunk_size NULL).
  await pool.query(`ALTER TABLE announcement_media ADD COLUMN IF NOT EXISTS chunk_size INTEGER;`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcement_media_chunks (
      id    TEXT    NOT NULL,
      seq   INTEGER NOT NULL,
      bytes BYTEA   NOT NULL,
      PRIMARY KEY (id, seq)
    );
  `);

  // Each announcement's text in the site's other languages (lib/announcement-translate.js).
  // Keyed on the hash of the English it was made from, so an edit in Discord makes the old
  // translation stop matching rather than overwriting it, and a read only ever pairs a post
  // with a translation of its current words. Rows are only added, never rewritten.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS announcement_translations (
      message_id  TEXT NOT NULL,
      lang        TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      content     TEXT NOT NULL,
      model       TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (message_id, lang, source_hash)
    );
  `);

  // Item pictures for the Collections tab. They live here so the repo ships no item art
  // and no Highrise disp_id ever reaches a browser: the client only knows `art_id`, a
  // hash of the source bytes. Two variants share one id — 'thumb' (104px, the strip on a
  // collapsed card) and 'full' (the whole render, what the item grid and inspect card
  // show). Content-addressed, so the bytes behind an id never change, which is what lets
  // the serve route cache hard instead of revalidating. Filled by
  // tools/build-collections.py; nothing writes here at runtime.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS collection_art (
      art_id       TEXT NOT NULL,
      variant      TEXT NOT NULL,
      content_type TEXT NOT NULL,
      etag         TEXT NOT NULL,
      bytes        BYTEA NOT NULL,
      size         INTEGER NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (art_id, variant)
    );
  `);

  // Trait tiles for Collections › Creature Traits, one row per trait. Same reasoning as
  // collection_art above — the repo ships no art and the URL names a hash rather than the
  // picture's subject — but a table of its own on purpose: build_art()'s stale sweep in
  // tools/build-collections.py deletes by art_id WITHOUT scoping to a variant, so trait rows
  // parked in that table would be wiped by any collections build. Keyed by `slug`
  // (`<slot>--<trait>`, what the build knows) with `art_id` as the handle the client asks for,
  // so re-baking a tile swaps its bytes AND its URL, and the old one can't be served stale.
  // Filled by tools/build-trait-art.py; nothing writes here at runtime.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS trait_art (
      slug         TEXT PRIMARY KEY,
      art_id       TEXT NOT NULL,
      content_type TEXT NOT NULL,
      etag         TEXT NOT NULL,
      bytes        BYTEA NOT NULL,
      size         INTEGER NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS trait_art_art_id ON trait_art (art_id);`);

  // Public holder profiles — the OPT-IN wallet↔identity mapping behind /profile/{slug}.
  // A row existing IS the consent: enabling inserts it, disabling DELETEs it outright
  // (no soft-off flag), so the table always equals the exact set of public profiles
  // and a disabled profile leaves nothing behind to leak. Identity fields are
  // server-derived from the session at enable/login time, never client-supplied.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS holder_profiles (
      discord_id   TEXT PRIMARY KEY,
      slug         TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      avatar       TEXT,
      eth_wallet   TEXT NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  // Wallets a member has linked to their public profile. The Highrise wallet is added
  // automatically (source='highrise') as the identity anchor; extra wallets are added
  // only after a signature proves control (source='connected'). UNIQUE(wallet) means one
  // wallet can back at most one profile, so nobody can showcase a wallet another member
  // already proved. SHOWCASE-ONLY: Council eligibility/voting never read this table.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS linked_wallets (
      discord_id  TEXT NOT NULL,
      wallet      TEXT NOT NULL,
      source      TEXT NOT NULL DEFAULT 'connected',
      label       TEXT,
      verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (discord_id, wallet)
    );
  `);
  // Two independent truths per wallet: `highrise_linked` = the wallet the member's Highrise
  // account points at (association); `verified` = a MetaMask signature proved key control
  // (true ownership). Added after the enum `source` shipped — backfill once, then use the flags.
  await pool.query(`ALTER TABLE linked_wallets ADD COLUMN IF NOT EXISTS highrise_linked BOOLEAN NOT NULL DEFAULT false;`);
  await pool.query(`ALTER TABLE linked_wallets ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT false;`);
  await pool.query(`UPDATE linked_wallets SET highrise_linked = true WHERE source = 'highrise' AND highrise_linked = false AND verified = false;`);
  await pool.query(`UPDATE linked_wallets SET verified = true WHERE source = 'connected' AND verified = false AND highrise_linked = false;`);
  // Only ONE profile may VERIFY a wallet (signature = exclusive true ownership), but an
  // unverified Highrise-link may coexist across profiles — that's what surfaces renters /
  // impersonators. So drop the old global unique and make it a partial unique on verified rows.
  await pool.query(`DROP INDEX IF EXISTS linked_wallets_wallet_idx;`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS linked_wallets_verified_idx ON linked_wallets (wallet) WHERE verified;`);

  // Gas grants — every time we pay a member's zkEVM gas (lib/gas-faucet.js). This is the
  // one place on the site where value leaves a company wallet, so the row is written
  // BEFORE the transaction is signed, and a failed send deletes it again
  // (releaseGasGrant) so a broken RPC never burns someone's one and only claim.
  // `status`: pending → sent | failed. Rows are kept forever; this is the payout ledger.
  //
  // Three identities are recorded because a claim is once per LIFETIME on each of them:
  // the Discord account, the Highrise account behind it, and the paid wallet.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gas_grants (
      id          BIGSERIAL PRIMARY KEY,
      discord_id  TEXT NOT NULL,
      highrise_id TEXT,
      wallet      TEXT NOT NULL,
      amount_wei  NUMERIC NOT NULL DEFAULT 0,
      tx_hash     TEXT,
      status      TEXT NOT NULL DEFAULT 'pending',
      reserved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      settled_at  TIMESTAMPTZ
    );
  `);
  await pool.query(`ALTER TABLE gas_grants ADD COLUMN IF NOT EXISTS highrise_id TEXT;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS gas_grants_discord_idx ON gas_grants (discord_id, reserved_at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS gas_grants_wallet_idx ON gas_grants (wallet, reserved_at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS gas_grants_highrise_idx ON gas_grants (highrise_id, reserved_at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS gas_grants_reserved_idx ON gas_grants (reserved_at DESC);`);

  // Per-Creature TAINT, time-boxed. The three identity checks alone would let a member with
  // a big bag claim, move the Creatures to a second wallet and a second Discord account, and
  // claim again. So a grant taints EVERY Creature the paid wallet held at that moment, and a
  // claim needs at least one Creature that isn't currently tainted. Splitting the bag inside
  // the window buys nothing: the taint follows the token, not the holder.
  //
  // Deliberately NOT permanent. A Creature outlives its owner's claim — mark it for life and
  // whoever buys it next inherits a dead claim they never used, which punishes the wrong
  // person and quietly damages the asset. 30 days is long enough to make bag-splitting
  // pointless and short enough that a new holder is never stuck.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gas_asset_locks (
      token_id      TEXT PRIMARY KEY,
      grant_id      BIGINT,
      wallet        TEXT NOT NULL,
      locked_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      tainted_until TIMESTAMPTZ
    );
  `);
  await pool.query(`ALTER TABLE gas_asset_locks ADD COLUMN IF NOT EXISTS tainted_until TIMESTAMPTZ;`);
  // Anything written by the permanent-lock version gets the same 30-day window from when it
  // was set, rather than staying marked for life.
  await pool.query(`UPDATE gas_asset_locks SET tainted_until = locked_at + interval '30 days' WHERE tainted_until IS NULL;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS gas_asset_locks_until_idx ON gas_asset_locks (tainted_until);`);

  // The OFAC list the gas faucet screens against (lib/sanctions.js): one row holding the
  // EVM addresses from Treasury's SDN file as of the last good download. Kept here so a
  // deploy during a Treasury outage screens with the list we had, instead of refusing every
  // grant until the download works again. `checked_at` is when Treasury last confirmed it.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sanctions_list (
      id          SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      addresses   TEXT[] NOT NULL,
      published   TEXT,
      checked_at  TIMESTAMPTZ NOT NULL
    );
  `);

  // The 30-day cooldown table this replaces. Only ever dropped when empty, so it can't
  // discard a real payout record if this deploys somewhere that did run the old rules.
  //
  // The read has to go through EXECUTE. PL/pgSQL plans a whole IF expression before it runs
  // any of it, so naming the table directly made this statement fail on the one database
  // where the guard is true — a brand new one, which has no such table — and took the rest
  // of init down with it.
  await pool.query(`
    DO $$
    DECLARE rows_left integer;
    BEGIN
      IF to_regclass('public.gas_asset_cooldowns') IS NULL THEN RETURN; END IF;
      EXECUTE 'SELECT count(*) FROM gas_asset_cooldowns' INTO rows_left;
      IF rows_left = 0 THEN EXECUTE 'DROP TABLE gas_asset_cooldowns'; END IF;
    END $$;
  `);

  // The house LAND orderbook. Every row is a Seaport listing the seller signed for THIS
  // site, held here instead of (or alongside) OpenSea's book. Two reasons it exists: an
  // order posted to OpenSea has to carry their 1% fee, and their Ethereum book refuses
  // every dollar token. A listing kept here carries neither restriction.
  //
  // `parameters` is the full Seaport OrderParameters, stored verbatim because it is what
  // the signature covers: change one field and the order stops being fillable. Nothing in
  // here is secret — a signed order is a public offer to sell, and the buyer needs all of
  // it. What it is NOT is authoritative: the chain is. `status` is our read of an order's
  // life (see the sweep in lib/land-book.js), not a fact the order itself carries.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS land_orders (
      order_hash     TEXT PRIMARY KEY,
      offerer        TEXT NOT NULL,
      token_id       TEXT NOT NULL,
      currency       TEXT NOT NULL,
      price_units    NUMERIC NOT NULL,
      proceeds_units NUMERIC NOT NULL,
      start_time     BIGINT NOT NULL,
      end_time       BIGINT NOT NULL,
      counter        TEXT NOT NULL,
      parameters     JSONB NOT NULL,
      signature      TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'open',
      status_reason  TEXT,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      checked_at     TIMESTAMPTZ,
      closed_at      TIMESTAMPTZ
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS land_orders_open_idx ON land_orders (status, end_time);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS land_orders_offerer_idx ON land_orders (offerer);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS land_orders_token_idx ON land_orders (token_id, status);`);

  console.log('[db] Connected to Postgres.');
}

// --- sessions ---

async function createSession(discordId, profile, eligibility) {
  const id = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  if (usePg) {
    await pool.query(
      `INSERT INTO sessions (id, discord_id, profile, eligibility, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, discordId, profile, eligibility ?? null, expiresAt],
    );
  } else {
    mem.sessions.set(id, {
      id, discord_id: discordId, profile, eligibility: eligibility ?? null,
      expires_at: expiresAt.getTime(),
    });
  }
  return id;
}

async function getSession(id) {
  if (!id) return null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT id, discord_id, profile, eligibility, expires_at
       FROM sessions WHERE id = $1 AND expires_at > now()`,
      [id],
    );
    return rows[0] || null;
  }
  memSweep();
  return mem.sessions.get(id) || null;
}

async function deleteSession(id) {
  if (!id) return;
  if (usePg) await pool.query(`DELETE FROM sessions WHERE id = $1`, [id]);
  else mem.sessions.delete(id);
}

// Replace a session's stored eligibility snapshot — keeps the login-time copy in sync
// when eligibility is recomputed live against the current holder data.
async function updateSessionEligibility(id, eligibility) {
  if (!id) return;
  if (usePg) {
    await pool.query(`UPDATE sessions SET eligibility = $2 WHERE id = $1`, [id, eligibility ?? null]);
  } else {
    const s = mem.sessions.get(id);
    if (s) s.eligibility = eligibility ?? null;
  }
}

// --- applicants (eligibility snapshot per Discord user) ---

async function upsertApplicant(row) {
  const { discordId, discordUsername, ethWallet, creatureCount, landCount, totalCount, bracket, canRun } = row;
  if (usePg) {
    await pool.query(
      `INSERT INTO applicants
         (discord_id, discord_username, eth_wallet, creature_count, land_count, total_count, bracket, can_run, checked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
       ON CONFLICT (discord_id) DO UPDATE SET
         discord_username = EXCLUDED.discord_username,
         eth_wallet       = EXCLUDED.eth_wallet,
         creature_count   = EXCLUDED.creature_count,
         land_count       = EXCLUDED.land_count,
         total_count      = EXCLUDED.total_count,
         bracket          = EXCLUDED.bracket,
         can_run          = EXCLUDED.can_run,
         checked_at       = now()`,
      [discordId, discordUsername, ethWallet, creatureCount, landCount, totalCount, bracket, canRun],
    );
  } else {
    const existing = mem.applicants.get(discordId);
    mem.applicants.set(discordId, {
      discord_id: discordId,
      discord_username: discordUsername,
      eth_wallet: ethWallet,
      creature_count: creatureCount,
      land_count: landCount,
      total_count: totalCount,
      bracket,
      can_run: canRun,
      first_seen_at: existing?.first_seen_at ?? Date.now(),
      checked_at: Date.now(),
    });
  }
}

// Wallets of signed-in holders verified authoritatively during eligibility checks.
// Unioned into the voter snapshot at capture so a holder the bulk chain snapshot
// missed (indexing gaps) isn't wrongly disenfranchised. Wallet + counts only.
async function getApplicantWallets() {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT eth_wallet AS wallet, creature_count, land_count
       FROM applicants
       WHERE eth_wallet IS NOT NULL AND total_count > 0`);
    return rows;
  }
  return [...mem.applicants.values()]
    .filter(a => a.eth_wallet && (a.total_count || 0) > 0)
    .map(a => ({ wallet: a.eth_wallet, creature_count: a.creature_count, land_count: a.land_count }));
}

// --- candidate applications (one per Discord user per election) ---

async function getApplication(discordId, election) {
  const e = electionNo(election);
  if (!discordId) return null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT discord_id, display_name, pitch, answers, positions, bracket, status, submitted_at, updated_at
       FROM applications WHERE election = $1 AND discord_id = $2`,
      [e, discordId],
    );
    return rows[0] || null;
  }
  return mem.applications.get(`${e}|${discordId}`) || null;
}

// The user's applications from elections before `election`, newest election first, so a
// past candidate can start the new form from what they wrote last time. Drafts count
// too: a holder who got halfway in June still has their words.
async function getEarlierApplications(discordId, election) {
  const e = electionNo(election);
  if (!discordId) return [];
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT election, pitch, answers, positions, status, submitted_at, updated_at
       FROM applications WHERE discord_id = $1 AND election < $2
       ORDER BY election DESC`,
      [discordId, e],
    );
    return rows;
  }
  return [...mem.applications.values()]
    .filter(a => a.discord_id === discordId && a.election < e)
    .sort((a, b) => b.election - a.election);
}

// Count of SUBMITTED candidacies per bracket in one election — powers the public
// election-status board. Drafts don't count (they aren't in the race yet). Every race
// of that election starts at 0, so the caller never has to guard a missing bracket.
async function getCandidateCounts(election) {
  const e = electionNo(election);
  const counts = Object.fromEntries(bracketsFor(e).map(b => [b.id, 0]));
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT bracket, COUNT(*)::int AS n
       FROM applications
       WHERE election = $1 AND status = 'submitted' AND bracket IS NOT NULL
       GROUP BY bracket`,
      [e],
    );
    for (const r of rows) if (r.bracket in counts) counts[r.bracket] = r.n;
  } else {
    for (const a of mem.applications.values()) {
      if (a.election === e && a.status === 'submitted' && a.bracket in counts) counts[a.bracket]++;
    }
  }
  return counts;
}

// Submitted candidates in one election, for the voter match tool + candidate profiles.
// `discord_id` is returned so the server can derive an OPAQUE per-candidate id (a hash)
// — it is never sent to the client. `answers`/`positions`/`pitch`/`display_name` are the
// candidate's consented-public submission; the server decides which fields reach the
// client (e.g. names are withheld until voting opens). Never returns wallet or
// discord_username. Read-only.
async function getCandidates(election) {
  const e = electionNo(election);
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT discord_id, display_name, bracket, pitch, positions, answers, avatar
       FROM applications
       WHERE election = $1 AND status = 'submitted'
       ORDER BY submitted_at ASC NULLS LAST`,
      [e],
    );
    return rows;
  }
  return [...mem.applications.values()]
    .filter(a => a.election === e && a.status === 'submitted')
    .sort((a, b) => (a.submitted_at ?? Infinity) - (b.submitted_at ?? Infinity))
    .map(a => ({ discord_id: a.discord_id, display_name: a.display_name, bracket: a.bracket, pitch: a.pitch, positions: a.positions || {}, answers: a.answers || {}, avatar: a.avatar || null }));
}

// Create or update the user's application in one election. `status` is 'draft' or
// 'submitted'.
async function saveApplication(row) {
  const { discordId, discordUsername, ethWallet, bracket, displayName, pitch, answers, positions, status, avatar } = row;
  const e = electionNo(row.election);
  const submitted = status === 'submitted';
  if (usePg) {
    const { rows } = await pool.query(
      `INSERT INTO applications
         (election, discord_id, discord_username, eth_wallet, bracket, display_name, pitch, answers, positions, status, avatar, updated_at, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now(), ${submitted ? 'now()' : 'NULL'})
       ON CONFLICT (election, discord_id) DO UPDATE SET
         discord_username = EXCLUDED.discord_username,
         eth_wallet       = EXCLUDED.eth_wallet,
         bracket          = EXCLUDED.bracket,
         display_name     = EXCLUDED.display_name,
         pitch            = EXCLUDED.pitch,
         answers          = EXCLUDED.answers,
         positions        = EXCLUDED.positions,
         status           = EXCLUDED.status,
         avatar           = COALESCE(EXCLUDED.avatar, applications.avatar),
         updated_at       = now(),
         submitted_at     = ${submitted ? 'COALESCE(applications.submitted_at, now())' : 'applications.submitted_at'}
       RETURNING discord_id, display_name, pitch, answers, positions, bracket, status, submitted_at, updated_at`,
      [e, discordId, discordUsername, ethWallet, bracket, displayName, pitch, JSON.stringify(answers || {}), JSON.stringify(positions || {}), status, avatar || null],
    );
    return rows[0];
  }
  const key = `${e}|${discordId}`;
  const existing = mem.applications.get(key);
  const saved = {
    election: e,
    discord_id: discordId,
    discord_username: discordUsername,
    eth_wallet: ethWallet,
    bracket,
    display_name: displayName,
    pitch,
    answers: answers || {},
    positions: positions || {},
    status,
    avatar: avatar || existing?.avatar || null,
    created_at: existing?.created_at ?? Date.now(),
    updated_at: Date.now(),
    submitted_at: submitted ? (existing?.submitted_at ?? Date.now()) : (existing?.submitted_at ?? null),
  };
  mem.applications.set(key, saved);
  return saved;
}

// Refresh a candidate's stored avatar in one election from their latest login — no-op
// when they have no application row there or the new value is empty. Best-effort:
// never throws.
async function updateApplicationAvatar(discordId, avatar, election) {
  if (!discordId || !avatar) return;
  try {
    const e = electionNo(election);
    if (usePg) {
      await pool.query(`UPDATE applications SET avatar = $3 WHERE election = $1 AND discord_id = $2`, [e, discordId, avatar]);
    } else {
      const a = mem.applications.get(`${e}|${discordId}`);
      if (a) a.avatar = avatar;
    }
  } catch (err) {
    console.error('[db] avatar refresh failed:', err.message);
  }
}

// --- public holder profiles (opt-in showcase pages) ---

// Enable (or refresh) a holder's public profile. Row presence = consent, so this is
// the single write path for both first enable and the identity self-heal on login.
async function upsertHolderProfile({ discordId, slug, displayName, avatar, ethWallet }) {
  if (usePg) {
    await pool.query(
      `INSERT INTO holder_profiles (discord_id, slug, display_name, avatar, eth_wallet)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (discord_id) DO UPDATE SET
         slug         = EXCLUDED.slug,
         display_name = EXCLUDED.display_name,
         avatar       = EXCLUDED.avatar,
         eth_wallet   = EXCLUDED.eth_wallet,
         updated_at   = now()`,
      [discordId, slug, displayName, avatar, ethWallet],
    );
  } else {
    const existing = mem.holderProfiles.get(discordId);
    mem.holderProfiles.set(discordId, {
      discord_id: discordId, slug, display_name: displayName, avatar, eth_wallet: ethWallet,
      created_at: existing?.created_at ?? Date.now(), updated_at: Date.now(),
    });
  }
}

// Disable = hard delete. Nothing remains server-side once the holder opts out.
async function deleteHolderProfile(discordId) {
  if (usePg) {
    await pool.query(`DELETE FROM holder_profiles WHERE discord_id = $1`, [discordId]);
  } else {
    mem.holderProfiles.delete(discordId);
  }
}

async function getHolderProfileByDiscord(discordId) {
  if (usePg) {
    const { rows } = await pool.query(`SELECT * FROM holder_profiles WHERE discord_id = $1`, [discordId]);
    return rows[0] || null;
  }
  return mem.holderProfiles.get(discordId) || null;
}

async function getHolderProfileBySlug(slug) {
  if (usePg) {
    const { rows } = await pool.query(`SELECT * FROM holder_profiles WHERE slug = $1`, [slug]);
    return rows[0] || null;
  }
  return [...mem.holderProfiles.values()].find(p => p.slug === slug) || null;
}

// All profiles, for the hourly avatar refresh loop (same staleness problem as
// candidate avatars — Highrise icon URLs are versioned and 404 after a restyle).
async function getHolderProfiles() {
  if (usePg) {
    const { rows } = await pool.query(`SELECT discord_id, slug, avatar FROM holder_profiles`);
    return rows;
  }
  return [...mem.holderProfiles.values()].map(p => ({ discord_id: p.discord_id, slug: p.slug, avatar: p.avatar }));
}

async function updateHolderProfileAvatar(discordId, avatar) {
  if (!discordId || !avatar) return;
  try {
    if (usePg) {
      await pool.query(`UPDATE holder_profiles SET avatar = $2, updated_at = now() WHERE discord_id = $1`, [discordId, avatar]);
    } else {
      const p = mem.holderProfiles.get(discordId);
      if (p) p.avatar = avatar;
    }
  } catch (err) {
    console.error('[db] holder profile avatar refresh failed:', err.message);
  }
}

// --- linked wallets (a profile's showcase wallets — SHOWCASE-ONLY, never eligibility) ---
//
// Two independent truths per wallet:
//   highriseLinked — the wallet the member's Highrise account points at (an association).
//   verified       — a MetaMask signature proved key control (true ownership; exclusive).
// A wallet can be both (the Highrise wallet, signed) or either alone.

// mem-row → the flag shape, tolerating any legacy `source`-only rows.
function memWalletFlags(r) {
  return {
    highriseLinked: r.highrise_linked ?? (r.source === 'highrise'),
    verified: r.verified ?? (r.source === 'connected'),
  };
}

// A member's showcase wallets, Highrise anchor first, deduped by address. Pass `anchorWallet`
// (the profile's eth_wallet) so it's guaranteed present exactly once and flagged highriseLinked —
// this is what stops a wallet that is both the anchor and signed from appearing (and duplicating) twice.
async function getLinkedWallets(discordId, anchorWallet = null) {
  let rows;
  if (usePg) {
    const res = await pool.query(
      `SELECT wallet, highrise_linked AS "highriseLinked", verified FROM linked_wallets
       WHERE discord_id = $1 ORDER BY highrise_linked DESC, verified_at ASC`, [discordId]);
    rows = res.rows;
  } else {
    rows = [...mem.linkedWallets.values()]
      .filter(w => w.discord_id === discordId)
      .map(w => ({ wallet: w.wallet, ...memWalletFlags(w), verified_at: w.verified_at }))
      .sort((a, b) => (b.highriseLinked - a.highriseLinked) || (a.verified_at - b.verified_at))
      .map(({ verified_at, ...w }) => w);
  }
  const anchor = (anchorWallet || '').toLowerCase();
  const seen = new Set();
  const out = [];
  for (const w of rows) {
    const a = String(w.wallet).toLowerCase();
    if (seen.has(a)) continue;
    seen.add(a);
    out.push({ wallet: a, highriseLinked: a === anchor ? true : !!w.highriseLinked, verified: !!w.verified });
  }
  if (anchor && !seen.has(anchor)) out.unshift({ wallet: anchor, highriseLinked: true, verified: false });
  out.sort((x, y) => (y.highriseLinked - x.highriseLinked));
  return out;
}

// Mark `wallet` as the member's current Highrise anchor. Also demotes any previous anchor of
// this member and drops rows that end up neither linked nor verified — so when a member's
// Highrise account switches wallets, the stale anchor doesn't linger on their profile.
async function setHighriseAnchor(discordId, wallet) {
  const w = String(wallet).toLowerCase();
  if (usePg) {
    await pool.query(`UPDATE linked_wallets SET highrise_linked = false WHERE discord_id = $1 AND wallet <> $2 AND highrise_linked = true`, [discordId, w]);
    await pool.query(`DELETE FROM linked_wallets WHERE discord_id = $1 AND wallet <> $2 AND highrise_linked = false AND verified = false`, [discordId, w]);
    await pool.query(
      `INSERT INTO linked_wallets (discord_id, wallet, source, highrise_linked, verified)
       VALUES ($1,$2,'highrise',true,false)
       ON CONFLICT (discord_id, wallet) DO UPDATE SET highrise_linked = true`,
      [discordId, w]);
    return;
  }
  for (const [k, r] of mem.linkedWallets) {
    if (r.discord_id !== discordId || r.wallet === w) continue;
    r.highrise_linked = false;
    if (!r.verified) mem.linkedWallets.delete(k);
  }
  const cur = mem.linkedWallets.get(`${discordId}|${w}`);
  mem.linkedWallets.set(`${discordId}|${w}`, {
    discord_id: discordId, wallet: w, highrise_linked: true, verified: !!cur?.verified,
    label: cur?.label ?? null, verified_at: cur?.verified_at ?? Date.now(),
  });
}

// Prove key control of `wallet` (a MetaMask signature already verified upstream). Sets verified.
// Exclusive, latest-proof-wins: at most ONE member holds a wallet's verification, but a fresh
// signature always TRANSFERS it — only the key holder can ever sign, so whoever proves control
// now IS the current owner. First-claim-forever would let a phished signature squat a wallet
// with no recovery; with transfer, the true owner reclaims in one sign and the squatter's badge
// silently drops. Returns { ok:true, reclaimedFrom? } — reclaimedFrom is the previous holder's
// discord_id when a transfer happened (callers event-log it as an audit trail).
async function verifyWallet(discordId, wallet) {
  const w = String(wallet).toLowerCase();
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize per-wallet so two simultaneous verifies can't both pass the demote step.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`vw:${w}`]);
      const { rows } = await client.query(
        `SELECT discord_id FROM linked_wallets WHERE wallet = $1 AND verified = true`, [w]);
      const prev = rows[0] && rows[0].discord_id !== discordId ? rows[0].discord_id : null;
      if (prev) {
        // Demote the previous holder BEFORE our insert (the partial unique index on
        // (wallet) WHERE verified allows only one). A row left neither Highrise-linked
        // nor verified says nothing anymore — drop it.
        await client.query(
          `UPDATE linked_wallets SET verified = false WHERE wallet = $1 AND discord_id = $2`, [w, prev]);
        await client.query(
          `DELETE FROM linked_wallets WHERE wallet = $1 AND discord_id = $2 AND highrise_linked = false AND verified = false`,
          [w, prev]);
      }
      await client.query(
        `INSERT INTO linked_wallets (discord_id, wallet, source, highrise_linked, verified)
         VALUES ($1,$2,'connected',false,true)
         ON CONFLICT (discord_id, wallet) DO UPDATE SET verified = true`,
        [discordId, w]);
      await client.query('COMMIT');
      return { ok: true, ...(prev ? { reclaimedFrom: prev } : {}) };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.code === '23505') return { ok: false, reason: 'conflict' }; // partial-unique backstop
      throw err;
    } finally {
      client.release();
    }
  }
  let prev = null;
  for (const [k, r] of mem.linkedWallets) {
    if (r.wallet !== w || !r.verified || r.discord_id === discordId) continue;
    prev = r.discord_id;
    r.verified = false;
    if (!r.highrise_linked) mem.linkedWallets.delete(k);
  }
  const cur = mem.linkedWallets.get(`${discordId}|${w}`);
  mem.linkedWallets.set(`${discordId}|${w}`, {
    discord_id: discordId, wallet: w, highrise_linked: !!cur?.highrise_linked, verified: true,
    label: cur?.label ?? null, verified_at: cur?.verified_at ?? Date.now(),
  });
  return { ok: true, ...(prev ? { reclaimedFrom: prev } : {}) };
}

// Remove a showcase wallet. The Highrise anchor (highrise_linked) is protected — only a
// standalone verified/connected wallet can be removed.
async function unlinkWallet(discordId, wallet) {
  const w = String(wallet).toLowerCase();
  if (usePg) {
    await pool.query(`DELETE FROM linked_wallets WHERE discord_id = $1 AND wallet = $2 AND highrise_linked = false`, [discordId, w]);
  } else {
    const r = mem.linkedWallets.get(`${discordId}|${w}`);
    if (r && !r.highrise_linked) mem.linkedWallets.delete(`${discordId}|${w}`);
  }
}

// Every ENABLED public profile that shows `wallet`, with its trust tier — powers the
// marketplace asset card's "who holds this" block. At most ONE profile can signature-
// verify a wallet, but several may merely Highrise-link it (the rental case), so the
// caller decides what's unambiguous enough to show. Verified first.
// Only opted-in holders appear (disable hard-deletes the row = consent withdrawn).
async function getProfilesForWallet(wallet) {
  const w = String(wallet || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(w)) return [];
  const out = [];
  const seen = new Set();
  const push = (p, verified, highriseLinked) => {
    if (!p || seen.has(p.slug)) return;
    seen.add(p.slug);
    out.push({ slug: p.slug, name: p.name, avatar: p.avatar || null, verified: !!verified, highriseLinked: !!highriseLinked });
  };
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT hp.slug, hp.display_name AS name, hp.avatar,
              lw.verified, lw.highrise_linked AS "highriseLinked"
         FROM linked_wallets lw JOIN holder_profiles hp ON hp.discord_id = lw.discord_id
        WHERE lw.wallet = $1
        ORDER BY lw.verified DESC`, [w]);
    for (const r of rows) push(r, r.verified, r.highriseLinked);
    // A profile whose Highrise anchor is this wallet but whose linked_wallets row hasn't
    // been written yet (pre-multi-wallet rows) still counts as a Highrise-link.
    const { rows: anchors } = await pool.query(
      `SELECT slug, display_name AS name, avatar FROM holder_profiles WHERE eth_wallet = $1`, [w]);
    for (const r of anchors) push(r, false, true);
    return out;
  }
  const claims = [...mem.linkedWallets.values()].filter(r => r.wallet === w)
    .sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0));
  for (const r of claims) {
    const hp = mem.holderProfiles.get(r.discord_id);
    if (hp) push({ slug: hp.slug, name: hp.display_name, avatar: hp.avatar }, r.verified, r.highrise_linked);
  }
  for (const hp of mem.holderProfiles.values()) {
    if (String(hp.eth_wallet || '').toLowerCase() === w) push({ slug: hp.slug, name: hp.display_name, avatar: hp.avatar }, false, true);
  }
  return out;
}

// Batch form of getProfilesForWallet: every enabled profile that shows any of `wallets`,
// keyed by wallet. One round trip instead of one per wallet, which is what a list of offers
// needs — a book of a few hundred bids can name a few dozen distinct makers, and asking the
// database once per bidder would turn a page render into a queue of queries.
// Same consent model and same shape as the single-wallet read; the caller still decides what
// counts as unambiguous enough to show.
async function getProfilesForWallets(wallets) {
  const list = [...new Set((wallets || [])
    .map(w => String(w || '').toLowerCase())
    .filter(w => /^0x[0-9a-f]{40}$/.test(w)))];
  const out = new Map(list.map(w => [w, []]));
  if (!list.length) return out;
  const push = (w, p, verified, highriseLinked) => {
    const arr = out.get(w);
    if (!arr || !p || arr.some(x => x.slug === p.slug)) return;
    arr.push({ slug: p.slug, name: p.name, avatar: p.avatar || null, verified: !!verified, highriseLinked: !!highriseLinked });
  };
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT lw.wallet, hp.slug, hp.display_name AS name, hp.avatar,
              lw.verified, lw.highrise_linked AS "highriseLinked"
         FROM linked_wallets lw JOIN holder_profiles hp ON hp.discord_id = lw.discord_id
        WHERE lw.wallet = ANY($1::text[])
        ORDER BY lw.verified DESC`, [list]);
    for (const r of rows) push(r.wallet, r, r.verified, r.highriseLinked);
    // Pre-multi-wallet rows: the Highrise anchor counts as a Highrise-link even with no
    // linked_wallets row written yet. Mirrors the single-wallet read.
    const { rows: anchors } = await pool.query(
      `SELECT eth_wallet AS wallet, slug, display_name AS name, avatar
         FROM holder_profiles WHERE eth_wallet = ANY($1::text[])`, [list]);
    for (const r of anchors) push(r.wallet, r, false, true);
    return out;
  }
  const want = new Set(list);
  for (const r of [...mem.linkedWallets.values()].sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0))) {
    if (!want.has(r.wallet)) continue;
    const hp = mem.holderProfiles.get(r.discord_id);
    if (hp) push(r.wallet, { slug: hp.slug, name: hp.display_name, avatar: hp.avatar }, r.verified, r.highrise_linked);
  }
  for (const hp of mem.holderProfiles.values()) {
    const w = String(hp.eth_wallet || '').toLowerCase();
    if (want.has(w)) push(w, { slug: hp.slug, name: hp.display_name, avatar: hp.avatar }, false, true);
  }
  return out;
}

// The enabled profile (if any) that has signature-VERIFIED this wallet — the true owner.
// Returns { discordId, slug, name } or null. Used to flag a wallet as owned elsewhere.
async function getVerifiedOwnerProfile(wallet) {
  const w = String(wallet).toLowerCase();
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT lw.discord_id, hp.slug, hp.display_name AS name
       FROM linked_wallets lw JOIN holder_profiles hp ON hp.discord_id = lw.discord_id
       WHERE lw.wallet = $1 AND lw.verified = true LIMIT 1`, [w]);
    return rows[0] ? { discordId: rows[0].discord_id, slug: rows[0].slug, name: rows[0].name } : null;
  }
  const r = [...mem.linkedWallets.values()].find(x => x.wallet === w && x.verified);
  if (!r) return null;
  const hp = mem.holderProfiles.get(r.discord_id);
  return hp ? { discordId: r.discord_id, slug: hp.slug, name: hp.display_name } : null;
}

// The showcase wallets behind a public profile slug (only if the profile is enabled). Each
// wallet carries `verifiedElsewhere` = the profile that owns it, when that's a DIFFERENT member.
async function getProfileWalletsBySlug(slug) {
  const profile = await getHolderProfileBySlug(slug);
  if (!profile) return null;
  const wallets = await getLinkedWallets(profile.discord_id, profile.eth_wallet);
  for (const w of wallets) {
    if (w.verified) { w.verifiedElsewhere = null; continue; } // this profile is the owner
    const owner = await getVerifiedOwnerProfile(w.wallet);
    w.verifiedElsewhere = owner && owner.discordId !== profile.discord_id ? { slug: owner.slug, name: owner.name } : null;
  }
  return { profile, wallets };
}

// Resolve a marketplace search term to an enabled profile by slug or display name
// (case-insensitive). Returns { profile, wallets } or null.
async function findEnabledProfileByQuery(q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return null;
  let profile = null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT * FROM holder_profiles WHERE slug = $1 OR lower(display_name) = $1 LIMIT 1`, [needle]);
    profile = rows[0] || null;
  } else {
    profile = [...mem.holderProfiles.values()]
      .find(p => p.slug === needle || String(p.display_name || '').toLowerCase() === needle) || null;
  }
  if (!profile) return null;
  return getProfileWalletsBySlug(profile.slug);
}

// --- official ballots (one per voter per race per round, insert-only) ---

// Cast one pick. A voter may hold up to `maxPicks` distinct picks per race (= the
// race's seat count); each pick is insert-only, so a cast pick can never be changed —
// only the unused remaining picks can still be added. Returns:
//   { row, count }            on success (count = total picks the voter now holds here)
//   { row: null, reason }     on rejection — 'duplicate' (already picked this choice)
//                             or 'cap' (already used all maxPicks).
// The pg path serializes concurrent casts for the same voter+race with an advisory
// lock so two simultaneous submits can't slip past the cap. Every read and write is
// scoped to one election, so a past term's ballots never count against this one.
async function castBallot({ choice, receipt, ...rest }) {
  const out = await castBallots({ ...rest, choices: [choice], receipts: [receipt] });
  return out.rows ? { row: out.rows[0], count: out.count } : { row: null, reason: out.reason };
}

// Cast several picks in one race at once (the ballot's "vote for all of them" button).
// All or nothing: one transaction, under the same advisory lock, so either every pick
// lands with its own receipt or none does. Returns:
//   { rows, count }                 on success (count = total picks the voter now holds)
//   { rows: null, reason, held }    'duplicate' (one is already picked, or picked twice)
//                                   or 'cap' (held + new would pass maxPicks)
async function castBallots({ election, discordId, bracket, round, choices, receipts, maxPicks = 1 }) {
  const e = electionNo(election);
  if (!Array.isArray(choices) || !choices.length || choices.length !== receipts?.length) {
    throw new Error('castBallots needs one receipt per choice');
  }
  const check = held => {
    const mine = new Set(held.map(r => r.choice));
    if (new Set(choices).size !== choices.length || choices.some(c => mine.has(c))) return 'duplicate';
    if (held.length + choices.length > maxPicks) return 'cap';
    return null;
  };
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`${e}|${discordId}|${bracket}|${round}`]);
      const { rows: existing } = await client.query(
        `SELECT choice FROM ballots WHERE election=$1 AND discord_id=$2 AND bracket=$3 AND round=$4`,
        [e, discordId, bracket, round]);
      const reason = check(existing);
      if (reason) { await client.query('ROLLBACK'); return { rows: null, reason, held: existing.length }; }
      const rows = [];
      for (let i = 0; i < choices.length; i++) {
        const { rows: r } = await client.query(
          `INSERT INTO ballots (election, discord_id, bracket, round, choice, receipt)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING discord_id, bracket, round, choice, receipt, cast_at`,
          [e, discordId, bracket, round, choices[i], receipts[i]]);
        rows.push(r[0]);
      }
      await client.query('COMMIT');
      return { rows, count: existing.length + rows.length };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  const existing = [...mem.ballots.values()].filter(b => b.election === e && b.discord_id === discordId && b.bracket === bracket && Number(b.round) === Number(round));
  const reason = check(existing);
  if (reason) return { rows: null, reason, held: existing.length };
  const rows = choices.map((choice, i) => {
    const row = { election: e, discord_id: discordId, bracket, round, choice, receipt: receipts[i], cast_at: Date.now() };
    mem.ballots.set(`${e}|${discordId}|${bracket}|${round}|${choice}`, row);
    const { election: _e, ...out } = row;
    return out;
  });
  return { rows, count: existing.length + rows.length };
}

// Set a voter's picks in one race to exactly `choices` (0..maxPicks), for elections where
// votes can change until voting closes. A pick that stays keeps its row and receipt; a
// dropped pick is deleted (its receipt stops counting); a new pick gets the next receipt
// from `newReceipt()`. One transaction under the same advisory lock as castBallots.
// Returns { rows, added, removed } (rows = the voter's picks here afterwards), or
// { rows: null, reason: 'duplicate' | 'cap' } when `choices` repeats or is too long.
async function setBallots({ election, discordId, bracket, round, choices, maxPicks = 1, newReceipt }) {
  const e = electionNo(election);
  if (!Array.isArray(choices) || typeof newReceipt !== 'function') throw new Error('setBallots needs choices and newReceipt');
  if (new Set(choices).size !== choices.length) return { rows: null, reason: 'duplicate' };
  if (choices.length > maxPicks) return { rows: null, reason: 'cap' };
  const want = new Set(choices);
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`${e}|${discordId}|${bracket}|${round}`]);
      const { rows: existing } = await client.query(
        `SELECT choice FROM ballots WHERE election=$1 AND discord_id=$2 AND bracket=$3 AND round=$4`,
        [e, discordId, bracket, round]);
      const have = new Set(existing.map(r => r.choice));
      const drop = [...have].filter(c => !want.has(c));
      const add = choices.filter(c => !have.has(c));
      if (drop.length) {
        await client.query(
          `DELETE FROM ballots WHERE election=$1 AND discord_id=$2 AND bracket=$3 AND round=$4 AND choice = ANY($5)`,
          [e, discordId, bracket, round, drop]);
      }
      for (const choice of add) {
        await client.query(
          `INSERT INTO ballots (election, discord_id, bracket, round, choice, receipt) VALUES ($1, $2, $3, $4, $5, $6)`,
          [e, discordId, bracket, round, choice, newReceipt()]);
      }
      const { rows } = await client.query(
        `SELECT discord_id, bracket, round, choice, receipt, cast_at FROM ballots
          WHERE election=$1 AND discord_id=$2 AND bracket=$3 AND round=$4 ORDER BY cast_at`,
        [e, discordId, bracket, round]);
      await client.query('COMMIT');
      return { rows, added: add.length, removed: drop.length };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  const mine = [...mem.ballots.entries()].filter(([, b]) => b.election === e && b.discord_id === discordId && b.bracket === bracket && Number(b.round) === Number(round));
  const have = new Set(mine.map(([, b]) => b.choice));
  let removed = 0;
  for (const [key, b] of mine) if (!want.has(b.choice)) { mem.ballots.delete(key); removed++; }
  const add = choices.filter(c => !have.has(c));
  for (const choice of add) {
    mem.ballots.set(`${e}|${discordId}|${bracket}|${round}|${choice}`,
      { election: e, discord_id: discordId, bracket, round, choice, receipt: newReceipt(), cast_at: Date.now() });
  }
  const rows = [...mem.ballots.values()]
    .filter(b => b.election === e && b.discord_id === discordId && b.bracket === bracket && Number(b.round) === Number(round))
    .map(({ election: _e, ...out }) => out);
  return { rows, added: add.length, removed };
}

// The caller's OWN ballots in one election (all rounds) — to render "you've voted" +
// the receipt. Own-data exception: never call this for anyone but the session user.
async function getBallotsFor(discordId, election) {
  const e = electionNo(election);
  if (!discordId) return [];
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT bracket, round, choice, receipt, cast_at
       FROM ballots WHERE election = $1 AND discord_id = $2`,
      [e, discordId],
    );
    return rows;
  }
  return [...mem.ballots.values()]
    .filter(b => b.election === e && b.discord_id === discordId)
    .map(({ discord_id, election: _e, ...rest }) => rest);
}

// All receipt codes — [{ bracket, round, receipt }], sorted by code so the published
// list's order reveals nothing about when each ballot was cast (insertion order would
// correlate with the timestamped audit trail). Codes are random and carry no link to
// voter or choice, so publishing them is safe; voters verify inclusion by finding
// their own code, and the list's length must equal the published turnout.
async function getBallotReceipts(election) {
  const e = electionNo(election);
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT bracket, round, receipt FROM ballots WHERE election = $1 ORDER BY receipt ASC`,
      [e],
    );
    return rows;
  }
  return [...mem.ballots.values()]
    .filter(b => b.election === e)
    .map(b => ({ bracket: b.bracket, round: b.round, receipt: b.receipt }))
    .sort((a, b) => a.receipt.localeCompare(b.receipt));
}

// Aggregate tallies for one election — [{ bracket, round, choice, n }]. No voter
// identities; this is the ONLY read path the results computation uses.
async function getBallotTallies(election) {
  const e = electionNo(election);
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT bracket, round, choice, COUNT(*)::int AS n
       FROM ballots WHERE election = $1 GROUP BY bracket, round, choice`,
      [e],
    );
    return rows;
  }
  const agg = new Map();
  for (const b of mem.ballots.values()) {
    if (b.election !== e) continue;
    const key = `${b.bracket}|${b.round}|${b.choice}`;
    agg.set(key, (agg.get(key) || 0) + 1);
  }
  return [...agg.entries()].map(([key, n]) => {
    const [bracket, round, choice] = key.split('|');
    return { bracket, round: Number(round), choice, n };
  });
}

// --- community-poll votes (one per voter per poll, insert-only) ---

// Cast one poll vote. Insert-only — a cast vote can never be changed. Returns
//   { row }                     on success
//   { row: null, reason }       on rejection — 'already' (this account voted) or
//                               'wallet' (this wallet voted from another account).
// The pg path serializes concurrent casts for the same voter/wallet with advisory
// locks so two simultaneous submits can't slip past the one-vote rule.
async function castPollVote({ pollId, discordId, wallet, choice, receipt }) {
  const w = String(wallet || '').trim().toLowerCase();
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`poll|${pollId}|${discordId}`]);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`poll|${pollId}|${w}`]);
      const { rows: dupe } = await client.query(
        `SELECT discord_id FROM poll_votes WHERE poll_id = $1 AND (discord_id = $2 OR wallet = $3)`,
        [pollId, discordId, w]);
      if (dupe.length) {
        await client.query('ROLLBACK');
        return { row: null, reason: dupe.some(r => r.discord_id === discordId) ? 'already' : 'wallet' };
      }
      const { rows } = await client.query(
        `INSERT INTO poll_votes (poll_id, discord_id, wallet, choice, receipt)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING poll_id, choice, receipt, cast_at`,
        [pollId, discordId, w, choice, receipt]);
      await client.query('COMMIT');
      return { row: rows[0] };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  if (mem.pollVotes.has(`${pollId}|${discordId}`)) return { row: null, reason: 'already' };
  for (const v of mem.pollVotes.values()) {
    if (v.poll_id === pollId && v.wallet === w) return { row: null, reason: 'wallet' };
  }
  const row = { poll_id: pollId, discord_id: discordId, wallet: w, choice, receipt, cast_at: Date.now() };
  mem.pollVotes.set(`${pollId}|${discordId}`, row);
  return { row };
}

// The caller's OWN poll votes — to render "you voted" + the receipt. Own-data
// exception: never call this for anyone but the session user.
async function getPollVotesFor(discordId) {
  if (!discordId) return [];
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT poll_id, choice, receipt, cast_at FROM poll_votes WHERE discord_id = $1`,
      [discordId],
    );
    return rows;
  }
  return [...mem.pollVotes.values()]
    .filter(v => v.discord_id === discordId)
    .map(({ discord_id, wallet, ...rest }) => rest);
}

// Aggregate tallies — [{ poll_id, choice, n }]. No voter identities; this is the
// only read path the published results use (turnout is derived from it too).
async function getPollTallies() {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT poll_id, choice, COUNT(*)::int AS n FROM poll_votes GROUP BY poll_id, choice`,
    );
    return rows;
  }
  const agg = new Map();
  for (const v of mem.pollVotes.values()) {
    const key = `${v.poll_id}|${v.choice}`;
    agg.set(key, (agg.get(key) || 0) + 1);
  }
  return [...agg.entries()].map(([key, n]) => {
    const [poll_id, choice] = key.split('|');
    return { poll_id, choice, n };
  });
}

// A poll's receipt codes, sorted by code so the published list's order reveals
// nothing about when each vote was cast. Codes are random and linked to neither
// voter nor choice; voters verify inclusion by finding their own code, and the
// list's length must equal the published turnout.
async function getPollReceipts(pollId) {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT receipt FROM poll_votes WHERE poll_id = $1 ORDER BY receipt ASC`, [pollId]);
    return rows.map(r => r.receipt);
  }
  return [...mem.pollVotes.values()]
    .filter(v => v.poll_id === pollId)
    .map(v => v.receipt)
    .sort((a, b) => a.localeCompare(b));
}

// --- event feedback (lib/feedback.js) ---

// Put people on a form's guest list: [{ id, minutes }]. Safe to run again; the last
// minutes win.
async function addFeedbackGuests(formId, guests) {
  if (usePg) {
    const { rowCount } = await pool.query(
      `INSERT INTO feedback_guests (form_id, highrise_id, minutes)
       SELECT $1, g.id, g.minutes FROM jsonb_to_recordset($2::jsonb) AS g(id TEXT, minutes INTEGER)
       ON CONFLICT (form_id, highrise_id) DO UPDATE SET minutes = EXCLUDED.minutes`,
      [formId, JSON.stringify(guests)]);
    return rowCount;
  }
  for (const g of guests) mem.feedbackGuests.set(`${formId}|${g.id}`, g.minutes);
  return guests.length;
}

async function isFeedbackGuest(formId, highriseId) {
  if (!highriseId) return false;
  if (usePg) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM feedback_guests WHERE form_id = $1 AND highrise_id = $2`, [formId, highriseId]);
    return rowCount > 0;
  }
  return mem.feedbackGuests.has(`${formId}|${highriseId}`);
}

// The caller's OWN answers, to carry on where they stopped. Never call this for anyone
// but the session user.
async function getFeedback(formId, highriseId) {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT answers, done_at FROM feedback_answers WHERE form_id = $1 AND highrise_id = $2`, [formId, highriseId]);
    return rows[0] || null;
  }
  return mem.feedbackAnswers.get(`${formId}|${highriseId}`) || null;
}

// Save a guest's answers so far. `done` marks the end of the form, once; later changes
// keep the first finish.
async function saveFeedback({ formId, highriseId, answers, lang, done }) {
  if (usePg) {
    await pool.query(
      `INSERT INTO feedback_answers (form_id, highrise_id, answers, lang, done_at)
       VALUES ($1, $2, $3::jsonb, $4, CASE WHEN $5 THEN now() END)
       ON CONFLICT (form_id, highrise_id) DO UPDATE SET
         answers = EXCLUDED.answers, lang = EXCLUDED.lang, updated_at = now(),
         done_at = COALESCE(feedback_answers.done_at, EXCLUDED.done_at)`,
      [formId, highriseId, JSON.stringify(answers), lang, !!done]);
    return;
  }
  const key = `${formId}|${highriseId}`;
  const was = mem.feedbackAnswers.get(key);
  mem.feedbackAnswers.set(key, { answers, lang, done_at: was?.done_at || (done ? new Date() : null) });
}

// --- voter snapshot (the frozen holder set that may vote) ---

// Bulk-save a snapshot's wallets. Insert-only and idempotent: re-running a capture
// never overwrites or removes rows, so a snapshot can only ever grow by union —
// in practice the caller captures once and re-runs are no-ops.
async function saveVoterSnapshot(label, rows) {
  if (!label || !rows?.length) return 0;
  if (usePg) {
    let saved = 0;
    // Chunked multi-row inserts — the holder set is a few thousand rows at most.
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const values = [];
      const params = [label];
      chunk.forEach(r => {
        params.push(r.wallet.toLowerCase(), r.creatureCount | 0, r.landCount | 0);
        const b = params.length;
        values.push(`($1, $${b - 2}, $${b - 1}, $${b})`);
      });
      const res = await pool.query(
        `INSERT INTO voter_snapshots (label, wallet, creature_count, land_count)
         VALUES ${values.join(',')} ON CONFLICT (label, wallet) DO NOTHING`,
        params,
      );
      saved += res.rowCount;
    }
    return saved;
  }
  const snap = mem.voterSnapshots.get(label) || new Map();
  let saved = 0;
  for (const r of rows) {
    const w = r.wallet.toLowerCase();
    if (!snap.has(w)) {
      snap.set(w, { creature_count: r.creatureCount | 0, land_count: r.landCount | 0, captured_at: Date.now() });
      saved++;
    }
  }
  mem.voterSnapshots.set(label, snap);
  return saved;
}

// Size + capture time of a snapshot — null when it doesn't exist yet.
async function getVoterSnapshotInfo(label) {
  if (!label) return null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS wallets, MIN(captured_at) AS captured_at
       FROM voter_snapshots WHERE label = $1`, [label]);
    return rows[0]?.wallets ? { wallets: rows[0].wallets, capturedAt: rows[0].captured_at } : null;
  }
  const snap = mem.voterSnapshots.get(label);
  if (!snap?.size) return null;
  return { wallets: snap.size, capturedAt: new Date(Math.min(...[...snap.values()].map(r => r.captured_at))) };
}

// Is this wallet in the snapshot? The voting gate's membership test. Case-insensitive
// on the stored value: saveVoterSnapshot already lowercases on insert, but a wallet
// added out-of-band (a manual SQL insert from a block explorer's checksummed address)
// would otherwise never match the lowercased lookup and silently lock that voter out.
async function isInVoterSnapshot(label, wallet) {
  const w = (wallet || '').trim().toLowerCase();
  if (!label || !w) return false;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT 1 FROM voter_snapshots WHERE label = $1 AND lower(btrim(wallet)) = $2`, [label, w]);
    return !!rows.length;
  }
  return !!mem.voterSnapshots.get(label)?.has(w);
}

// --- chain index (lib/chain-index.js) ---

// Everything the index saved, to start from after a restart instead of from block zero.
async function loadChainIndex() {
  if (usePg) {
    const [o, e, c] = await Promise.all([
      pool.query('SELECT collection, token_id, owner, block FROM chain_owners'),
      pool.query('SELECT estate_id, parcels, block FROM chain_estates'),
      pool.query('SELECT chain, block, synced_at FROM chain_cursors'),
    ]);
    return {
      owners: o.rows.map(r => ({ collection: r.collection, tokenId: r.token_id, owner: r.owner, block: Number(r.block) })),
      estates: e.rows.map(r => ({ estateId: r.estate_id, parcels: r.parcels, block: Number(r.block) })),
      cursors: c.rows.map(r => ({ chain: r.chain, block: Number(r.block), syncedAt: r.synced_at })),
    };
  }
  return {
    owners: [...mem.chainOwners.values()],
    estates: [...mem.chainEstates.values()],
    cursors: [...mem.chainCursors.values()],
  };
}

// One batch from the index: new owners, burned tokens, minted estates and the cursor they
// bring the chain up to, all in one transaction. `synced` stamps the cursor as caught up.
async function saveChainIndex({ chain, block, synced = false, owners = [], burned = [], estates = [] }) {
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (owners.length) {
        await client.query(
          `INSERT INTO chain_owners (collection, token_id, owner, block)
           SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[])
           ON CONFLICT (collection, token_id) DO UPDATE SET owner = EXCLUDED.owner, block = EXCLUDED.block
           WHERE chain_owners.block <= EXCLUDED.block`,
          [owners.map(r => r.collection), owners.map(r => r.tokenId), owners.map(r => r.owner), owners.map(r => r.block)]);
      }
      if (burned.length) {
        await client.query(
          `DELETE FROM chain_owners o USING unnest($1::text[], $2::text[], $3::bigint[]) AS d(collection, token_id, block)
           WHERE o.collection = d.collection AND o.token_id = d.token_id AND o.block <= d.block`,
          [burned.map(r => r.collection), burned.map(r => r.tokenId), burned.map(r => r.block)]);
      }
      if (estates.length) {
        await client.query(
          `INSERT INTO chain_estates (estate_id, parcels, block)
           SELECT estate_id, parcels::jsonb, block FROM unnest($1::text[], $2::text[], $3::bigint[]) AS t(estate_id, parcels, block)
           ON CONFLICT (estate_id) DO UPDATE SET parcels = EXCLUDED.parcels, block = EXCLUDED.block
           WHERE chain_estates.block <= EXCLUDED.block`,
          [estates.map(e => e.estateId), estates.map(e => JSON.stringify(e.parcels)), estates.map(e => e.block)]);
      }
      await client.query(
        `INSERT INTO chain_cursors (chain, block, synced_at, updated_at)
         VALUES ($1, $2, CASE WHEN $3 THEN now() END, now())
         ON CONFLICT (chain) DO UPDATE SET
           block = GREATEST(chain_cursors.block, EXCLUDED.block),
           synced_at = COALESCE(EXCLUDED.synced_at, chain_cursors.synced_at),
           updated_at = now()`,
        [chain, block, !!synced]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return;
  }
  for (const r of owners) {
    const key = `${r.collection}|${r.tokenId}`;
    const had = mem.chainOwners.get(key);
    if (!had || had.block <= r.block) mem.chainOwners.set(key, { collection: r.collection, tokenId: r.tokenId, owner: r.owner, block: r.block });
  }
  for (const r of burned) {
    const key = `${r.collection}|${r.tokenId}`;
    const had = mem.chainOwners.get(key);
    if (had && had.block <= r.block) mem.chainOwners.delete(key);
  }
  for (const e of estates) {
    const had = mem.chainEstates.get(e.estateId);
    if (!had || had.block <= e.block) mem.chainEstates.set(e.estateId, { estateId: e.estateId, parcels: [...e.parcels], block: e.block });
  }
  const cur = mem.chainCursors.get(chain);
  mem.chainCursors.set(chain, {
    chain,
    block: Math.max(cur?.block ?? -1, block),
    syncedAt: synced ? new Date() : (cur?.syncedAt ?? null),
  });
}

// --- market floor snapshots (lowest active listing, one row per collection per day) ---

// Record (or refresh) a day's floor for a collection. `day` is a 'YYYY-MM-DD'
// string; repeated calls on the same day overwrite, so the latest read wins.
async function recordFloorSnapshot({ day, collection, ethFloor, usdFloor }) {
  if (!day || !collection) return;
  if (usePg) {
    await pool.query(
      `INSERT INTO floor_snapshots (captured_on, collection, eth_floor, usd_floor, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (captured_on, collection) DO UPDATE SET
         eth_floor  = EXCLUDED.eth_floor,
         usd_floor  = EXCLUDED.usd_floor,
         updated_at = now()`,
      [day, collection, ethFloor, usdFloor],
    );
  } else {
    mem.floorSnapshots.set(`${day}|${collection}`, {
      date: day, collection, eth_floor: ethFloor, usd_floor: usdFloor,
    });
  }
}

// Daily floor rows for the last `sinceDays` days, oldest first, both collections.
async function getFloorHistory(sinceDays = 730) {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT to_char(captured_on, 'YYYY-MM-DD') AS date, collection, eth_floor, usd_floor
       FROM floor_snapshots
       WHERE captured_on >= (CURRENT_DATE - $1::int)
       ORDER BY captured_on ASC`,
      [sinceDays],
    );
    return rows;
  }
  const cutoff = Date.now() - sinceDays * 86400000;
  return [...mem.floorSnapshots.values()]
    .filter(r => new Date(`${r.date}T00:00:00Z`).getTime() >= cutoff)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// --- market daily series (the price chart's own history) ---

const MARKET_DAILY_COLS = ['low_eth', 'high_eth', 'vol_eth', 'sales', 'floor_eth', 'eth_usd'];

/**
 * Write days into the chart's history. Each row is { date, collection, lowEth, highEth,
 * volEth, sales, floorEth, ethUsd, source }.
 *
 * A field left `undefined` keeps whatever the stored row has, so a source that only knows
 * the floor can write it without erasing the day's sales. Passing `null` clears a field.
 * Sent in chunks of 200 because the first backfill writes a few thousand days at once and
 * a round trip each would take minutes.
 */
async function upsertMarketDaily(rows) {
  const list = (rows || []).filter(r => r && r.date && r.collection);
  if (!list.length) return 0;
  if (!usePg) {
    for (const r of list) {
      const key = `${r.date}|${r.collection}`;
      const prev = mem.marketDaily.get(key) || { date: r.date, collection: r.collection };
      const next = { ...prev };
      const put = (col, v) => { if (v !== undefined) next[col] = v; };
      put('low_eth', r.lowEth); put('high_eth', r.highEth); put('vol_eth', r.volEth);
      put('sales', r.sales); put('floor_eth', r.floorEth); put('eth_usd', r.ethUsd);
      put('source', r.source);
      mem.marketDaily.set(key, next);
    }
    return list.length;
  }
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const values = [];
    const params = [];
    for (const r of chunk) {
      const base = params.length;
      params.push(r.date, r.collection, r.lowEth ?? null, r.highEth ?? null, r.volEth ?? null,
        r.sales ?? null, r.floorEth ?? null, r.ethUsd ?? null, r.source ?? null);
      values.push(`($${base + 1}::date, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`);
    }
    // COALESCE(EXCLUDED.x, stored) is what makes a partial write partial: a column the
    // caller had nothing to say about arrives as NULL and leaves the stored value alone.
    await pool.query(
      `INSERT INTO market_daily (traded_on, collection, ${MARKET_DAILY_COLS.join(', ')}, source)
       VALUES ${values.join(', ')}
       ON CONFLICT (traded_on, collection) DO UPDATE SET
         ${MARKET_DAILY_COLS.map(c => `${c} = COALESCE(EXCLUDED.${c}, market_daily.${c})`).join(', ')},
         source     = COALESCE(EXCLUDED.source, market_daily.source),
         updated_at = now()`,
      params,
    );
  }
  return list.length;
}

/** The whole stored series, oldest first, both collections. */
async function getMarketDaily() {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT to_char(traded_on, 'YYYY-MM-DD') AS date, collection,
              ${MARKET_DAILY_COLS.join(', ')}
       FROM market_daily ORDER BY traded_on ASC`,
    );
    return rows;
  }
  return [...mem.marketDaily.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** What each backfill covered, as { source -> { covers_from, covers_to, rows } }. */
async function getMarketSync() {
  const out = {};
  const rows = usePg
    ? (await pool.query(`SELECT source, to_char(covers_from, 'YYYY-MM-DD') AS covers_from,
                                to_char(covers_to, 'YYYY-MM-DD') AS covers_to, day_count FROM market_sync`)).rows
    : [...mem.marketSync.values()];
  for (const r of rows) out[r.source] = r;
  return out;
}

/** Record that a backfill finished, and the stretch of days it brought in. */
async function setMarketSync(source, { from, to, rows }) {
  if (usePg) {
    await pool.query(
      `INSERT INTO market_sync (source, covers_from, covers_to, day_count, ran_at)
       VALUES ($1, $2::date, $3::date, $4, now())
       ON CONFLICT (source) DO UPDATE SET
         covers_from = EXCLUDED.covers_from, covers_to = EXCLUDED.covers_to,
         day_count = EXCLUDED.day_count, ran_at = now()`,
      [source, from || null, to || null, rows ?? null],
    );
  } else {
    mem.marketSync.set(source, { source, covers_from: from || null, covers_to: to || null, day_count: rows ?? null });
  }
}

// --- house LAND orderbook (lib/land-book.js owns the rules; this is just the shelf) ---

const LAND_ORDER_COLS = `order_hash, offerer, token_id, currency, price_units, proceeds_units,
  start_time, end_time, counter, parameters, signature, status, status_reason,
  created_at, checked_at, closed_at`;

/**
 * Store one signed listing. Re-signing the same order (same hash) is a no-op rather than an
 * error: a seller who retries after a dropped connection should not see a failure for an
 * order we already hold.
 */
async function saveLandOrder(o) {
  if (usePg) {
    await pool.query(
      `INSERT INTO land_orders (order_hash, offerer, token_id, currency, price_units,
         proceeds_units, start_time, end_time, counter, parameters, signature, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'open')
       ON CONFLICT (order_hash) DO NOTHING`,
      [o.orderHash, o.offerer, String(o.tokenId), o.currency, o.priceUnits, o.proceedsUnits,
        o.startTime, o.endTime, String(o.counter), JSON.stringify(o.parameters), o.signature],
    );
    return;
  }
  if (mem.landOrders.has(o.orderHash)) return;
  mem.landOrders.set(o.orderHash, {
    order_hash: o.orderHash, offerer: o.offerer, token_id: String(o.tokenId), currency: o.currency,
    price_units: String(o.priceUnits), proceeds_units: String(o.proceedsUnits),
    start_time: o.startTime, end_time: o.endTime, counter: String(o.counter),
    parameters: o.parameters, signature: o.signature, status: 'open', status_reason: null,
    created_at: new Date(), checked_at: null, closed_at: null,
  });
}

/** Every order we still believe is live, newest first. The active set is tens of rows. */
async function getOpenLandOrders() {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT ${LAND_ORDER_COLS} FROM land_orders WHERE status = 'open' ORDER BY created_at DESC`,
    );
    return rows;
  }
  return [...mem.landOrders.values()]
    .filter(r => r.status === 'open')
    .sort((a, b) => b.created_at - a.created_at);
}

/** One order by hash, whatever its status — the buy and cancel paths both start here. */
async function getLandOrder(orderHash) {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT ${LAND_ORDER_COLS} FROM land_orders WHERE order_hash = $1`, [String(orderHash).toLowerCase()],
    );
    return rows[0] || null;
  }
  return mem.landOrders.get(String(orderHash).toLowerCase()) || null;
}

/** One seller's orders, open first. Powers "your listings" and the per-seller guards. */
async function getLandOrdersByOfferer(offerer, { openOnly = true } = {}) {
  const addr = String(offerer).toLowerCase();
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT ${LAND_ORDER_COLS} FROM land_orders
       WHERE offerer = $1 ${openOnly ? `AND status = 'open'` : ''} ORDER BY created_at DESC`, [addr],
    );
    return rows;
  }
  return [...mem.landOrders.values()]
    .filter(r => r.offerer === addr && (!openOnly || r.status === 'open'))
    .sort((a, b) => b.created_at - a.created_at);
}

/**
 * Take an order out of the book: 'cancelled' (the seller withdrew it), 'filled' (it sold)
 * or 'invalid' (the chain says it can no longer settle — sold elsewhere, approval revoked,
 * counter bumped, expired). Rows are never deleted: a closed order is the record of what
 * was offered, and re-opening a hash we have already closed would undo a cancellation.
 */
async function closeLandOrder(orderHash, status, reason = null) {
  if (usePg) {
    await pool.query(
      `UPDATE land_orders SET status = $2, status_reason = $3, closed_at = now(), checked_at = now()
       WHERE order_hash = $1 AND status = 'open'`,
      [String(orderHash).toLowerCase(), status, reason],
    );
    return;
  }
  const row = mem.landOrders.get(String(orderHash).toLowerCase());
  if (row && row.status === 'open') Object.assign(row, { status, status_reason: reason, closed_at: new Date(), checked_at: new Date() });
}

/** Stamp the orders the sweep just looked at and found healthy. */
async function touchLandOrders(hashes) {
  const list = (hashes || []).map(h => String(h).toLowerCase());
  if (!list.length) return;
  if (usePg) {
    await pool.query(`UPDATE land_orders SET checked_at = now() WHERE order_hash = ANY($1::text[])`, [list]);
    return;
  }
  for (const h of list) { const r = mem.landOrders.get(h); if (r) r.checked_at = new Date(); }
}

// --- pre-migration Creature sales (the Immutable X years) ---

/**
 * Write pre-migration sales. A settled trade on a rollup that no longer exists cannot
 * change, so a row already here is left exactly as it is. Sent in chunks of 500 — there are
 * thirteen thousand of them and Postgres takes 65,535 parameters in one statement.
 */
async function insertCreatureSalesImx(rows) {
  const list = (rows || []).filter(r => r && r.txnId && r.tokenId && r.at && r.priceEth > 0);
  if (!list.length) return 0;
  if (!usePg) {
    for (const r of list) if (!mem.creatureSalesImx.has(r.txnId)) mem.creatureSalesImx.set(r.txnId, r);
    return list.length;
  }
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    const values = [];
    const params = [];
    for (const r of chunk) {
      const base = params.length;
      params.push(r.txnId, r.tokenId, r.at, r.priceEth, r.usdRate ?? null, r.buyer ?? null, r.seller ?? null);
      values.push(`($${base + 1}, $${base + 2}, $${base + 3}::timestamptz, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`);
    }
    await pool.query(
      `INSERT INTO creature_sales_imx (txn_id, token_id, sold_at, price_eth, usd_rate, buyer, seller)
       VALUES ${values.join(', ')}
       ON CONFLICT (txn_id) DO NOTHING`,
      params,
    );
  }
  return list.length;
}

/**
 * Every stored pre-migration sale, newest first, in the shape the sales feed speaks.
 *
 * `sold_at` is formatted rather than handed over as a Date so it comes back as the same
 * ISO string the archive gives — the feed sorts and filters on that text, and one era
 * printing its timestamps differently to the other is the sort of thing that shows up much
 * later as a mysteriously mis-sorted page.
 */
async function getCreatureSalesImx() {
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT txn_id, token_id, price_eth, usd_rate, buyer, seller,
              to_char(sold_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
       FROM creature_sales_imx ORDER BY sold_at DESC`,
    );
    return rows;
  }
  return [...mem.creatureSalesImx.values()]
    .map(r => ({
      txn_id: r.txnId, token_id: r.tokenId, price_eth: r.priceEth,
      usd_rate: r.usdRate, buyer: r.buyer, seller: r.seller, at: r.at,
    }))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** Day-by-day ETH/USD, as we stored it — our own copy of rates we may not be able to look
 *  up again. Map('YYYY-MM-DD' -> rate). Both collections carry the same rate for a day. */
async function getStoredEthUsd() {
  const out = new Map();
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT to_char(traded_on, 'YYYY-MM-DD') AS date, max(eth_usd) AS eth_usd
       FROM market_daily WHERE eth_usd IS NOT NULL GROUP BY 1`,
    );
    for (const r of rows) out.set(r.date, Number(r.eth_usd));
    return out;
  }
  for (const r of mem.marketDaily.values()) {
    if (r.eth_usd != null) out.set(r.date, Number(r.eth_usd));
  }
  return out;
}

// --- announcements (public Discord feed mirrored by the bot) ---

// Create or update one announcement, keyed on its Discord message id. Idempotent by
// design: a re-send or an edit UPDATEs the same row (so an edited message can never
// appear twice), preserving the original `posted_at`, the soft-delete flag, and the
// first-seen `ingested_at`. `editedAt` is set from the Discord edit timestamp when the
// content changed. Returns nothing — callers treat it as fire-and-forget ingest.
async function upsertAnnouncement(row) {
  const {
    messageId, channelId, authorId = null, authorName = null, authorDisplay = null,
    authorAvatar = null, content = '', attachments = [], embeds = [], mentions = {}, postedAt, editedAt = null,
  } = row;
  if (!messageId || !channelId || !postedAt) return;
  if (usePg) {
    await pool.query(
      `INSERT INTO announcements
         (message_id, channel_id, author_id, author_name, author_display, author_avatar,
          content, attachments, embeds, mentions, posted_at, edited_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
       ON CONFLICT (message_id) DO UPDATE SET
         author_name    = EXCLUDED.author_name,
         author_display = EXCLUDED.author_display,
         author_avatar  = EXCLUDED.author_avatar,
         content        = EXCLUDED.content,
         attachments    = EXCLUDED.attachments,
         embeds         = EXCLUDED.embeds,
         mentions       = EXCLUDED.mentions,
         edited_at      = EXCLUDED.edited_at,
         updated_at     = now()`,
      [String(messageId), String(channelId), authorId, authorName, authorDisplay, authorAvatar,
       content, JSON.stringify(attachments || []), JSON.stringify(embeds || []), JSON.stringify(mentions || {}),
       new Date(postedAt), editedAt ? new Date(editedAt) : null],
    );
    return;
  }
  const existing = mem.announcements.get(String(messageId));
  mem.announcements.set(String(messageId), {
    message_id: String(messageId),
    channel_id: String(channelId),
    author_id: authorId,
    author_name: authorName,
    author_display: authorDisplay,
    author_avatar: authorAvatar,
    content: content || '',
    attachments: attachments || [],
    embeds: embeds || [],
    mentions: mentions || {},
    posted_at: new Date(postedAt),
    edited_at: editedAt ? new Date(editedAt) : null,
    deleted_at: existing?.deleted_at ?? null, // an edit never resurrects a deleted post
    ingested_at: existing?.ingested_at ?? new Date(),
    updated_at: new Date(),
  });
}

// Soft-delete an announcement (mirrors a Discord delete): the row stays for the audit
// trail but the read path hides it. Idempotent — a second delete is a no-op.
async function deleteAnnouncement(messageId) {
  if (!messageId) return;
  if (usePg) {
    await pool.query(
      `UPDATE announcements SET deleted_at = now(), updated_at = now()
       WHERE message_id = $1 AND deleted_at IS NULL`,
      [String(messageId)]);
    return;
  }
  const row = mem.announcements.get(String(messageId));
  if (row && !row.deleted_at) { row.deleted_at = new Date(); row.updated_at = new Date(); }
}

// The public feed: live (non-deleted) announcements, newest first. `limit` is clamped.
// Deleted rows are never returned, so a removed Discord post drops off the site.
async function getAnnouncements({ limit = 50 } = {}) {
  const lim = Math.min(200, Math.max(1, limit | 0));
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT message_id, channel_id, author_id, author_name, author_display, author_avatar,
              content, attachments, embeds, mentions, posted_at, edited_at
       FROM announcements
       WHERE deleted_at IS NULL
       ORDER BY posted_at DESC
       LIMIT $1`, [lim]);
    return rows;
  }
  return [...mem.announcements.values()]
    .filter(a => !a.deleted_at)
    .sort((a, b) => new Date(b.posted_at) - new Date(a.posted_at))
    .slice(0, lim);
}

// One live announcement by its Discord message id, for the page a shared link opens and
// for the head that link unfurls with. Deleted rows stay invisible here too.
async function getAnnouncementById(messageId) {
  const id = String(messageId || '');
  if (!id) return null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT message_id, channel_id, author_id, author_name, author_display, author_avatar,
              content, attachments, embeds, mentions, posted_at, edited_at
       FROM announcements
       WHERE message_id = $1 AND deleted_at IS NULL`, [id]);
    return rows[0] || null;
  }
  const row = mem.announcements.get(id);
  return row && !row.deleted_at ? row : null;
}

// Store one translation of one announcement. A second save of the same post, language and
// source is a no-op: the first answer stands.
async function saveAnnouncementTranslation({ messageId, lang, sourceHash, content, model = null }) {
  if (!messageId || !lang || !sourceHash || typeof content !== 'string') return;
  if (usePg) {
    await pool.query(
      `INSERT INTO announcement_translations (message_id, lang, source_hash, content, model)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (message_id, lang, source_hash) DO NOTHING`,
      [String(messageId), String(lang), String(sourceHash), content, model]);
    return;
  }
  const key = `${messageId}:${lang}:${sourceHash}`;
  if (!mem.announcementTranslations.has(key)) {
    mem.announcementTranslations.set(key, {
      message_id: String(messageId), lang: String(lang), source_hash: String(sourceHash),
      content, model, created_at: new Date(),
    });
  }
}

// Every stored translation of these posts in one language: { message_id, source_hash,
// content }. The caller picks the row whose hash matches the post's current text.
async function getAnnouncementTranslations(messageIds, lang) {
  const ids = [...new Set((messageIds || []).map(String))];
  if (!ids.length || !lang) return [];
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT message_id, source_hash, content FROM announcement_translations
       WHERE lang = $1 AND message_id = ANY($2::text[])`, [String(lang), ids]);
    return rows;
  }
  const want = new Set(ids);
  return [...mem.announcementTranslations.values()]
    .filter(t => t.lang === lang && want.has(t.message_id))
    .map(({ message_id, source_hash, content }) => ({ message_id, source_hash, content }));
}

// Which translations exist for these posts, without their text: what the translator
// checks before deciding what is missing.
async function getAnnouncementTranslationKeys(messageIds) {
  const ids = [...new Set((messageIds || []).map(String))];
  if (!ids.length) return [];
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT message_id, lang, source_hash FROM announcement_translations
       WHERE message_id = ANY($1::text[])`, [ids]);
    return rows;
  }
  const want = new Set(ids);
  return [...mem.announcementTranslations.values()]
    .filter(t => want.has(t.message_id))
    .map(({ message_id, lang, source_hash }) => ({ message_id, lang, source_hash }));
}

// Is this attachment's image already mirrored? Cheap existence check used at ingest to
// skip re-downloading bytes we already hold when a message is re-sent or edited.
async function announcementMediaExists(id) {
  if (!id) return false;
  if (usePg) {
    const { rowCount } = await pool.query(`SELECT 1 FROM announcement_media WHERE id = $1`, [String(id)]);
    return rowCount > 0;
  }
  return mem.announcementMedia.has(String(id));
}

// Store mirrored image bytes for one attachment. Idempotent — a given attachment id's
// bytes never change, so a repeat insert is a no-op (DO NOTHING).
async function saveAnnouncementMedia({ id, messageId, contentType, etag, bytes, size }) {
  if (!id || !bytes) return;
  if (usePg) {
    await pool.query(
      `INSERT INTO announcement_media (id, message_id, content_type, etag, bytes, size)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO NOTHING`,
      [String(id), String(messageId || ''), String(contentType), String(etag), bytes, Number(size) || bytes.length]);
    return;
  }
  if (!mem.announcementMedia.has(String(id))) {
    mem.announcementMedia.set(String(id), {
      content_type: String(contentType), etag: String(etag), bytes, size: Number(size) || bytes.length,
    });
  }
}

// Read mirrored image bytes for the serve route. Returns { content_type, etag, bytes, size }
// or null when we hold no copy (the route then 404s).
async function getAnnouncementMedia(id) {
  if (!id) return null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT content_type, etag, bytes, size FROM announcement_media WHERE id = $1`, [String(id)]);
    return rows[0] || null;
  }
  return mem.announcementMedia.get(String(id)) || null;
}

// Store a mirrored video as fixed-size chunks plus one metadata row. The metadata row goes
// in last, inside the same transaction, so "the row exists" always means "every chunk is
// there": a half-written video can never be served. Idempotent like the image path.
const MEDIA_CHUNK_BYTES = 1024 * 1024;
async function saveAnnouncementVideo({ id, messageId, contentType, etag, bytes, size }) {
  if (!id || !bytes || !bytes.length) return;
  const total = Number(size) || bytes.length;
  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let seq = 0, off = 0; off < bytes.length; seq++, off += MEDIA_CHUNK_BYTES) {
        await client.query(
          `INSERT INTO announcement_media_chunks (id, seq, bytes) VALUES ($1,$2,$3)
           ON CONFLICT (id, seq) DO NOTHING`,
          [String(id), seq, bytes.subarray(off, off + MEDIA_CHUNK_BYTES)]);
      }
      await client.query(
        `INSERT INTO announcement_media (id, message_id, content_type, etag, bytes, size, chunk_size)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [String(id), String(messageId || ''), String(contentType), String(etag), Buffer.alloc(0), total, MEDIA_CHUNK_BYTES]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return;
  }
  if (!mem.announcementMedia.has(String(id))) {
    const chunks = [];
    for (let off = 0; off < bytes.length; off += MEDIA_CHUNK_BYTES) chunks.push(bytes.subarray(off, off + MEDIA_CHUNK_BYTES));
    mem.announcementMedia.set(String(id), {
      content_type: String(contentType), etag: String(etag), bytes: Buffer.alloc(0), size: total,
      chunk_size: MEDIA_CHUNK_BYTES, chunks,
    });
  }
}

// Everything about a stored file except its bytes, so the serve route can decide between a
// whole image and a ranged video without pulling 60 MB out of Postgres to find out.
async function getAnnouncementMediaMeta(id) {
  if (!id) return null;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT content_type, etag, size, chunk_size FROM announcement_media WHERE id = $1`, [String(id)]);
    return rows[0] || null;
  }
  const m = mem.announcementMedia.get(String(id));
  return m ? { content_type: m.content_type, etag: m.etag, size: m.size, chunk_size: m.chunk_size || null } : null;
}

// Bytes [start, end] (inclusive) of a chunked video, reading only the chunks that cover them.
async function readAnnouncementMediaRange(id, start, end, chunkSize) {
  const first = Math.floor(start / chunkSize);
  const last = Math.floor(end / chunkSize);
  let parts;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT seq, bytes FROM announcement_media_chunks
        WHERE id = $1 AND seq BETWEEN $2 AND $3 ORDER BY seq`, [String(id), first, last]);
    if (rows.length !== last - first + 1) throw new Error(`missing chunks for ${id}`);
    parts = rows.map(r => r.bytes);
  } else {
    const m = mem.announcementMedia.get(String(id));
    parts = (m?.chunks || []).slice(first, last + 1);
    if (parts.length !== last - first + 1) throw new Error(`missing chunks for ${id}`);
  }
  const joined = Buffer.concat(parts);
  const offset = start - first * chunkSize;
  return joined.subarray(offset, offset + (end - start + 1));
}

// Pictures already read, so a browser opening a busy release doesn't send us back to
// Postgres for every tile. Safe to hold forever because the id is a content hash: the
// bytes behind a key can never change. Capped well above the whole table (~28 MB) but
// bounded anyway, and oldest-first eviction is just Map insertion order.
const ART_CACHE_MAX = 48 * 1024 * 1024;
const artCache = new Map();
let artCacheBytes = 0;

function cacheArt(key, row) {
  if (!row || artCache.has(key)) return;
  artCache.set(key, row);
  artCacheBytes += row.size;
  while (artCacheBytes > ART_CACHE_MAX && artCache.size > 1) {
    const oldest = artCache.keys().next().value;
    artCacheBytes -= artCache.get(oldest).size;
    artCache.delete(oldest);
  }
}

// Read one Collections picture for the serve route. Returns { content_type, etag, bytes,
// size } or null when we hold no copy, which the route turns into a 404. The build fills
// the table, so without Postgres there is nothing to serve and the tab shows placeholders.
async function getCollectionArt(artId, variant) {
  if (!artId || !variant) return null;
  const key = `${artId}:${variant}`;
  const hit = artCache.get(key);
  if (hit) return hit;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT content_type, etag, bytes, size FROM collection_art
        WHERE art_id = $1 AND variant = $2`, [String(artId), String(variant)]);
    if (rows[0]) cacheArt(key, rows[0]);
    return rows[0] || null;
  }
  return mem.collectionArt.get(key) || null;
}

// Every trait tile's handle, as slug -> art_id. Small (a few hundred rows, ~20 bytes each)
// and only read when the trait endpoint builds its payload, so the caller memoizes it rather
// than this doing so — that way a rebuilt table is picked up on the next server start without
// a stale map surviving in here.
async function listTraitArt() {
  if (usePg) {
    const { rows } = await pool.query(`SELECT slug, art_id FROM trait_art`);
    return rows;
  }
  return [...mem.traitArt.entries()].map(([slug, r]) => ({ slug, art_id: r.art_id }));
}

// One trait tile for the serve route, by art_id. Shares the Collections art cache — same
// bytes-are-immutable deal, same memory budget — with a prefixed key so the two can't collide.
async function getTraitArt(artId) {
  if (!artId) return null;
  const key = `trait:${artId}`;
  const hit = artCache.get(key);
  if (hit) return hit;
  if (usePg) {
    const { rows } = await pool.query(
      `SELECT content_type, etag, bytes, size FROM trait_art WHERE art_id = $1 LIMIT 1`,
      [String(artId)]);
    if (rows[0]) cacheArt(key, rows[0]);
    return rows[0] || null;
  }
  for (const r of mem.traitArt.values()) if (r.art_id === artId) return r;
  return null;
}

// --- audit log (append-only event trail for traceability) ---

// Record one event. Best-effort and NEVER throws: an audit-logging failure must not
// break the request it's recording. `detail` is any JSON-serialisable context object.
// --- gas grants (lib/gas-faucet.js) ---

// Reserve a grant, or explain why not. Returns { id } on success, else { reason }:
//   daily_cap     — the site-wide safety cap for today is used up
//   account_used  — this Discord account already claimed (once per lifetime)
//   highrise_used — the Highrise account behind it already claimed
//   wallet_used   — this wallet was already paid
//   assets_used   — every Creature this wallet holds is currently tainted by a recent claim
//
// The three identity checks are for LIFE; the Creature taint expires after `taintMs`.
// All of it happens inside ONE transaction under advisory locks on the account, the
// Highrise id and the wallet, so two clicks (or two tabs) can't both pass the gate.
// The caller MUST follow up with settleGasGrant or releaseGasGrant.
async function reserveGasGrant({ discordId, highriseId = null, wallet, tokenIds = [], taintMs, dailyCap }) {
  const w = String(wallet || '').trim().toLowerCase();
  const hr = highriseId ? String(highriseId) : null;
  const ids = [...new Set((tokenIds || []).map(String))];
  const taintUntil = new Date(Date.now() + taintMs);

  if (usePg) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Always in this order, so two concurrent claims can't deadlock against each other.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`gas|acct|${discordId}`]);
      if (hr) await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`gas|hr|${hr}`]);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`gas|wallet|${w}`]);

      const { rows: [{ n: today }] } = await client.query(
        `SELECT COUNT(*)::int AS n FROM gas_grants
         WHERE status <> 'failed' AND reserved_at > now() - interval '24 hours'`);
      if (today >= dailyCap) { await client.query('ROLLBACK'); return { reason: 'daily_cap' }; }

      // Has any of the three identities ever been paid? No time window: once is once.
      const { rows: prior } = await client.query(
        `SELECT discord_id, highrise_id, wallet FROM gas_grants
         WHERE status <> 'failed'
           AND (discord_id = $1 OR wallet = $2 OR ($3::text IS NOT NULL AND highrise_id = $3))
         LIMIT 1`,
        [discordId, w, hr]);
      if (prior.length) {
        const p = prior[0];
        const reason = p.discord_id === discordId ? 'account_used'
          : (hr && p.highrise_id === hr) ? 'highrise_used'
          : 'wallet_used';
        await client.query('ROLLBACK');
        return { reason };
      }

      // At least one held Creature must not be tainted right now.
      if (ids.length) {
        const { rows: [{ n: locked }] } = await client.query(
          `SELECT COUNT(*)::int AS n FROM gas_asset_locks
           WHERE token_id = ANY($1::text[]) AND tainted_until > now()`, [ids]);
        if (locked >= ids.length) { await client.query('ROLLBACK'); return { reason: 'assets_used' }; }
      }

      const { rows: [grant] } = await client.query(
        `INSERT INTO gas_grants (discord_id, highrise_id, wallet) VALUES ($1, $2, $3) RETURNING id`,
        [discordId, hr, w]);
      if (ids.length) {
        // The WHERE on the upsert is load-bearing: a LIVE taint belongs to the grant that
        // set it, and re-pointing it at a newer grant would let releaseGasGrant delete a
        // taint an earlier real payout still relies on. An EXPIRED row is free to reuse.
        await client.query(
          `INSERT INTO gas_asset_locks (token_id, grant_id, wallet, tainted_until)
           SELECT t, $2, $3, $4 FROM unnest($1::text[]) AS t
           ON CONFLICT (token_id) DO UPDATE
             SET grant_id = EXCLUDED.grant_id, wallet = EXCLUDED.wallet, tainted_until = EXCLUDED.tainted_until
             WHERE gas_asset_locks.tainted_until <= now()`,
          [ids, grant.id, w, taintUntil]);
      }
      await client.query('COMMIT');
      return { id: String(grant.id) };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const now = Date.now();
  const live = mem.gasGrants.filter(g => g.status !== 'failed');
  if (live.filter(g => now - g.reserved_at < 24 * 3600 * 1000).length >= dailyCap) return { reason: 'daily_cap' };
  const prior = live.find(g => g.discord_id === discordId || g.wallet === w || (hr && g.highrise_id === hr));
  if (prior) {
    return {
      reason: prior.discord_id === discordId ? 'account_used'
        : (hr && prior.highrise_id === hr) ? 'highrise_used'
        : 'wallet_used',
    };
  }
  const tainted = t => { const c = mem.gasLocks.get(t); return !!c && c.tainted_until > now; };
  if (ids.length && ids.every(tainted)) return { reason: 'assets_used' };

  const id = String(++memGrantId);
  mem.gasGrants.push({ id, discord_id: discordId, highrise_id: hr, wallet: w, amount_wei: '0', tx_hash: null, status: 'pending', reserved_at: now });
  for (const t of ids) if (!tainted(t)) mem.gasLocks.set(t, { grant_id: id, wallet: w, tainted_until: taintUntil.getTime() });
  return { id };
}

// The send landed — record what was paid and to which transaction.
async function settleGasGrant(id, { txHash, amountWei }) {
  if (usePg) {
    await pool.query(
      `UPDATE gas_grants SET status = 'sent', tx_hash = $2, amount_wei = $3, settled_at = now() WHERE id = $1`,
      [id, txHash, String(amountWei)]);
    return;
  }
  const g = mem.gasGrants.find(x => x.id === String(id));
  if (g) Object.assign(g, { status: 'sent', tx_hash: txHash, amount_wei: String(amountWei) });
}

// The send failed. Drop the reservation and the locks it set, so an RPC blip doesn't burn
// someone's one and only claim. Keeps nothing: a grant that never paid isn't a payout.
// Only locks belonging to THIS grant go, which is why reserveGasGrant never re-points an
// existing lock at a newer grant.
async function releaseGasGrant(id) {
  if (usePg) {
    await pool.query(`DELETE FROM gas_asset_locks WHERE grant_id = $1`, [id]);
    await pool.query(`DELETE FROM gas_grants WHERE id = $1 AND status = 'pending'`, [id]);
    return;
  }
  for (const [t, c] of mem.gasLocks) if (c.grant_id === String(id)) mem.gasLocks.delete(t);
  const i = mem.gasGrants.findIndex(x => x.id === String(id) && x.status === 'pending');
  if (i !== -1) mem.gasGrants.splice(i, 1);
}

// Read-only view for the UI gate: has any of these three identities already claimed, are
// this wallet's Creatures already spent, and how much of today's cap is left. No
// reservation, no locks — safe to call on every render.
async function gasGrantStatus({ discordId, highriseId = null, wallet, tokenIds = [] }) {
  const w = String(wallet || '').trim().toLowerCase();
  const hr = highriseId ? String(highriseId) : null;
  const ids = [...new Set((tokenIds || []).map(String))];

  if (usePg) {
    const [{ rows: prior }, { rows: [{ n: today }] }, { rows: [{ n: locked }] }] = await Promise.all([
      pool.query(
        `SELECT discord_id, highrise_id, wallet FROM gas_grants
         WHERE status <> 'failed'
           AND (discord_id = $1 OR wallet = $2 OR ($3::text IS NOT NULL AND highrise_id = $3))
         LIMIT 1`, [discordId, w, hr]),
      pool.query(
        `SELECT COUNT(*)::int AS n FROM gas_grants
         WHERE status <> 'failed' AND reserved_at > now() - interval '24 hours'`),
      ids.length
        ? pool.query(`SELECT COUNT(*)::int AS n FROM gas_asset_locks
                      WHERE token_id = ANY($1::text[]) AND tainted_until > now()`, [ids])
        : Promise.resolve({ rows: [{ n: 0 }] }),
    ]);
    const p = prior[0] || null;
    return {
      used: p ? (p.discord_id === discordId ? 'account_used' : (hr && p.highrise_id === hr) ? 'highrise_used' : 'wallet_used') : null,
      assetsUsed: ids.length > 0 && locked >= ids.length,
      grantsToday: today,
    };
  }

  const now = Date.now();
  const live = mem.gasGrants.filter(g => g.status !== 'failed');
  const p = live.find(g => g.discord_id === discordId || g.wallet === w || (hr && g.highrise_id === hr)) || null;
  return {
    used: p ? (p.discord_id === discordId ? 'account_used' : (hr && p.highrise_id === hr) ? 'highrise_used' : 'wallet_used') : null,
    assetsUsed: ids.length > 0 && ids.every(id => { const c = mem.gasLocks.get(id); return !!c && c.tainted_until > now; }),
    grantsToday: live.filter(g => now - g.reserved_at < 24 * 3600 * 1000).length,
  };
}

// --- the OFAC list (lib/sanctions.js owns the rules; this is just the shelf) ---

/** The saved list as { addresses, published, checkedAt } (checkedAt in ms), or null. */
async function getSanctionsList() {
  if (usePg) {
    const { rows } = await pool.query(`SELECT addresses, published, checked_at FROM sanctions_list WHERE id = 1`);
    const r = rows[0];
    return r ? { addresses: r.addresses, published: r.published, checkedAt: r.checked_at.getTime() } : null;
  }
  const s = mem.sanctionsList;
  return s ? { addresses: [...s.addresses], published: s.published, checkedAt: s.checkedAt } : null;
}

async function saveSanctionsList({ addresses, published = null, checkedAt }) {
  if (usePg) {
    await pool.query(
      `INSERT INTO sanctions_list (id, addresses, published, checked_at) VALUES (1, $1::text[], $2, $3)
       ON CONFLICT (id) DO UPDATE SET
         addresses = EXCLUDED.addresses, published = EXCLUDED.published, checked_at = EXCLUDED.checked_at`,
      [addresses, published, new Date(checkedAt)],
    );
  } else {
    mem.sanctionsList = { addresses: [...addresses], published, checkedAt };
  }
}

async function recordEvent({ event, discordId = null, ok = true, detail = {} } = {}) {
  if (!event) return;
  try {
    if (usePg) {
      await pool.query(
        `INSERT INTO audit_log (event, discord_id, ok, detail) VALUES ($1, $2, $3, $4)`,
        [event, discordId, ok, JSON.stringify(detail ?? {})],
      );
    } else {
      mem.auditLog.push({ id: mem.auditLog.length + 1, at: Date.now(), event, discord_id: discordId, ok, detail: detail ?? {} });
      if (mem.auditLog.length > 5000) mem.auditLog.shift(); // bound dev memory
    }
  } catch (err) {
    console.error(`[audit] failed to record "${event}":`, err.message);
  }
}

// Read recent events (newest first) for ops/traceback. Not exposed over HTTP — query
// from a trusted context (psql / a future authenticated admin view) only.
//
// `prefix` pulls a whole family in one go: the marketplace writes `market.list`,
// `market.cancel`, `market.buy_prepare` and so on, and reconstructing one member's trading
// day means all of them, in order, not one exact name at a time.
async function getEvents({ limit = 200, event = null, prefix = null, discordId = null } = {}) {
  const lim = Math.min(1000, Math.max(1, limit | 0));
  if (usePg) {
    const where = [], params = [];
    if (event)     { params.push(event);     where.push(`event = $${params.length}`); }
    if (prefix)    { params.push(prefix);    where.push(`event LIKE $${params.length} || '%'`); }
    if (discordId) { params.push(discordId); where.push(`discord_id = $${params.length}`); }
    params.push(lim);
    const { rows } = await pool.query(
      `SELECT id, at, event, discord_id, ok, detail FROM audit_log
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY at DESC, id DESC LIMIT $${params.length}`,
      params,
    );
    return rows;
  }
  let rows = [...mem.auditLog].reverse();
  if (event)     rows = rows.filter(r => r.event === event);
  if (prefix)    rows = rows.filter(r => String(r.event).startsWith(prefix));
  if (discordId) rows = rows.filter(r => r.discord_id === discordId);
  return rows.slice(0, lim);
}

module.exports = {
  get usingPostgres() { return usePg; },
  // The live pool, or null in memory. For lib/events-store.js, which keeps its own tables.
  pgPool: () => pool,
  init,
  createSession,
  getSession,
  deleteSession,
  updateSessionEligibility,
  upsertApplicant,
  getApplicantWallets,
  getApplication,
  getEarlierApplications,
  getCandidateCounts,
  getCandidates,
  saveApplication,
  updateApplicationAvatar,
  upsertHolderProfile,
  deleteHolderProfile,
  getHolderProfileByDiscord,
  getHolderProfileBySlug,
  getHolderProfiles,
  updateHolderProfileAvatar,
  getLinkedWallets,
  setHighriseAnchor,
  verifyWallet,
  unlinkWallet,
  getVerifiedOwnerProfile,
  getProfilesForWallet,
  getProfilesForWallets,
  getProfileWalletsBySlug,
  findEnabledProfileByQuery,
  castBallot,
  castBallots,
  setBallots,
  getBallotsFor,
  getBallotTallies,
  getBallotReceipts,
  castPollVote,
  addFeedbackGuests,
  isFeedbackGuest,
  getFeedback,
  saveFeedback,
  getPollVotesFor,
  getPollTallies,
  getPollReceipts,
  saveVoterSnapshot,
  getVoterSnapshotInfo,
  isInVoterSnapshot,
  loadChainIndex,
  saveChainIndex,
  recordFloorSnapshot,
  getFloorHistory,
  upsertMarketDaily,
  getMarketDaily,
  getStoredEthUsd,
  insertCreatureSalesImx,
  getCreatureSalesImx,
  getMarketSync,
  setMarketSync,
  saveLandOrder,
  getOpenLandOrders,
  getLandOrder,
  getLandOrdersByOfferer,
  closeLandOrder,
  touchLandOrders,
  upsertAnnouncement,
  deleteAnnouncement,
  getAnnouncements,
  getAnnouncementById,
  saveAnnouncementTranslation,
  getAnnouncementTranslations,
  getAnnouncementTranslationKeys,
  announcementMediaExists,
  saveAnnouncementMedia,
  getAnnouncementMedia,
  saveAnnouncementVideo,
  getAnnouncementMediaMeta,
  readAnnouncementMediaRange,
  getCollectionArt,
  listTraitArt,
  getTraitArt,
  reserveGasGrant,
  settleGasGrant,
  releaseGasGrant,
  gasGrantStatus,
  getSanctionsList,
  saveSanctionsList,
  recordEvent,
  getEvents,
};
