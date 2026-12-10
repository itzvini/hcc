import { t, getCurrentLang, appPath, langHref } from './i18n.js';
import { skFeed } from './skeletons.js';
import { DISCORD_SVG } from './apply.js';

// Announcements — a read-only mirror of the official Creature Club Discord announcements
// channel. The server (/api/announcements) hands us already-shaped, host-checked rows;
// the bot only ever pushes that one channel's top-level posts, so edits update in place
// (never a second card), deletes drop off, and thread replies never arrive here.
//
// Everything the server sends is treated as untrusted text: content is escaped first,
// then a small, safe subset of Discord markdown is layered back on. No raw string is
// ever inserted as HTML, and every generated URL (emoji, avatars, images) is built from
// digit-only ids or host-checked links, so the feed can't smuggle markup or off-site img.

const root = () => document.getElementById('announcements-app');

let data = null;      // /api/announcements payload | { error } | null while loading
let dataLang = null;  // the language `data` was fetched in
let loadSeq = 0;      // the newest load owns the screen, so a slow old one can't land on top
let revealed = false; // entrance animation plays once
let openId = null;    // the announcement a permalink asked for, or null for the feed
let single = null;    // one fetched by id, for a post that has scrolled off the feed
const showOriginal = new Set(); // posts the reader flipped back to the English

// Posts are written in English. In any other language the server sends a translation
// beside the original, made when the post arrived (lib/announcement-translate.js), and
// each card can flip between the two.
function withLang(path) {
  const lang = getCurrentLang();
  return lang && lang !== 'en' ? `${path}?lang=${encodeURIComponent(lang)}` : path;
}

// What a card shows: the translation in the reader's language unless they asked for the
// English. A translation fetched for another language (a switch still loading) doesn't count.
function shownText(a) {
  const tr = a.translation && a.translation.lang === getCurrentLang() ? a.translation : null;
  const useTr = !!tr && !showOriginal.has(String(a.id));
  return {
    tr, useTr,
    text: useTr ? tr.content : a.content,
    title: (useTr && tr.title) || a.title,
  };
}

// A translate glyph in the house icon style (js/market/core/icons.js): a character and an A.
const TRANSLATE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5h11"/><path d="M8 2.8V5"/><path d="M11 5c-.8 3.8-3.4 7-7 8.8"/><path d="M5.6 8.6c1.4 2.2 3.2 3.8 5.4 4.8"/><path d="m12.5 21.2 4.2-10 4.3 10"/><path d="M14.1 17.6h5.2"/></svg>';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- dates ---

function fmtFull(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString(getCurrentLang(), {
      dateStyle: 'long', timeStyle: 'short',
    });
  } catch { return new Date(iso).toLocaleString(); }
}

// "just now" / "3h ago" / "2 days ago", localized, falling back to a date for old posts.
function fmtRelative(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diff = Date.now() - then;
  const sec = Math.round(diff / 1000);
  try {
    const rtf = new Intl.RelativeTimeFormat(getCurrentLang(), { numeric: 'auto' });
    if (sec < 45) return t('ann.time.now');
    const min = Math.round(sec / 60);
    if (min < 60) return rtf.format(-min, 'minute');
    const hr = Math.round(min / 60);
    if (hr < 24) return rtf.format(-hr, 'hour');
    const day = Math.round(hr / 24);
    if (day < 7) return rtf.format(-day, 'day');
    // Older than a week — a plain date reads better than "3 weeks ago".
    return new Date(iso).toLocaleDateString(getCurrentLang(), { day: 'numeric', month: 'short', year: 'numeric' });
  } catch { return fmtFull(iso); }
}

// --- safe Discord-flavored markdown ---

// A NUL delimiter wraps extracted tokens (code, links) so later regex passes never
// touch them; they are swapped back for their built HTML at the very end. NUL never
// appears in Discord message text.
const MARK = String.fromCharCode(0); // token delimiter — never appears in Discord text

function fmtDiscordTs(unix, style) {
  const d = new Date(Number(unix) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const lang = getCurrentLang();
  try {
    switch (style) {
      case 't': return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
      case 'T': return d.toLocaleTimeString(lang);
      case 'd': return d.toLocaleDateString(lang, { day: '2-digit', month: '2-digit', year: 'numeric' });
      case 'D': return d.toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' });
      case 'R': return fmtRelative(d.toISOString());
      case 'F': return d.toLocaleString(lang, { dateStyle: 'full', timeStyle: 'short' });
      default:  return d.toLocaleString(lang, { dateStyle: 'long', timeStyle: 'short' });
    }
  } catch { return d.toISOString(); }
}

// Drop a leading line that's nothing but Discord pings (the "@role @role" / "@everyone"
// header ping most announcements open with). Website readers aren't being pinged, so it's
// pure noise up top. Only the first such line is removed; real content is untouched.
// A run of pings at the very start of the post. Only at the start: a ping inside a
// sentence names someone and belongs in the text.
const LEADING_PINGS = /^(?:\s*(?:<@[!&]?\d+>|<#\d+>|@everyone|@here))+\s*/;

function stripLeadingPingLine(raw) {
  let lines = String(raw).split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  if (lines.length) {
    const rest = lines[0].replace(LEADING_PINGS, '').trim();
    // The club's posts usually open "<@&role> <@&role> ## Heading" on ONE line. Dropping
    // the line whole took the heading with it; keeping it whole left the heading mid-line,
    // where the markdown pass can't see it, so "## Heading" printed as text.
    if (rest === '') lines.shift();
    else lines[0] = rest;
  }
  while (lines.length && lines[0].trim() === '') lines.shift();
  return lines.join('\n');
}

function renderContent(raw, mentions = {}, { stripLeadingPings = false } = {}) {
  if (!raw) return '';
  const tokens = [];
  const stash = html => { tokens.push(html); return `${MARK}${tokens.length - 1}${MARK}`; };
  let s = stripLeadingPings ? stripLeadingPingLine(String(raw)) : String(raw);
  if (!s) return '';

  // 1. Fenced code blocks — captured from the RAW source, escaped once here.
  s = s.replace(/```(?:[a-zA-Z0-9+#.\-]*\n)?([\s\S]*?)```/g, (_, code) =>
    stash(`<pre class="ann-code"><code>${esc(code.replace(/\n$/, ''))}</code></pre>`));
  // 2. Inline code.
  s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code class="ann-code-inline">${esc(code)}</code>`));

  // 3. Escape everything that's left — from here on the string is HTML-safe text.
  s = esc(s);

  // 4. Markdown links [label](https://…) — label already escaped, url https-only.
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    stash(`<a class="ann-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`));
  // 5. Bare URLs (not already captured above).
  s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<]+[^\s<.,;:!?)])/g, (_, pre, url) =>
    `${pre}${stash(`<a class="ann-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}`);

  // 6. Custom emoji <:name:id> / <a:name:id> — id is digits only, so the CDN URL is safe.
  s = s.replace(/&lt;(a)?:(\w{2,32}):(\d{5,25})&gt;/g, (_, anim, name, id) =>
    `<img class="ann-emoji" src="https://cdn.discordapp.com/emojis/${id}.${anim ? 'gif' : 'png'}" alt=":${esc(name)}:" title=":${esc(name)}:" loading="lazy" />`);
  // 7. Discord timestamps <t:unix:style>.
  s = s.replace(/&lt;t:(\d{1,15})(?::([tTdDfFR]))?&gt;/g, (_, unix, style) =>
    `<time class="ann-ts">${esc(fmtDiscordTs(unix, style))}</time>`);
  // 8. Mentions — resolve to real names from the server-supplied map (member = the
  // person's SERVER display name, which is what matches their Highrise username). Falls
  // back to a neutral pill when an id isn't in the map. @everyone/@here stay as text.
  const pill = (id, kind) => {
    const name = mentions[String(id)]?.name || '';
    if (kind === 'channel') {
      return name ? `<span class="ann-mention is-channel">#${esc(name)}</span>`
                  : `<span class="ann-mention is-channel">${esc(t('ann.mention.channel'))}</span>`;
    }
    if (name) return `<span class="ann-mention">@${esc(name)}</span>`;
    return `<span class="ann-mention">${esc(kind === 'role' ? t('ann.mention.role') : t('ann.mention.user'))}</span>`;
  };
  s = s.replace(/&lt;@!?(\d{5,25})&gt;/g, (_, id) => pill(id, 'user'));
  s = s.replace(/&lt;@&amp;(\d{5,25})&gt;/g, (_, id) => pill(id, 'role'));
  s = s.replace(/&lt;#(\d{5,25})&gt;/g, (_, id) => pill(id, 'channel'));

  // 9. Inline styling. Spoiler first so its content isn't eaten by other passes.
  s = s.replace(/\|\|([^\n]+?)\|\|/g, '<span class="ann-spoiler">$1</span>');
  s = s.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^\n]+?)__/g, '<u>$1</u>');
  s = s.replace(/~~([^\n]+?)~~/g, '<s>$1</s>');
  s = s.replace(/(^|[^\*])\*([^\*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_])_([^_\n]+?)_(?!_)/g, '$1<em>$2</em>');

  // 10. Block structure, line by line: headings, blockquotes, bullet lists, paragraphs.
  const lines = s.split('\n');
  const out = [];
  let para = [], list = [], quote = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (list.length) { out.push(`<ul class="ann-ul">${list.map(li => `<li>${li}</li>`).join('')}</ul>`); list = []; } };
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote class="ann-quote">${quote.join('<br>')}</blockquote>`); quote = []; } };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const line of lines) {
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    const bullet = line.match(/^\s*[-*]\s+(.+)$/);
    const bq = line.match(/^&gt;\s?(.*)$/);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      out.push(`<div class="ann-mh ann-mh-${level}">${heading[2]}</div>`);
    } else if (bullet) {
      flushPara(); flushQuote();
      list.push(bullet[1]);
    } else if (bq) {
      flushPara(); flushList();
      quote.push(bq[1]);
    } else if (line.trim() === '') {
      flushAll();
    } else {
      flushList(); flushQuote();
      para.push(line);
    }
  }
  flushAll();
  let htmlOut = out.join('');

  // 11. Restore stashed tokens (they may sit inside <p>/<li>/… now).
  htmlOut = htmlOut.replace(new RegExp(`${MARK}(\\d+)${MARK}`, 'g'), (_, i) => tokens[Number(i)] ?? '');
  return htmlOut;
}

// --- pieces ---

function avatarNode(author) {
  const fallback = '<span class="ann-avatar is-fallback" aria-hidden="true"><img src="/img/ui/megaphone.png" alt="" /></span>';
  if (author.avatar) {
    // onerror is a double-quoted attribute, so the JS string uses single quotes
    // and every double quote in the fallback markup becomes &quot; for the parser.
    const onerr = `this.outerHTML='${fallback.replace(/"/g, '&quot;')}'`;
    return `<img class="ann-avatar" src="${esc(author.avatar)}" alt="" loading="lazy" onerror="${onerr}" />`;
  }
  return fallback;
}

// A video plays from the copy this site keeps (Discord's own link dies within a day). With a
// stored still it shows that and fetches nothing until played. Without one, because the clip
// opened on black, wireVideos() seeks it a few seconds in once it scrolls into view.
function videoNode(v) {
  const ratio = v.width && v.height ? ` style="aspect-ratio:${Number(v.width)} / ${Number(v.height)}"` : '';
  return `
    <div class="ann-media is-single">
      <div class="ann-video"${ratio}>
        <video controls playsinline preload="none"${v.poster ? ` poster="${esc(v.poster)}"` : ' data-ann-preview'}
          src="${esc(v.url)}" aria-label="${esc(v.name || t('ann.video'))}">
          <a href="${esc(v.url)}">${esc(t('ann.videoOpen'))}</a>
        </video>
      </div>
    </div>`;
}

function attachmentsNode(atts) {
  if (!atts?.length) return '';
  const images = atts.filter(a => a.type === 'image');
  const videos = atts.filter(a => a.type === 'video');
  const files = atts.filter(a => a.type === 'file');
  const imgGrid = images.length ? `
    <div class="ann-media ${images.length === 1 ? 'is-single' : 'is-grid'}">
      ${images.map(im => `
        <a class="ann-shot" href="${esc(im.url)}" target="_blank" rel="noopener noreferrer">
          <img src="${esc(im.url)}" alt="${esc(im.name || '')}" loading="lazy" />
        </a>`).join('')}
    </div>` : '';
  const fileList = files.length ? `
    <div class="ann-files">
      ${files.map(f => `
        <a class="ann-file" href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">
          <span class="ann-file-ico" aria-hidden="true">📎</span>
          <span class="ann-file-name">${esc(f.name)}</span>
        </a>`).join('')}
    </div>` : '';
  return imgGrid + videos.map(videoNode).join('') + fileList;
}

// The preview frame for a video with no still. Nothing loads until the player is near the
// screen; then it reads the clip's metadata, seeks to PREVIEW_AT seconds (a fifth of the way
// in for a short clip) so the card shows a real frame, and the first press of play goes back
// to the start.
const PREVIEW_AT = 3;
let videoObserver = null;
function wireVideos(scope) {
  videoObserver?.disconnect();
  videoObserver = null;
  const vids = scope.querySelectorAll('video[data-ann-preview]');
  if (!vids.length) return;
  const prime = v => {
    v.removeAttribute('data-ann-preview');
    let previewAt = 0;
    v.addEventListener('loadedmetadata', () => {
      previewAt = Math.min(PREVIEW_AT, (v.duration || 0) * 0.2);
      if (previewAt > 0 && v.paused && v.currentTime < 0.1) v.currentTime = previewAt;
    }, { once: true });
    // WebKit reports the old time until a seek lands, so "still on the preview" means the
    // preview seek is pending, or done, or never moved: anything but the reader scrubbing.
    v.addEventListener('play', () => {
      if (!previewAt) return;
      if (v.seeking || v.currentTime < 0.1 || Math.abs(v.currentTime - previewAt) < 0.5) v.currentTime = 0;
    }, { once: true });
    v.preload = 'metadata';
    v.load();
  };
  if (!('IntersectionObserver' in window)) { vids.forEach(prime); return; }
  videoObserver = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      videoObserver.unobserve(e.target);
      prime(e.target);
    });
  }, { rootMargin: '200px' });
  vids.forEach(v => videoObserver.observe(v));
}

function embedsNode(embeds, mentions) {
  if (!embeds?.length) return '';
  return embeds.map(e => `
    <div class="ann-embed">
      ${e.title ? (e.url
        ? `<a class="ann-embed-title" href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">${esc(e.title)}</a>`
        : `<div class="ann-embed-title">${esc(e.title)}</div>`) : ''}
      ${e.description ? `<div class="ann-embed-desc">${renderContent(e.description, mentions || {})}</div>` : ''}
      ${e.image ? `<a class="ann-shot ann-embed-img" href="${esc(e.image)}" target="_blank" rel="noopener noreferrer"><img src="${esc(e.image)}" alt="" loading="lazy" /></a>` : ''}
    </div>`).join('');
}

// Every card carries its own address. The path is built by the server and handed over in
// the feed, so the browser never derives a second version of it that could drift.
function permalink(a) {
  return a.path || `/announcements/${encodeURIComponent(a.id)}`;
}

// The post's text, in whichever language the card is showing. English on a page set to
// another language is marked lang="en", so a screen reader switches voice for it.
function bodyNode(a) {
  const { tr, useTr, text } = shownText(a);
  const rendered = text ? renderContent(text, a.mentions || {}, { stripLeadingPings: true }) : '';
  if (!rendered) return '';
  const lang = useTr ? tr.lang : (getCurrentLang() !== 'en' ? 'en' : '');
  return `<div class="ann-body"${lang ? ` lang="${esc(lang)}"` : ''}>${rendered}</div>`;
}

// Says the text is a machine translation, and flips the card to the English and back.
function trBarNode(a) {
  const { tr, useTr } = shownText(a);
  if (!tr) return '';
  return `
      <div class="ann-tr${useTr ? '' : ' is-original'}">
        <span class="ann-tr-ico" aria-hidden="true">${TRANSLATE_SVG}</span>
        <span class="ann-tr-note">${esc(t(useTr ? 'ann.tr.note' : 'ann.tr.origNote'))}</span>
        <button class="ann-tr-toggle" type="button" data-ann-tr="${esc(a.id)}">${esc(t(useTr ? 'ann.tr.showOriginal' : 'ann.tr.showTranslation'))}</button>
      </div>`;
}

function card(a, i, { single = false } = {}) {
  const editedChip = a.editedAt
    ? `<span class="ann-edited" title="${esc(fmtFull(a.editedAt))}">${esc(t('ann.edited'))}</span>` : '';
  return `
    <article class="ann-card ${revealed ? 'is-static' : ''}" style="--i:${i}" data-ann-id="${esc(a.id)}">
      <div class="apply-aurora" aria-hidden="true"></div>
      <div class="ann-head">
        ${avatarNode(a.author)}
        <div class="ann-meta">
          <span class="ann-author">${esc(a.author.name)}</span>
          <span class="ann-sub">
            <span class="ann-badge">${esc(t('ann.badge'))}</span>
            <a class="ann-when" href="${esc(permalink(a))}" title="${esc(t('ann.permalink'))}">
              <time datetime="${esc(a.postedAt || '')}">${esc(fmtRelative(a.postedAt))}</time>
            </a>
            ${editedChip}
          </span>
        </div>
      </div>
      ${trBarNode(a)}
      ${bodyNode(a)}
      ${attachmentsNode(a.attachments)}
      ${embedsNode(a.embeds, a.mentions)}
      <div class="ann-foot">
        <a class="ann-discord-link" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">
          <span class="ann-discord-logo" aria-hidden="true">${DISCORD_SVG}</span>
          <span>${esc(t('ann.viewon'))}</span>
        </a>
        <span class="ann-foot-links">
          ${single ? '' : `<a class="ann-permalink" href="${esc(permalink(a))}">${esc(t('ann.open'))}</a>`}
          <button class="ann-copy" type="button" data-copy="${esc(permalink(a))}">${esc(t('ann.copy'))}</button>
        </span>
      </div>
    </article>`;
}

function channelCta(d) {
  if (!d.channelUrl) return '';
  return `
    <a class="apply-discord-btn ann-channel-btn" href="${esc(d.channelUrl)}" target="_blank" rel="noopener noreferrer">
      <span class="apply-discord-logo">${DISCORD_SVG}</span>
      <span class="apply-discord-label">${esc(t('ann.openchannel'))}</span>
      <span class="apply-discord-shine" aria-hidden="true"></span>
    </a>`;
}

// An announcement is worth showing only if it renders SOMETHING: body text (after the
// ping-line strip), an image/file, or an embed. Guards against blank cards from messages
// that carry no displayable content (e.g. a forward we couldn't unwrap, or a ping-only post).
function hasRenderable(a) {
  const body = a.content ? renderContent(a.content, a.mentions || {}, { stripLeadingPings: true }) : '';
  return !!(body || (a.attachments && a.attachments.length) || (a.embeds && a.embeds.length));
}

function listView(d) {
  const list = (d.announcements || []).filter(hasRenderable);
  if (!list.length) {
    return `
      <div class="ann-empty" data-reveal>
        <div class="apply-aurora" aria-hidden="true"></div>
        <div class="ann-empty-ico" aria-hidden="true"><img src="/img/ui/megaphone.png" alt="" /></div>
        <h4>${esc(t('ann.empty.h'))}</h4>
        <p>${esc(t('ann.empty.p'))}</p>
        ${channelCta(d)}
      </div>`;
  }
  return `
    <div class="ann-topbar" data-reveal>
      <span class="ann-count">${esc(t('ann.count').replace('{n}', list.length))}</span>
      ${channelCta(d)}
    </div>
    <div class="ann-feed" data-reveal>
      ${list.map((a, i) => card(a, i)).join('')}
    </div>`;
}

// One announcement on its own page. The feed is still the whole payload, so the
// neighbours either side come free and reading through the club's posts in order works
// the same way it does on a release page in the archive.
function singleView(d) {
  const list = (d.announcements || []).filter(hasRenderable);
  const at = list.findIndex(a => String(a.id) === String(openId));
  // Older than the feed's window, but the server found it. No neighbours to offer, since
  // the posts either side of it are not loaded either.
  if (at < 0 && single && String(single.id) === String(openId) && hasRenderable(single)) {
    if (appPath() !== permalink(single)) history.replaceState(null, '', permalink(single));
    return `
      <div class="ann-topbar" data-reveal>
        <a class="ann-back" href="/announcements">${esc(t('ann.back'))}</a>
        ${channelCta(d)}
      </div>
      <div class="ann-feed is-single" data-reveal>${card(single, 0, { single: true })}</div>`;
  }
  if (at < 0) {
    return `
      <div class="ann-empty" data-reveal>
        <div class="apply-aurora" aria-hidden="true"></div>
        <div class="ann-empty-ico" aria-hidden="true"><img src="/img/ui/megaphone.png" alt="" /></div>
        <h4>${esc(t('ann.gone.h'))}</h4>
        <p>${esc(t('ann.gone.p'))}</p>
        <a class="apply-btn-ghost ann-back" href="/announcements">${esc(t('ann.back'))}</a>
      </div>`;
  }
  const a = list[at];
  // Land the readable address in the bar, whichever form was asked for: a bare id, or a
  // slug from before the post was edited. The id resolved it either way.
  const canonical = permalink(a);
  if (appPath() !== canonical) history.replaceState(null, '', canonical);
  // The feed is newest first, so the one before this in the list is the newer post.
  const newer = list[at - 1];
  const older = list[at + 1];
  const step = (item, isNewer) => `
    <a class="ann-step${isNewer ? ' is-newer' : ''}" href="${esc(permalink(item))}">
      <span class="ann-step-dir">${esc(t(isNewer ? 'ann.newer' : 'ann.older'))}</span>
      <span class="ann-step-t">${esc(shownText(item).title || fmtFull(item.postedAt))}</span>
    </a>`;
  return `
    <div class="ann-topbar" data-reveal>
      <a class="ann-back" href="/announcements">${esc(t('ann.back'))}</a>
      ${channelCta(d)}
    </div>
    <div class="ann-feed is-single" data-reveal>
      ${card(a, 0, { single: true })}
    </div>
    ${(newer || older) ? `<nav class="ann-steps" data-reveal aria-label="${esc(t('ann.nearby'))}">
      ${newer ? step(newer, true) : ''}${older ? step(older, false) : ''}
    </nav>` : ''}`;
}

function errorView() {
  return `
    <div class="ann-card ann-error" data-reveal>
      <p>${esc(t('ann.loaderr'))}</p>
      <button class="apply-btn-ghost" type="button" id="ann-retry">${esc(t('apply.retry'))}</button>
    </div>`;
}

function bind(el) {
  el.querySelector('#ann-retry')?.addEventListener('click', () => loadAnnouncements(true));
  // Copy the whole address, not the path: what gets pasted has to work in Discord. It
  // keeps the language tag, so the post opens in the language it was copied in.
  el.querySelectorAll('.ann-copy').forEach(btn => btn.addEventListener('click', async () => {
    const url = location.origin + langHref(btn.dataset.copy);
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = t('ann.copied');
      btn.classList.add('is-done');
      setTimeout(() => { btn.textContent = t('ann.copy'); btn.classList.remove('is-done'); }, 1800);
    } catch {
      // Clipboard refused (an insecure origin, or the reader said no). Select it instead,
      // so copying by hand is one keystroke rather than a retype.
      const box = document.createElement('input');
      box.value = url; box.className = 'ann-copy-fallback';
      btn.after(box); box.select();
    }
  }));
  bindSpoilers(el);
  bindToggles(el);
}

// Spoilers reveal on click/enter.
function bindSpoilers(scope) {
  scope.querySelectorAll('.ann-spoiler').forEach(sp => {
    sp.setAttribute('role', 'button');
    sp.setAttribute('tabindex', '0');
    const reveal = () => sp.classList.add('is-open');
    sp.addEventListener('click', reveal);
    sp.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reveal(); } });
  });
}

function bindToggles(scope) {
  scope.querySelectorAll('.ann-tr-toggle').forEach(btn =>
    btn.addEventListener('click', () => flipCard(btn.dataset.annTr)));
}

function findPost(id) {
  return (data?.announcements || []).find(a => String(a.id) === id)
    || (single && String(single.id) === id ? single : null);
}

// Swap one card between its translation and the English. Only the bar and the text are
// rebuilt: a video in the same card keeps playing, and the reader stays where they were.
function flipCard(id) {
  id = String(id);
  if (showOriginal.has(id)) showOriginal.delete(id); else showOriginal.add(id);
  const a = findPost(id);
  const article = root()?.querySelector(`.ann-card[data-ann-id="${CSS.escape(id)}"]`);
  if (!a || !article) { render(); return; }
  const bar = article.querySelector('.ann-tr');
  const body = article.querySelector('.ann-body');
  if (bar) bar.outerHTML = trBarNode(a);
  if (body) body.outerHTML = bodyNode(a);
  const fresh = article.querySelector('.ann-body');
  if (fresh) bindSpoilers(fresh);
  bindToggles(article.querySelector('.ann-tr') || article);
  article.querySelector('.ann-tr-toggle')?.focus();
  if (openId === id) setDocTitle();
}

// The tab keeps its heading on a single post, because the post is still part of that
// section. Only the lead steps aside: "every announcement, mirrored here" describes the
// feed, and above one post it describes something the reader is not looking at.
function setIntro(hidden) {
  const panel = document.getElementById('panel-announcements');
  panel?.querySelectorAll('[data-ann-intro]').forEach(n => { n.hidden = hidden; });
}

function render() {
  const el = root();
  if (!el || data === null) return;
  el.setAttribute('aria-busy', 'false');
  el.innerHTML = data.error ? errorView() : openId ? singleView(data) : listView(data);
  bind(el);
  wireVideos(el);
  setIntro(!!openId && !data.error);
  if (!data.error) revealed = true;
  if (!data.error && openId) setDocTitle();
}

// A shared link should arrive with the post's own name in the tab, not the feed's, and in
// the language the post is showing in.
function setDocTitle() {
  const one = findPost(String(openId));
  const title = one ? shownText(one).title : '';
  if (!title) return;
  const site = document.querySelector('meta[property="og:site_name"]')?.content || '';
  document.title = site ? `${title} · ${site}` : title;
}

export async function loadAnnouncements(showSpinner = true) {
  const el = root();
  if (!el) return;
  const seq = ++loadSeq;
  const lang = getCurrentLang();
  if (showSpinner) {
    el.setAttribute('aria-busy', 'true');
    el.innerHTML = skFeed();
  }
  let next;
  try {
    const res = await fetch(withLang('/api/announcements'), { headers: { Accept: 'application/json' } });
    next = res.ok ? await res.json() : { error: true };
  } catch {
    next = { error: true };
  }
  if (seq !== loadSeq) return;
  // A quiet reload (a language switch) that fails keeps the posts already on screen.
  if (!showSpinner && next.error && data && !data.error) return;
  data = next;
  dataLang = lang;
  render();
  // On a cold load the first fetch can start before the page knows its language, and the
  // switch hook finds nothing to reload yet. So check on arrival, and fetch again if the
  // language moved while this one was in flight.
  if (!data.error && getCurrentLang() !== lang) catchUpLang();
}

async function fetchSingle(id) {
  try {
    const res = await fetch(withLang(`/api/announcements/${encodeURIComponent(id)}`),
      { headers: { Accept: 'application/json' } });
    return res.ok ? (await res.json()).announcement : null;
  } catch { return null; }
}

// Fetch the posts again in the language now on screen, the feed and a post opened from
// outside it alike. Each swaps in when it arrives; until then the English shows.
async function catchUpLang() {
  await loadAnnouncements(false);
  if (openId && single && String(single.id) === String(openId)) {
    const lang = getCurrentLang();
    const fresh = await fetchSingle(openId);
    if (fresh && getCurrentLang() === lang && String(fresh.id) === String(openId)) { single = fresh; render(); }
  }
}

// After a language switch: labels and dates change at once from what's on screen, then
// the posts are fetched again in the new language.
export function rerenderAnnouncements() {
  if (data === null) return; // the load in flight checks the language when it lands
  render();
  if (getCurrentLang() !== dataLang) catchUpLang();
}

// Open one announcement, or the feed when id is null. Called by the router on every
// /announcements address, including back and forward.
export async function openAnnouncement(id) {
  const next = id ? String(id) : null;
  const changed = next !== openId;
  openId = next;
  if (data === null) { await loadAnnouncements(); }      // the feed answers most links
  else if (changed) render();
  if (!openId || data?.error) return;
  const inFeed = (data.announcements || []).some(a => String(a.id) === String(openId));
  if (inFeed || (single && String(single.id) === String(openId))) return;
  // Not in the feed's window. The server can still find it, and until it answers the
  // reader sees the "not here" card rather than a spinner over the whole tab.
  const lang = getCurrentLang();
  single = await fetchSingle(openId);
  if (single) render();
  if (single && getCurrentLang() !== lang) catchUpLang();
}
