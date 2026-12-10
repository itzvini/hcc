'use strict';

// Announcements arrive from Discord in English. Each post is translated once into the
// site's six other languages, stored, and served beside the original, so a reader in
// Brazil or Turkey reads the club's news in their own language and can still flip to
// the English it was written in.
//
// The model never sees a ping, an emoji, a link, a date or a piece of code. Those are
// swapped for numbered tokens (⟦0⟧, ⟦1⟧ …) before the text leaves, and swapped back
// after. Line structure is ours too: each line's heading, bullet or quote marker is taken
// off before sending and put back on the translated line, so the model only ever
// translates words and can't break the layout. A reply that drops or doubles a token,
// changes the line count or unbalances bold markers is thrown away and tried again; a
// post that still fails stays in English rather than showing half-broken markup.
//
// Every translation is stored under a hash of the English it came from. An edit in
// Discord changes the hash, so the old translation stops matching the instant the edit
// lands and the post shows in English until the new one is ready (seconds). Rows are
// only added, never rewritten, which is also why two servers on the same database (a
// local run against the live one, say) can never fight over a row.

const crypto = require('node:crypto');
const db = require('./db');

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const MODEL = process.env.ANNOUNCEMENTS_TRANSLATE_MODEL || process.env.OPENAI_MODEL || 'gpt-5.4-mini';
const IS_REASONING = /^(gpt-5|o\d)/.test(MODEL);

// The site's languages other than English, matching locales/*.json.
const LANGS = ['pt', 'es', 'fr', 'de', 'ru', 'tr'];

// Part of every hash. Bump it when the prompt or the masking changes: every stored
// translation then reads as stale, and the sweep redoes them all with the new rules.
const VERSION = 'v1';

// How many translations run at once, how often the sweep looks for gaps, and how many
// times one post is tried in one language before this process gives up on it.
const CONCURRENCY = 6;
const SWEEP_EVERY_MS = 30 * 60 * 1000;
const MAX_TRIES = 3;

// Set when OpenAI refuses the key itself (401/403). Every other post would fail the same
// way, so translation stops for this process instead of spending the queue on refusals.
let keyRejected = false;

function enabled() {
  return !keyRejected && !!process.env.OPENAI_API_KEY
    && !/^(0|off|false|no)$/i.test(String(process.env.ANNOUNCEMENTS_TRANSLATE || '').trim());
}

function sourceHash(content) {
  return crypto.createHash('sha256').update(`${VERSION}\n${String(content || '')}`).digest('hex');
}

// --- masking ---

const TOKEN_RE = /⟦(\d+)⟧/g;

// Everything that must come back byte for byte. Order matters: code first, so nothing
// inside it is touched; then link targets, so a [label](url) keeps its label translatable
// while its URL is held back; then bare URLs and Discord's own tokens.
const PROTECT = [
  /```[\s\S]*?```/g,                                   // fenced code (may span lines)
  /`[^`\n]+`/g,                                         // inline code
  /(?<=\]\()https?:\/\/[^\s)]+(?=\))/g,                // the URL of a [label](url)
  /<https?:\/\/[^\s>]+>/g,                              // <url>, Discord's no-preview link
  /https?:\/\/[^\s<>]*[^\s<>.,;:!?)'"\]]/g,            // bare URL
  /<(?:@[!&]?|#)\d{5,25}>/g,                            // role, user and channel pings
  /<a?:\w{2,32}:\d{5,25}>/g,                            // custom emoji
  /<t:-?\d{1,15}(?::[tTdDfFR])?>/g,                     // Discord timestamps
  /<\/[\w -]{1,64}:\d{5,25}>/g,                         // slash-command mentions
  /@(?:everyone|here)\b/g,
];

function mask(text) {
  const slots = [];
  let s = String(text || '');
  for (const re of PROTECT) {
    s = s.replace(re, m => { slots.push(m); return `⟦${slots.length - 1}⟧`; });
  }
  return { text: s, slots };
}

function unmask(text, slots) {
  return String(text).replace(TOKEN_RE, (m, i) => (slots[Number(i)] ?? m));
}

// A line's block marker: heading, subtext (-#), quote, bullet or numbered item, possibly
// stacked ("> - item"). Kept out of what the model sees and put back on its answer.
const PREFIX_RE = /^((?:[ \t]*(?:#{1,6}[ \t]+|-#[ \t]+|>[ \t]?|[-*][ \t]+|\d{1,3}\.[ \t]+))*)/;

function splitPrefix(line) {
  const prefix = PREFIX_RE.exec(line)[1];
  return { prefix, body: line.slice(prefix.length) };
}

// Worth sending: has at least one letter once the tokens are out. A line that is only
// pings, emoji or punctuation comes back exactly as it went in.
function translatable(body) {
  return /\p{L}/u.test(body.replace(TOKEN_RE, ''));
}

const tokensOf = s => (String(s).match(TOKEN_RE) || []).slice().sort().join(',');
const countOf = (s, mark) => String(s).split(mark).length - 1;
const PAIRED = ['**', '__', '~~', '||'];

// Does one translated line keep everything the reader relies on?
function lineOk(src, out) {
  if (typeof out !== 'string' || !out.trim()) return false;
  if (tokensOf(src) !== tokensOf(out)) return false;
  for (const mark of PAIRED) {
    if (countOf(src, mark) !== countOf(out, mark)) return false;
  }
  return true;
}

// --- the model ---

const LANG_NAMES = {
  pt: 'Brazilian Portuguese', es: 'Spanish', fr: 'French', de: 'German', ru: 'Russian', tr: 'Turkish',
};

// The same choices the site's own locale files made (see "Translation House Terms" in the
// project vault), so a post reads like the page around it.
const LANG_RULES = {
  pt: `- Address the reader as "você".
- "Creature" with a capital C is the Gen 1 NFT: keep the word "Creature", feminine ("uma Creature", "as Creatures"). Lowercase "creature(s)" (Gen 2) is "criatura(s)".
- Player Council = "Conselho de Jogadores"; the Council = "o Conselho". Holders = "holders". Wallet = "carteira". Cash out = "Sacar". A listing = "anúncio".
- Write dollar amounts as "US$ 100". Rarity tiers are translated (Lendário, Épico…).
- Pets = "pets".`,
  es: `- Address the reader as "tú".
- "Creature" with a capital C is the Gen 1 NFT: keep the word "Creature", feminine ("una Creature", "las Creatures"). Lowercase "creature(s)" (Gen 2) is "criatura(s)".
- Player Council = "Consejo de Jugadores"; the Council = "el Consejo". Holders = "holders". Wallet = "la wallet" (never "billetera"). Cash out = "Retirar". A listing = "anuncio".
- Rarity tiers are translated (Legendario, Épico…).
- Pets = "mascotas".`,
  fr: `- Address the reader as "vous", and use "nous" for the club (never "on").
- "Creature" with a capital C is the Gen 1 NFT: keep the word "Creature", feminine ("une Creature", "les Creatures"). Lowercase "creature(s)" (Gen 2) is "créature(s)".
- Player Council = "Conseil des Joueurs"; the Council = "le Conseil". Holders = "holders". Wallet = "le wallet" (never "portefeuille"). Cash out = "Encaisser". A listing = "annonce".
- French typography: a space before : ; ? ! and « » quotes. Rarity tiers are translated (Légendaire…).
- Pets = "pets".`,
  de: `- Address the reader as "du" (lowercase).
- "Creature" with a capital C is the Gen 1 NFT: keep the word "Creature", feminine ("die Creature", "die Creatures"). Lowercase "creature(s)" (Gen 2) is "Kreatur(en)".
- Player Council = "Spielerrat"; the Council = "der Rat". Holders = "Holder". Wallet = "Wallet". Cash out = "Auszahlen". A listing = "Listing".
- Rarity tiers are translated (Legendär…).
- Pets = "Pets".`,
  ru: `- Address the reader as "вы" (lowercase).
- Translate "Creature" (the Gen 1 NFT) as «существо»; keep Latin only inside the names Creature Coins, Creature Store and Highrise Creature Club. Gen 2 creatures are also «существа».
- Player Council = «Совет Игроков»; the Council = «Совет». Holders = «холдеры». Wallet = «кошелёк». Cash out = «Вывод денег». A listing = «лот».
- Use « » quotes. Rarity tiers are translated (Легендарный…).
- Pets = «питомцы».`,
  tr: `- Address the reader as "sen".
- "Creature" with a capital C is the Gen 1 NFT: keep the word "Creature" with apostrophe suffixes ("Creature'ın", "Creature'lar"). Lowercase "creature(s)" (Gen 2) is "creature'lar".
- Player Council = "Oyuncu Konseyi"; the Council = "Konsey". Holders = "holder'lar". Wallet = "cüzdan". Cash out = "Nakde çevir". A listing = "ilan". Item = "eşya".
- Rarity tiers are translated (Efsanevi…).
- Pets = "pet'ler".`,
};

function systemPrompt(lang) {
  return `You translate official announcements of the Highrise Creature Club (HCC), an NFT club inside the mobile game Highrise, from English into ${LANG_NAMES[lang]}. The readers are club members and Highrise players. The posts are written by the club's project manager in a friendly, direct, plain voice.

You get {"lines": [...]}: the lines of one post, in order. Return {"lines": [...]} with exactly one translated string for each input line, in the same order. Never merge or split lines.

Rules:
- Translate faithfully and completely. Never add, drop, summarize or explain anything. Keep the tone, the jokes and the warmth; sound like a native speaker posting on Discord, not like a document.
- Tokens like ⟦0⟧ stand for pings, emoji, links, dates and code. Copy every token exactly, once, into the same line, where it fits in the translated sentence. Never translate, change or drop a token.
- Keep Discord formatting markers around the words they wrap: **bold**, __underline__, *italic*, ~~strike~~, ||spoiler||. Keep the same number of each marker in the line.
- Keep emoji characters as they are.
- Keep in English: people's names and usernames; Highrise, HCC, Highrise Creature Club, Creature Club, LAND, Gen 1, Gen 2, Creature Coins, Creature Store; MetaMask, Token Trove, ETH, IMX, Immutable zkEVM, OpenSea, USDC, USDT, WETH, Discord; the council seat names Member, Patron and Icon; and the name of every set, item, trait, drop, store update and event.
- Translate dates, months and numbers written as words into natural ${LANG_NAMES[lang]}.
- Don't use em dashes or en dashes as connectors unless the English line has one in that spot.
${LANG_RULES[lang]}`;
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { lines: { type: 'array', items: { type: 'string' } } },
  required: ['lines'],
};

async function callModel(lang, lines) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt(lang) },
        { role: 'user', content: JSON.stringify({ lines }) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'translated_lines', strict: true, schema: OUTPUT_SCHEMA },
      },
      // Russian and Turkish run to two or three times the English token count, and a
      // reasoning model spends this budget on thinking too.
      max_completion_tokens: 16000,
      ...(IS_REASONING ? { reasoning_effort: 'low' } : {}),
    }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch { /* ignore */ }
    const err = new Error(`OpenAI API ${res.status}${detail ? `: ${detail}` : ''}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');
  return Array.isArray(parsed.lines) ? parsed.lines : [];
}

// Translate one post's text into one language. Returns the translated text, or throws.
async function translateText(content, lang) {
  if (!LANGS.includes(lang)) throw new Error(`Unsupported language: ${lang}`);
  const { text, slots } = mask(content);
  const lines = text.split('\n').map(splitPrefix);
  const send = [];
  lines.forEach((l, i) => { if (translatable(l.body)) send.push(i); });
  if (!send.length) return String(content || '');

  const src = send.map(i => lines[i].body.trim());
  let lastProblem = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const out = await callModel(lang, src);
    if (out.length !== src.length) { lastProblem = `line count ${out.length} != ${src.length}`; continue; }
    const cleaned = out.map(s => String(s ?? '').replace(/\s*\n\s*/g, ' ').trim());
    const bad = cleaned.findIndex((s, k) => !lineOk(src[k], s));
    if (bad >= 0) { lastProblem = `line ${send[bad] + 1} lost a token or a marker`; continue; }
    const result = lines.map(l => l.prefix + l.body);
    send.forEach((i, k) => {
      // Keep the line's own leading whitespace (an indented bullet stays indented).
      const lead = /^\s*/.exec(lines[i].body)[0];
      result[i] = lines[i].prefix + lead + cleaned[k];
    });
    return unmask(result.join('\n'), slots);
  }
  throw new Error(`translation rejected: ${lastProblem}`);
}

// --- the queue ---

const pending = [];          // jobs waiting: { id, lang, content, hash }
const queued = new Set();    // `${id}:${lang}:${hash}` waiting or running
const tries = new Map();     // same key -> attempts made by this process
let running = 0;

function pump() {
  if (keyRejected) { pending.length = 0; return; }
  while (running < CONCURRENCY && pending.length) {
    const job = pending.shift();
    running++;
    runJob(job).finally(() => {
      running--;
      queued.delete(`${job.id}:${job.lang}:${job.hash}`);
      pump();
    });
  }
}

async function runJob({ id, lang, content, hash }) {
  const key = `${id}:${lang}:${hash}`;
  tries.set(key, (tries.get(key) || 0) + 1);
  try {
    const translated = await translateText(content, lang);
    await db.saveAnnouncementTranslation({ messageId: id, lang, sourceHash: hash, content: translated, model: MODEL });
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      if (!keyRejected) console.error(`[announcements] OpenAI refused the key (${err.message}). Translation is off until the key is fixed and the server restarts.`);
      keyRejected = true;
      return;
    }
    console.error(`[announcements] ${lang} translation failed for ${id} (try ${tries.get(key)}/${MAX_TRIES}):`, err.message);
    // A rate limit is the API asking for a pause, not a verdict on the post.
    if (err.status === 429) await new Promise(r => setTimeout(r, 20000));
  }
}

// Queue every missing translation for these rows ({ message_id, content }). Rows already
// translated for their current text are skipped, so calling this twice costs nothing.
async function queueRows(rows) {
  if (!enabled()) return 0;
  const live = (rows || []).filter(r => r && r.message_id && String(r.content || '').trim());
  if (!live.length) return 0;
  const have = new Set((await db.getAnnouncementTranslationKeys(live.map(r => String(r.message_id))))
    .map(t => `${t.message_id}:${t.lang}:${t.source_hash}`));
  let added = 0;
  for (const r of live) {
    const id = String(r.message_id);
    const hash = sourceHash(r.content);
    for (const lang of LANGS) {
      const key = `${id}:${lang}:${hash}`;
      if (have.has(key) || queued.has(key) || (tries.get(key) || 0) >= MAX_TRIES) continue;
      queued.add(key);
      pending.push({ id, lang, content: String(r.content), hash });
      added++;
    }
  }
  pump();
  return added;
}

// Fill any gaps across the posts the site can show: once shortly after boot, then every
// half hour as a net for a translation that failed or an ingest that came in while the
// API was down. With nothing missing a sweep is two queries and no API call.
let sweeper = null;
async function sweep() {
  const rows = await db.getAnnouncements({ limit: 200 });
  return queueRows(rows);
}

function startSweeper(ready = Promise.resolve()) {
  if (!enabled() || sweeper) return;
  const run = () => sweep()
    .then(n => { if (n) console.log(`[announcements] translating ${n} missing post translation(s).`); })
    .catch(err => console.error('[announcements] translation sweep failed:', err.message));
  ready.then(() => setTimeout(run, 15000));
  sweeper = setInterval(run, SWEEP_EVERY_MS);
  sweeper.unref?.();
}

// Attach the reader's language to rows on their way out: `tr_content` is set when every
// line of the post has a translation for its current English, and `tr_lang` names it.
// A row with no text (an image on its own) counts as translated, with nothing in it.
async function attach(rows, lang) {
  if (!LANGS.includes(lang) || !rows?.length) return rows;
  const stored = await db.getAnnouncementTranslations(rows.map(r => String(r.message_id)), lang);
  const byKey = new Map(stored.map(t => [`${t.message_id}:${t.source_hash}`, t.content]));
  return rows.map(r => {
    const out = { ...r, tr_lang: lang };
    if (!String(r.content || '').trim()) out.tr_content = '';
    else {
      const hit = byKey.get(`${r.message_id}:${sourceHash(r.content)}`);
      if (typeof hit === 'string') out.tr_content = hit;
    }
    return out;
  });
}

module.exports = {
  LANGS, MODEL, enabled, sourceHash, mask, unmask, splitPrefix, translatable, lineOk,
  translateText, queueRows, sweep, startSweeper, attach,
};
