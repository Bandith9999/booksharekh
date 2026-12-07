// 💰 Finance reports at 8:00 Phnom Penh time: daily (yesterday), weekly on Mondays, monthly on the 1st.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dueReports, sendFinanceReports } from '../src/website/finance-report.js';
import { makeEnv, mockFetch, sent } from './harness.mjs';

const env = (lang = 'km') => makeEnv({ BOT_LANGUAGE: lang, LARAVEL_API_URL: 'https://booksharekh.com', LARAVEL_API_TOKEN: 'bsk_ai_x' });
// A Phnom Penh wall-clock time as a real instant (UTC+7).
const kh = s => new Date(`${s}+07:00`);

const TOTALS = {
  received: { count: 2, amount: '5.00', members: 2, by_method: { khqr: { count: 2, amount: '5.00' } } },
  manual: { count: 1, amount: '10.00' }, pending: 1, rejected: 0,
  sales: { count: 3, amount: '1.50', buyers: 2, top_books: [{ title: 'Atomic Habits', count: 2 }, { title: 'Zen', count: 1 }] },
  new_members: 4, currency: 'USD',
};

function site({ fail = false } = {}) {
  const asked = [];
  const calls = mockFetch([
    [/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })],
    [/\/api\/ai\/reports\/finance/, url => {
      asked.push(Object.fromEntries(new URL(url).searchParams));
      return fail ? new Response('down', { status: 503 }) : Response.json(TOTALS);
    }],
  ]);
  return { asked, calls };
}

test('which reports are due: nothing before 8:00; daily; Monday adds the week; the 1st adds the month', () => {
  assert.deepEqual(dueReports(kh('2026-12-08T07:59:00')), []);
  assert.deepEqual(dueReports(kh('2026-12-08T08:00:00')), [{ kind: 'daily', from: '2026-12-07', to: '2026-12-07' }]);
  // Mon 7 Dec 2026: yesterday + Mon 30 Nov – Sun 6 Dec.
  assert.deepEqual(dueReports(kh('2026-12-07T09:30:00')), [
    { kind: 'daily', from: '2026-12-06', to: '2026-12-06' },
    { kind: 'weekly', from: '2026-11-30', to: '2026-12-06' },
  ]);
  // Fri 1 Jan 2027: 31 Dec + all of December 2026.
  assert.deepEqual(dueReports(kh('2027-01-01T08:05:00')), [
    { kind: 'daily', from: '2026-12-31', to: '2026-12-31' },
    { kind: 'monthly', from: '2026-12-01', to: '2026-12-31' },
  ]);
  // 1 Mar 2027 after February (28 days); 00:30 UTC on 1 Mar is already 07:30 in Phnom Penh -> not yet.
  assert.deepEqual(dueReports(new Date('2027-03-01T00:30:00Z')), []);
  assert.deepEqual(dueReports(kh('2027-03-01T08:00:00')).at(-1), { kind: 'monthly', from: '2027-02-01', to: '2027-02-28' });
});

test('sends each report once, in Khmer, under 💰 Finance, without names or emails', async () => {
  const e = env();
  const { asked, calls } = site();
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-07T08:01:00')), { sent: 2 });
  assert.deepEqual(asked, [{ from: '2026-12-06', to: '2026-12-06' }, { from: '2026-11-30', to: '2026-12-06' }]);

  const [daily, weekly] = sent(calls).map(m => m.text);
  assert.match(daily, /^💰 Finance · \*\*\* របាយការណ៍ប្រចាំថ្ងៃ \*\*\*/);
  assert.match(daily, /📅 Sun 06\/12\/2026/);
  assert.match(daily, /💵 ទទួលបាន \$5\.00 · 2 ដង · 2 នាក់/);
  assert.match(daily, /✍️ បញ្ចូលដោយ Admin \$10\.00 \(1\)/);
  assert.match(daily, /📚 ទិញសៀវភៅ 3 ក្បាល · \$1\.50 · 2 នាក់/);
  assert.match(daily, /🏆 Atomic Habits \(2\) · Zen \(1\)/);
  assert.match(weekly, /របាយការណ៍ប្រចាំសប្តាហ៍[\s\S]*📅 30\/11 – 06\/12\/2026/);
  assert.ok(sent(calls).every(m => m.disable_notification === true), 'silent, like the other notices');

  // Later ticks the same day send nothing again.
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-07T08:03:00')), { sent: 0 });
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-07T20:00:00')), { sent: 0 });
  assert.equal(sent(calls).length, 2);
});

test('monthly report in English names the month; empty lines are left out', async () => {
  const e = env('en');
  const { calls } = site();
  await sendFinanceReports(e, kh('2027-01-01T08:00:00'));
  const monthly = sent(calls).map(m => m.text).find(t => /MONTHLY REPORT/.test(t));
  assert.match(monthly, /📅 December 2026/);
  assert.match(monthly, /💵 Received: \$5\.00 · 2 top-ups · 2 members/);
  assert.match(monthly, /⏳ Pending: 1 · ❌ Rejected: 0/);
});

test('website down: nothing is marked sent; it tries again after 30 minutes', async () => {
  const e = env();
  let s = site({ fail: true });
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T08:00:00')), { sent: 0 });
  assert.equal(sent(s.calls).length, 0);
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T08:10:00')), { sent: 0, waiting: true });

  s = site();
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T08:31:00')), { sent: 1 });
  assert.equal(sent(s.calls).length, 1);
});

test('no website API configured: skipped quietly', async () => {
  const e = makeEnv({});
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T09:00:00')), { skipped: 'website API not connected' });
});
