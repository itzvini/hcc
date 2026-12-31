import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { FORMS, formStatus, cleanAnswers } = createRequire(import.meta.url)('../lib/feedback.js');

const form = FORMS[0];

test('a form is open between its two dates and at no other time', () => {
  assert.equal(formStatus(form, form.opensAt - 1), 'upcoming');
  assert.equal(formStatus(form, form.opensAt), 'open');
  assert.equal(formStatus(form, form.closesAt - 1), 'open');
  assert.equal(formStatus(form, form.closesAt), 'closed');
});

test('answers that fit are kept as given', () => {
  const given = { fun: 5, music: null, best: ['music', 'whack'], when: ['night'], zone: -180, keep: ' The dragon ' };
  assert.deepEqual(cleanAnswers(form, given), { fun: 5, music: null, best: ['music', 'whack'], when: ['night'], keep: 'The dragon', zone: -180 });
});

test('a skipped question stays apart from one that was never reached', () => {
  const out = cleanAnswers(form, { fun: null });
  assert.equal(out.fun, null);
  assert.ok(!('music' in out));
});

test('the time zone is kept only with the answer that needs it', () => {
  assert.ok(!('zone' in cleanAnswers(form, { fun: 3, zone: -180 })));
  assert.ok(!('zone' in cleanAnswers(form, { when: ['night'], zone: 99999 })));
});

test('anything that does not fit turns the whole set away', () => {
  for (const bad of [null, [], 'fun', { fun: 0 }, { fun: 6 }, { fun: 2.5 }, { fun: '5' }, { best: 'music' },
    { best: ['music', 'music'] }, { best: ['music', 'people', 'whack', 'prizes'] }, { best: ['other'] },
    { keep: 7 }, { keep: 'x'.repeat(601) }]) assert.equal(cleanAnswers(form, bad), null, JSON.stringify(bad));
});

test('questions the form does not have are dropped', () => {
  assert.deepEqual(cleanAnswers(form, { fun: 4, admin: true }), { fun: 4 });
});

test('every question and choice has its words in every language', () => {
  for (const lang of ['en', 'pt', 'es', 'ru', 'fr', 'de', 'tr']) {
    const words = JSON.parse(readFileSync(new URL(`../locales/${lang}.json`, import.meta.url), 'utf8'));
    for (const [id, q] of Object.entries(form.questions)) {
      assert.ok(words[`fb.q.${id}`], `${lang} fb.q.${id}`);
      for (const o of q.options || []) assert.ok(words[`fb.o.${id}.${o}`], `${lang} fb.o.${id}.${o}`);
      if (q.type === 'text') assert.ok(words[`fb.ph.${id}`], `${lang} fb.ph.${id}`);
    }
  }
});
