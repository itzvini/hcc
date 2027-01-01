'use strict';

// Discord OAuth2 (Authorization Code grant) + Highrise wallet lookup.
//
// Flow:
//   1. /api/auth/discord/login  → redirect to Discord with a CSRF `state` cookie.
//   2. Discord → /api/auth/discord/callback?code&state → verify state,
//      exchange the code for a token, fetch the Discord user (scope: identify).
//   3. Look up that Discord id's linked ETH wallet via the Highrise web API.
// Eligibility + session creation happen in server.js, which owns the holder cache.

const crypto = require('node:crypto');

const DISCORD_API   = 'https://discord.com/api';
const HIGHRISE_API  = 'https://webapi.highrise.game';
// `guilds.members.read` lets us read the user's OWN member profile in a specific
// guild (their server nickname/display name) using their access token — no bot needed.
const OAUTH_SCOPE   = 'identify guilds.members.read';
const STATE_COOKIE  = 'hcc_oauth_state';
const SESSION_COOKIE = 'hcc_sid';

const CLIENT_ID     = process.env.DISCORD_CLIENT_ID || '';
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const HIGHRISE_KEY  = process.env.HIGHRISE_API_KEY || '';
// The Highrise Discord server — the candidate's display name there becomes their ballot name.
const HIGHRISE_GUILD_ID = process.env.HIGHRISE_GUILD_ID || '489227592507850772';

function isConfigured() {
  return !!(CLIENT_ID && CLIENT_SECRET && HIGHRISE_KEY);
}

// --- cookie helpers ---

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function serializeCookie(name, value, { maxAge, secure, httpOnly = true, path = '/', sameSite = 'Lax' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=${sameSite}`;
  if (httpOnly) c += '; HttpOnly';
  if (secure) c += '; Secure';
  if (maxAge != null) c += `; Max-Age=${maxAge}`;
  return c;
}

// Hosts we'll honour when deriving the OAuth origin from request headers. The
// Host / X-Forwarded-Host headers are attacker-controlled, so an unrecognised host
// must never end up in the redirect_uri (it could point the OAuth round-trip at an
// attacker domain). Anything not on this list falls back to the canonical origin.
const ALLOWED_HOSTS = new Set(
  (process.env.ALLOWED_REDIRECT_HOSTS || 'hcc.highrise.game,localhost,127.0.0.1')
    .split(',').map(h => h.trim().toLowerCase()).filter(Boolean),
);
const FALLBACK_ORIGIN = process.env.PUBLIC_ORIGIN || 'https://hcc.highrise.game';

// Behind Railway's proxy the real scheme is in x-forwarded-proto.
function requestOrigin(req) {
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    || (req.socket.encrypted ? 'https' : 'http');
  const rawHost = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const hostname = rawHost.split(':')[0].toLowerCase();
  if (rawHost && ALLOWED_HOSTS.has(hostname)) return `${proto}://${rawHost}`;
  return FALLBACK_ORIGIN; // spoofed/unknown host — never trust it
}

function isSecure(req) {
  return requestOrigin(req).startsWith('https');
}

function redirectUri(req) {
  return process.env.DISCORD_REDIRECT_URI || `${requestOrigin(req)}/api/auth/discord/callback`;
}

// --- step 1: login redirect ---

function buildLoginRedirect(req) {
  const state = crypto.randomBytes(16).toString('hex');
  const url = new URL(`${DISCORD_API}/oauth2/authorize`);
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('redirect_uri', redirectUri(req));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', OAUTH_SCOPE);
  url.searchParams.set('state', state);
  const stateCookie = serializeCookie(STATE_COOKIE, state, {
    maxAge: 600, secure: isSecure(req), sameSite: 'Lax',
  });
  return { location: url.toString(), stateCookie };
}

// --- step 2: token exchange + user fetch ---

// Builds the error for a failed Discord call, keeping what a 429 says about itself.
// Discord's own rate limit answers in JSON with a short retry_after. Anything else
// (Cloudflare's "error code: 1015" page) means Discord has blocked this server's
// outbound IP. Railway shares those IPs between customers, so another tenant can get
// us blocked for hours: every sign-in failed that way from 2026-12-16 20:08 UTC.
async function discordError(res, what) {
  const err = new Error(`Discord ${what} failed (${res.status})`);
  err.status = res.status;
  if (res.status === 429) {
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch {}
    err.ipBlocked = !json;
    // The header is always in seconds; the body's retry_after was milliseconds on older
    // API versions, and this module calls the unversioned /api.
    err.retryAfter = Number(res.headers.get('retry-after') ?? json?.retry_after) || null;
    err.scope = res.headers.get('x-ratelimit-scope') || null;
    err.body = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  }
  return err;
}

// A short limit from Discord itself is worth one wait and retry: a refused request
// doesn't use up the code. An IP block is never retried. Retrying makes it last longer.
const DISCORD_RETRY_MAX_S = 5;

async function exchangeCode(code, req, { retried = false } = {}) {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(req),
  });
  const res = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const err = await discordError(res, 'token exchange');
    if (err.status === 429 && !err.ipBlocked && !retried
        && err.retryAfter && err.retryAfter <= DISCORD_RETRY_MAX_S) {
      await new Promise(r => setTimeout(r, err.retryAfter * 1000 + 100));
      return exchangeCode(code, req, { retried: true });
    }
    throw err;
  }
  return res.json();
}

async function fetchDiscordUser(accessToken) {
  const res = await fetch(`${DISCORD_API}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw await discordError(res, 'user fetch');
  const u = await res.json();
  return {
    id: u.id,
    username: u.global_name || u.username || u.id,
    avatar: u.avatar
      ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png`
      : null,
  };
}

// The user's display name inside the Highrise Discord server (their ballot name).
// Precedence: per-server nickname → global display name → username. Never throws —
// returns { inGuild:false, serverName:null } if they're not in the server or the
// scope/call fails, so login still succeeds.
async function fetchGuildDisplayName(accessToken) {
  try {
    const res = await fetch(`${DISCORD_API}/users/@me/guilds/${HIGHRISE_GUILD_ID}/member`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { inGuild: false, serverName: null }; // 404 = not a member; others = degrade gracefully
    const m = await res.json();
    const serverName = m.nick || m.user?.global_name || m.user?.username || null;
    return { inGuild: true, serverName };
  } catch {
    return { inGuild: false, serverName: null };
  }
}

// --- step 3: Highrise wallet lookup ---
// Returns { ethWallet, linked } or throws on a real error. A 404 means the Discord
// account has no linked wallet (linked: false), which is a normal outcome, not an error.
// This lookup sits on the sign-in critical path, so transient upstream failures are
// retried rather than failing the whole login: a rate limit (429), a server error (5xx,
// like the 503 that failed a sign-in on 2026-09-27), and a transport failure (a timeout
// or a dropped connection to webapi.highrise.game, which throws from fetch() rather
// than returning a status). At most three attempts, and none starts once 20s have
// passed, so a hung upstream can't hold the sign-in redirect much past half a minute.
const WALLET_MAX_ATTEMPTS = 3;
const WALLET_RETRY_BUDGET_MS = 20000;

async function fetchHighriseWallet(discordId, { attempt = 1, startedAt = Date.now() } = {}) {
  // Waits, then tries again; resolves null when the attempt or time budget is spent.
  const retry = async (waitMs) => {
    if (attempt >= WALLET_MAX_ATTEMPTS || Date.now() - startedAt + waitMs > WALLET_RETRY_BUDGET_MS) return null;
    await new Promise(r => setTimeout(r, waitMs));
    return fetchHighriseWallet(discordId, { attempt: attempt + 1, startedAt });
  };

  let res;
  try {
    res = await fetch(`${HIGHRISE_API}/discord/users/${encodeURIComponent(discordId)}/wallet`, {
      headers: { 'X-Api-Key': HIGHRISE_KEY },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    const again = await retry(500 * attempt); // timeout or network blip: brief pause, then retry
    if (again) return again;
    throw err; // out of attempts: let the caller surface it
  }

  if (res.status === 404) return { ethWallet: null, linked: false };

  if (res.status === 429 || res.status >= 500) {
    const again = await retry(res.status === 429 ? 1100 : 700 * attempt);
    if (again) return again;
  }

  if (!res.ok) throw new Error(`Highrise wallet lookup failed (${res.status})`);

  const body = await res.json();
  return { ethWallet: body.eth_wallet || null, linked: !!body.eth_wallet, userId: body.user_id || null };
}

// Public Highrise profile by user_id (from the wallet lookup). Returns the ready-made
// CDN icon/avatar URLs + username. Never throws — returns null on any failure so login
// still succeeds without the Highrise avatar.
async function fetchHighriseProfile(userId, { retried = false } = {}) {
  if (!userId) return null;
  try {
    const res = await fetch(`${HIGHRISE_API}/users/${encodeURIComponent(userId)}`, {
      headers: { 'X-Api-Key': HIGHRISE_KEY },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429 && !retried) {
      await new Promise(r => setTimeout(r, 1100));
      return fetchHighriseProfile(userId, { retried: true });
    }
    if (!res.ok) return null;
    const u = (await res.json()).user || {};
    return { userId, name: u.username || null, iconUrl: u.icon_url || null, avatarUrl: u.avatar_url || null };
  } catch {
    return null;
  }
}

// A Highrise account by its name, for naming a co-host: { hr, name, discord } or null when
// there's nobody by that name. Throws when Highrise can't say, so "nobody" is never a guess.
async function findHighriseUser(name) {
  const res = await fetch(`${HIGHRISE_API}/users/${encodeURIComponent(name)}`, {
    headers: HIGHRISE_KEY ? { 'X-Api-Key': HIGHRISE_KEY } : {},
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`Highrise name lookup failed (${res.status})`);
  const u = (await res.json()).user;
  if (!u?.user_id || String(u.username).toLowerCase() !== name.toLowerCase()) return null;
  return { hr: u.user_id, name: u.username, discord: /^\d{15,22}$/.test(u.discord_id || '') ? u.discord_id : null };
}

module.exports = {
  STATE_COOKIE,
  SESSION_COOKIE,
  isConfigured,
  parseCookies,
  serializeCookie,
  isSecure,
  buildLoginRedirect,
  exchangeCode,
  fetchDiscordUser,
  fetchGuildDisplayName,
  fetchHighriseWallet,
  fetchHighriseProfile,
  findHighriseUser,
};
