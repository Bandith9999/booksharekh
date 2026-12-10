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
  // Paid + manual together, and who topped up (most first).
  topups: { count: 3, amount: '15.00', members: 2, by_member: [{ user: 'Lyhour', amount: '10.00' }, { user: 'Bandith', amount: '5.00' }] },
  sales: { count: 3, amount: '1.50', buyers: 2, top_books: [{ title: 'Atomic Habits: An Easy & Proven Way to Build Good Habits', count: 2 }, { title: 'Zen: The Art of Simple Living', count: 1 }] },
  new_members: 4, currency: 'USD',
};

function site({ fail = false, body = TOTALS } = {}) {
  const asked = [];
  const calls = mockFetch([
    [/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })],
    [/\/api\/ai\/reports\/finance/, url => {
      asked.push(Object.fromEntries(new URL(url).searchParams));
      return fail ? new Response('down', { status: 503 }) : Response.json(body);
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

test('each report is one message per department, in Khmer, sent once, no emails', async () => {
  const e = env();
  const { asked, calls } = site();
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-07T08:01:00')), { sent: 2 });
  assert.deepEqual(asked, [{ from: '2026-12-06', to: '2026-12-06' }, { from: '2026-11-30', to: '2026-12-06' }]);

  const texts = sent(calls).map(m => m.text);
  assert.equal(texts.length, 6, 'daily and weekly, three departments each');
  const [finance, librarian, hr, weekFinance] = texts;

  // 💰 Finance: one top-up total, then who topped up.
  assert.equal(finance, [
    '💰 Finance · *** របាយការណ៍ប្រចាំថ្ងៃ ***',
    '📅 Sun 06/12/2026',
    '💵 បញ្ចូលប្រាក់សរុប $15.00',
    '    1. Lyhour $10',
    '    2. Bandith $5',
  ].join('\n'));

  // 📚 Librarian: books bought, then the best sellers numbered.
  assert.equal(librarian, [
    '📚 Librarian · *** របាយការណ៍ប្រចាំថ្ងៃ ***',
    '📅 Sun 06/12/2026',
    '📚 ទិញសៀវភៅ 3 ក្បាល · $1.50 · 2 នាក់',
    '1. Atomic Habits (2)',
    '2. Zen (1)',
  ].join('\n'));

  // 👥 HR: new members.
  assert.equal(hr, '👥 HR · *** របាយការណ៍ប្រចាំថ្ងៃ ***\n📅 Sun 06/12/2026\n🆕 សមាជិកថ្មី 4 នាក់');

  assert.match(weekFinance, /^💰 Finance · \*\*\* របាយការណ៍ប្រចាំសប្តាហ៍ \*\*\*\n📅 30\/11 – 06\/12\/2026/);
  assert.ok(sent(calls).every(m => m.disable_notification === true), 'silent, like the other notices');

  // Later ticks the same day send nothing again.
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-07T08:03:00')), { sent: 0 });
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-07T20:00:00')), { sent: 0 });
  assert.equal(sent(calls).length, 6);
});

test('monthly report in English names the month; one top-up total', async () => {
  const e = env('en');
  const { calls } = site();
  await sendFinanceReports(e, kh('2027-01-01T08:00:00'));
  const monthly = sent(calls).map(m => m.text).filter(t => /MONTHLY REPORT/.test(t));
  assert.deepEqual(monthly.map(t => t.split(' · ')[0]), ['💰 Finance', '📚 Librarian', '👥 HR']);
  assert.match(monthly[0], /📅 December 2026/);
  assert.match(monthly[0], /💵 Total top-ups \$15\.00\n    1\. Lyhour \$10\n    2\. Bandith \$5$/);
  assert.doesNotMatch(monthly[0], /Manual|Pending|Rejected|Received/);
  assert.match(monthly[1], /📚 Books bought: 3 · \$1\.50 · 2 buyers/);
  assert.match(monthly[2], /🆕 New members: 4/);
});

test('older website without the combined total: paid + manual are added up', async () => {
  const { topups, ...old } = TOTALS;
  const { calls } = site({ body: old });
  await sendFinanceReports(env('en'), kh('2026-12-08T08:00:00'));
  assert.match(sent(calls)[0].text, /💵 Total top-ups \$15\.00$/, 'total only: no list from an older website');
});

test('member list: cents kept, long lists end with +N', async () => {
  const by_member = Array.from({ length: 30 }, (_, i) => ({ user: `m${i + 1}`, amount: i ? '1.00' : '2.50' }));
  const { calls } = site({ body: { ...TOTALS, topups: { count: 40, amount: '31.50', members: 35, by_member } } });
  await sendFinanceReports(env('en'), kh('2026-12-08T08:00:00'));
  const finance = sent(calls)[0].text;
  assert.match(finance, /\n    1\. m1 \$2\.50\n    2\. m2 \$1\n/);
  assert.match(finance, /\n    30\. m30 \$1\n    \+5$/);
});

test('website down: nothing is marked sent; it tries again after 30 minutes', async () => {
  const e = env();
  let s = site({ fail: true });
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T08:00:00')), { sent: 0 });
  assert.equal(sent(s.calls).length, 0);
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T08:10:00')), { sent: 0, waiting: true });

  s = site();
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T08:31:00')), { sent: 1 });
  assert.equal(sent(s.calls).length, 3, 'Finance, Librarian and HR');
});

test('no website API configured: skipped quietly', async () => {
  const e = makeEnv({});
  assert.deepEqual(await sendFinanceReports(e, kh('2026-12-08T09:00:00')), { skipped: 'website API not connected' });
});
