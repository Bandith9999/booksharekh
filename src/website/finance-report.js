// Scheduled reports (owner request), sent at 8:00 Phnom Penh time:
//   every day   -> yesterday
//   on Mondays  -> also last week (Monday to Sunday)
//   on the 1st  -> also last month
// One message per department: 💰 Finance (top-ups), 📚 Librarian (books bought), 👥 HR (new members).
// The website adds up the numbers (GET /api/ai/reports/finance); no names or emails are sent.
// Runs from the 2-minute cron: each report is sent once (remembered in D1); if the website
// cannot be reached, it tries again 30 minutes later, until the end of that day.
import { notifyOwner } from '../telegram.js';
import { T } from '../i18n.js';
import { apiConfigured, financeReport } from './laravel-api.js';

const SEND_HOUR = 8;
const KH_OFFSET_MS = 7 * 3600 * 1000; // Phnom Penh is UTC+7 all year (no daylight saving)
const RETRY_MS = 30 * 60 * 1000;
const SENT = 'finance_report:';
const RETRY = 'finance_report_retry_at';

const getSetting = async (env, key) => (await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first())?.value ?? null;
const setSetting = (env, key, value) => env.DB.prepare(`INSERT INTO settings (key,value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`).bind(key, String(value)).run();

// Dates are handled as Phnom Penh calendar days: a Date shifted by +7h, read with the UTC getters.
const ymd = d => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);

/** Reports due on the Phnom Penh day of `now` (empty before 8:00). */
export function dueReports(now = new Date()) {
  const kh = new Date(now.getTime() + KH_OFFSET_MS);
  if (kh.getUTCHours() < SEND_HOUR) return [];
  const today = new Date(Date.UTC(kh.getUTCFullYear(), kh.getUTCMonth(), kh.getUTCDate()));
  const yesterday = addDays(today, -1);
  const due = [{ kind: 'daily', from: ymd(yesterday), to: ymd(yesterday) }];
  if (today.getUTCDay() === 1) due.push({ kind: 'weekly', from: ymd(addDays(today, -7)), to: ymd(yesterday) });
  if (today.getUTCDate() === 1) {
    const first = new Date(Date.UTC(yesterday.getUTCFullYear(), yesterday.getUTCMonth(), 1));
    due.push({ kind: 'monthly', from: ymd(first), to: ymd(yesterday) });
  }
  return due;
}

export async function sendFinanceReports(env, now = new Date()) {
  if (!apiConfigured(env)) return { skipped: 'website API not connected' };
  const due = dueReports(now);
  if (!due.length) return { sent: 0 };
  const retryAt = Number(await getSetting(env, RETRY)) || 0;
  if (retryAt > now.getTime()) return { sent: 0, waiting: true };

  let sent = 0;
  for (const r of due) {
    const key = `${SENT}${r.kind}:${r.to}`;
    if (await getSetting(env, key)) continue;
    try {
      const data = await financeReport(env, r.from, r.to);
      for (const text of T.periodReports(env, r, data)) await notifyOwner(env, text);
      await setSetting(env, key, new Date(now).toISOString());
      sent++;
    } catch (e) {
      console.error(`finance ${r.kind} report failed`, String(e));
      await setSetting(env, RETRY, now.getTime() + RETRY_MS);
      break; // try the rest next time, in the same order
    }
  }
  return { sent };
}
