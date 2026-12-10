const SUPPORTED_LANGS = ['en', 'pt', 'es', 'ru', 'fr', 'de', 'tr'];

// The address carries the language: /pt/trade is the trade page in Portuguese, and an
// address with no tag is English. Nothing else picks it. Not a saved choice and not the
// browser's language: a link opens in the language it was shared in, for everyone, and
// the switcher changes the address. js/app.js holds the same pattern, because it routes
// before this module arrives, and server.js serves the page under each tag; keep the
// three in step.
const LANG_TAG = new RegExp(`^/(${SUPPORTED_LANGS.filter(l => l !== 'en').join('|')})(?=/|$)`);

// The language an address asks for, or null for English.
export function langOfPath(pathname) {
  const m = LANG_TAG.exec(pathname);
  return m ? m[1] : null;
}

// An address without its tag: the page the router knows. '/pt/trade' → '/trade', '/pt' → '/'.
// With no argument, the page on screen now.
export function appPath(href = location.pathname) {
  const rest = String(href).replace(LANG_TAG, '');
  return rest.startsWith('/') ? rest : `/${rest}`;
}

// A site address in the language on screen, for a link someone will copy or share.
export function langHref(href) {
  const lang = langOfPath(location.pathname);
  const rest = appPath(href);
  return lang ? `/${lang}${rest}` : rest;
}

let translations = {};
let fallback = {};        // English, used for any key missing in the active language
let currentLang = 'en';

export function getCurrentLang() { return currentLang; }

// The glossary decorator, loaded on its own and allowed to fail. One request, cached,
// and if it never arrives the page is simply a page without glossary links.
let linkerPromise = null;
function glossaryLinker() {
  if (!linkerPromise) {
    linkerPromise = import('./glossary-link.js')
      .then(mod => mod.linkGlossaryTerms)
      .catch(error => {
        console.error('[i18n] glossary-link.js did not load — prose keeps its plain words.', error);
        return null;
      });
  }
  return linkerPromise;
}

export function t(key) {
  return translations[key] ?? fallback[key] ?? key;
}

// Does the ACTIVE language really carry this key, or is t() about to hand back English?
// A view that formats its own names, dates or lists through Intl needs to know: formatting
// them in the reader's language while the sentence around them falls back to English
// produces a line in two languages. Ask about one key from the family you're rendering.
export function hasTranslation(key) {
  return key in translations;
}

async function loadLocale(lang) {
  const res = await fetch(`/locales/${lang}.json`);
  if (!res.ok) throw new Error();
  return res.json();
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-html]').forEach(el => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  // Attribute translations — the hardcoded attribute stays as the pre-init fallback.
  document.querySelectorAll('[data-i18n-aria]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    el.setAttribute('title', t(el.dataset.i18nTitle));
  });
  document.querySelectorAll('[data-i18n-alt]').forEach(el => {
    el.setAttribute('alt', t(el.dataset.i18nAlt));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
  // Glossary links go in HERE, not in app.js's re-render lists, because the loop above
  // has just reset every translated element to plain textContent and taken any existing
  // anchors with it. Decorating anywhere else means the links are silently gone for
  // anyone who has touched the language switcher, with nothing erroring to say so.
  //
  // Fetched rather than imported: this module is the one thing every other module waits
  // on, and a decoration must never be able to take the site's translations down with it.
  glossaryLinker().then(link => link && link(document)).catch(() => {});
  // Plain numbers group differently per language (11,111 vs 11.111). The count-up in
  // app.js formats while it animates; this catches the settled value on load, on every
  // language switch, and under reduced motion, where nothing animates at all.
  document.querySelectorAll('[data-countup]').forEach(el => {
    const n = Number(el.dataset.countup);
    if (Number.isFinite(n)) el.textContent = n.toLocaleString(currentLang);
  });
}

// The address decides the language (see LANG_TAG), so this only paints it: the switcher
// in js/app.js changes the address first, then calls this.
export async function setLanguage(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) lang = 'en';
  // Ensure the English fallback dictionary is loaded for any untranslated keys
  if (!Object.keys(fallback).length) {
    try { fallback = await loadLocale('en'); } catch {}
  }
  try {
    translations = lang === 'en' ? fallback : await loadLocale(lang);
  } catch {
    if (lang !== 'en') { await setLanguage('en'); return; }
  }
  currentLang = lang;
  document.documentElement.lang = lang;
  applyTranslations();
  document.querySelectorAll('.lang-btn').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.lang === lang);
  });
  const langCur = document.getElementById('lang-current');
  if (langCur) langCur.textContent = lang.toUpperCase();
}

export async function initI18n() {
  await setLanguage(langOfPath(location.pathname) || 'en');
}
