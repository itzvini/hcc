// Skeleton screens for the pages outside the marketplace.
//
// These replace the bare spinner the Council, Polls, Announcements, Codex and Profile pages
// showed while they loaded. A spinner says "wait"; a skeleton says what for, in the shape
// it will take, so nothing jumps when the data lands. They're drawn from the marketplace's
// own shapes (js/market/core/skel.js), so every loading state on the site shines the same
// way and stands still the same way under reduced motion.

import { t } from './i18n.js';
import { sk, skRegion } from './market/core/skel.js';

const card = (inner, cls = '') => `<div class="skp-card${cls ? ` ${cls}` : ''}">${inner}</div>`;
const row = (inner, cls = '') => `<div class="skp-row${cls ? ` ${cls}` : ''}">${inner}</div>`;
const lines = (widths, i0 = 0, h = 11) => widths.map((w, n) => sk(w, h, { i: i0 + n })).join('');

// A figure with its label underneath, as on the eligibility card and the election board.
const stat = i => `<div class="skp-stat">${sk('46%', 26, { i, shape: 'pill' })}${sk('70%', 9, { i: i + 1 })}</div>`;

// One option row on a ballot or a poll: the radio dot, a name, a line of pitch.
const option = i => row(`${sk('22px', 22, { i, shape: 'round' })}<div class="skp-col">${lines(['42%', '74%'], i + 1, 10)}</div>`, 'is-option');

export const skFeed = () => skRegion(t('skel.announcements'), [0, 1, 2].map(n => card(`
  ${row(`${sk('38px', 38, { i: n * 6, shape: 'round' })}<div class="skp-col">${lines(['30%', '18%'], n * 6 + 1, 10)}</div>`)}
  ${lines(['92%', '84%', '58%'], n * 6 + 3)}
  ${n === 0 ? sk('100%', 'auto', { i: n * 6 + 5, cls: 'skp-media' }) : ''}`)).join(''), 'skp');

export const skForm = () => skRegion(t('skel.application'), card(`
  ${sk('38%', 22, { i: 0, shape: 'pill' })}
  ${lines(['78%'], 1)}
  ${[0, 1, 2, 3].map(n => `<div class="skp-field">${sk('26%', 10, { i: 2 + n * 2 })}${sk('100%', 44, { i: 3 + n * 2, shape: 'tile' })}</div>`).join('')}
  ${sk('34%', 46, { i: 10, shape: 'pill', cls: 'skp-cta' })}`), 'skp');

export const skMember = () => skRegion(t('skel.member'), card(`
  ${row(`${sk('56px', 56, { i: 0, shape: 'round' })}<div class="skp-col">${lines(['36%', '22%'], 1)}</div>`)}
  <div class="skp-stats">${stat(3)}${stat(5)}${stat(7)}</div>
  ${[0, 1, 2].map(n => row(`${sk('24px', 24, { i: 9 + n, shape: 'round' })}${sk(`${60 - n * 8}%`, 11, { i: 9 + n })}`)).join('')}`), 'skp');

export const skBallot = () => skRegion(t('skel.ballot'), card(`
  ${sk('22%', 20, { i: 0, shape: 'pill' })}
  ${sk('48%', 22, { i: 1 })}
  ${lines(['80%'], 2)}
  ${[0, 1].map(r => `<div class="skp-sub">${sk('26%', 18, { i: 3 + r * 6, shape: 'pill' })}${option(4 + r * 6)}${option(6 + r * 6)}${sk('38%', 44, { i: 8 + r * 6, shape: 'pill' })}</div>`).join('')}`), 'skp');

export const skBoard = () => skRegion(t('skel.election'), card(`
  ${sk('24%', 20, { i: 0, shape: 'pill' })}
  ${sk('56%', 24, { i: 1 })}
  ${lines(['86%', '64%'], 2)}
  <div class="skp-stats">${stat(4)}${stat(6)}${stat(8)}</div>
  ${[0, 1, 2].map(n => row(`${sk('44px', 44, { i: 10 + n, shape: 'round' })}<div class="skp-col">${lines(['34%', '58%'], 10 + n, 10)}</div>`)).join('')}`), 'skp');

export const skPolls = () => skRegion(t('skel.polls'), [0, 1].map(n => card(`
  ${row(`${sk('70px', 20, { i: n * 8, shape: 'pill' })}${sk('64px', 20, { i: n * 8 + 1, shape: 'pill' })}`)}
  ${sk('62%', 22, { i: n * 8 + 2 })}
  ${lines(['90%', '70%'], n * 8 + 3)}
  ${option(n * 8 + 5)}${option(n * 8 + 6)}${option(n * 8 + 7)}`)).join(''), 'skp');

export const skVote = () => skRegion(t('skel.vote'), card(`
  ${sk('26%', 20, { i: 0, shape: 'pill' })}
  ${sk('52%', 22, { i: 1 })}
  ${lines(['84%'], 2)}
  ${[0, 1, 2, 3].map(n => `<div class="skp-sub">${sk(`${70 - n * 6}%`, 12, { i: 3 + n * 2 })}
    ${row([0, 1, 2, 3, 4].map(k => sk('16%', 34, { i: 4 + n * 2, shape: 'pill' })).join(''), 'is-scale')}</div>`).join('')}`), 'skp');

export const skEntity = () => skRegion(t('skel.codex'), card(`
  <div class="skp-entity">
    ${sk('100%', 'auto', { i: 0, shape: 'sq', cls: 'skp-art' })}
    <div class="skp-col">
      ${sk('30%', 18, { i: 1, shape: 'pill' })}
      ${sk('70%', 26, { i: 2 })}
      ${lines(['92%', '86%', '60%'], 3)}
      ${row([0, 1, 2].map(k => sk('22%', 28, { i: 6 + k, shape: 'pill' })).join(''))}
    </div>
  </div>`), 'skp');

export const skProfile = () => skRegion(t('skel.profile'), card(`
  ${sk('100%', 120, { i: 0, shape: 'tile', cls: 'skp-banner' })}
  ${row(`${sk('72px', 72, { i: 1, shape: 'round', cls: 'skp-avatar' })}<div class="skp-col">${lines(['34%', '20%'], 2)}</div>`)}
  <div class="skp-grid">${[0, 1, 2, 3, 4, 5].map(k => sk('100%', 'auto', { i: 4 + k, shape: 'sq', cls: 'skp-tile' })).join('')}</div>`), 'skp');

export const skSales = () => skRegion(t('trade.sales.loading'),
  [0, 1, 2].map(n => row(`${sk('34px', 34, { i: n, shape: 'tile' })}<div class="skp-col">${lines(['50%', '30%'], n, 9)}</div>${sk('18%', 12, { i: n })}`)).join(''), 'skp is-compact');
