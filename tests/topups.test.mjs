// Top-ups: receipt photo + buttons in Telegram; the owner's tap approves or rejects on booksharekh.com.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { OWNER, lastText, makeEnv, mockFetch, msg, press, sent, telegram } from './harness.mjs';

const API = /^https:\/\/booksharekh\.com\/api\/ai\/topups/;
const env = (more = {}) => makeEnv({ BOT_LANGUAGE: 'km', LARAVEL_API_URL: 'https://booksharekh.com', LARAVEL_API_TOKEN: 'bsk_ai_x', ...more });

// A fake site: topups list, receipt image, approve/reject with the same checks as Laravel.
function site(rows) {
  const decisions = [];
  const route = [API, async (url, init) => {
    const u = new URL(url);
    let m;
    if (u.pathname === '/api/ai/topups') {
      const after = Number(u.searchParams.get('after_id'));
      const pending = u.searchParams.get('status') === 'pending';
      return Response.json({ data: rows.filter(r => r.id > after && (!pending || r.status === 'pending')), latest_id: Math.max(0, ...rows.map(r => r.id)) });
    }
    if ((m = /\/topups\/(\d+)\/image$/.exec(u.pathname))) return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
    if ((m = /\/topups\/(\d+)\/reading$/.exec(u.pathname))) {
      // Like the site: fill an unread top-up; a payee other than SOUR BANDITH becomes a warning.
      const body = JSON.parse(init.body);
      decisions.push({ id: Number(m[1]), action: 'reading', body });
      const row = rows.find(r => r.id === Number(m[1]));
      const warnings = /SOUR|BANDITH/.test(body.recipient_name || '') ? [] : [`Paid to ${body.recipient_name}, not SOUR BANDITH.`];
      Object.assign(row, { amount: Number(body.amount).toFixed(2), transaction_id: body.transaction_id, warning: warnings.length ? `⚠ ${warnings.join(' ')}` : null });
      return Response.json({ topup: row, warnings, payee_confirmed: /SOUR|BANDITH/.test(body.recipient_name || ''), transaction_id_read: Boolean(body.transaction_id) });
    }
    if ((m = /\/topups\/(\d+)\/(approve|reject)$/.exec(u.pathname))) {
      const body = JSON.parse(init.body);
      decisions.push({ id: Number(m[1]), action: m[2], body });
      const row = rows.find(r => r.id === Number(m[1]));
      if (row.status !== 'pending') return Response.json({ error: `This top-up has already been ${row.status}.` }, { status: 409 });
      if (String(body.approval_id || '').startsWith('AUTO-') && row.refuseAuto) return Response.json({ error: 'This member already had $10 auto-approved in 24 hours (limit $10); the owner decides this one.' }, { status: 409 });
      if (body.amount !== row.amount || body.transaction_id !== row.transaction_id) return Response.json({ error: 'The top-up changed after it was shown to you; check it again.' }, { status: 409 });
      row.status = m[2] === 'approve' ? 'approved' : 'rejected';
      return Response.json({ topup: row, balance: '15.00' });
    }
    return new Response('nf', { status: 404 });
  }];
  return { route, decisions, requests: [/\/api\/ai\/requests/, () => Response.json({ data: [] })] };
}
const photos = calls => calls.filter(c => c.url.endsWith('/sendPhoto')).map(c => Object.fromEntries(c.body.entries()));
const topup = (id, more = {}) => ({ id, user: 'dara', amount: '10.00', currency: 'USD', method: 'khqr', transaction_id: `TX${id}`, notes: 'ABA', status: 'pending', has_image: true, auto_verified: false, ...more });

test('new manual top-up -> receipt photo with amount, transaction and Approve/Reject', async () => {
  const e = env();
  const rows = [topup(1, { status: 'approved' })];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {}); // first run: nothing pending, only remembers the latest id
  assert.equal(photos(calls).length, 0);
  rows.push(topup(2), topup(3, { auto_verified: true }), topup(4, { has_image: false, transaction_id: null }));
  await worker.scheduled({}, e, {});
  const [p] = photos(calls);
  assert.equal(p.chat_id, String(OWNER));
  assert.equal(p.caption, '💰 Finance · *** បញ្ចូលប្រាក់ ***\n💰 Top-up #2\n👤 dara\n💵 10.00 USD · KHQR\n🧾 TX2\n📝 ABA\n\n👉 បញ្ចូលលុយ?');
  assert.ok(p.photo instanceof Blob);
  assert.deepEqual(JSON.parse(p.reply_markup).inline_keyboard[0].map(b => b.callback_data), ['ta:2', 'tr:2']);
  assert.equal(photos(calls).length, 1, 'Bakong auto-verified QR top-up is not sent to the owner');
  assert.match(lastText(calls), /Top-up #4[\s\S]*គ្មានរូប/, 'no image -> text alert');
  await worker.scheduled({}, e, {});
  assert.equal(photos(calls).length, 1, 'never alerted twice');
});

test('receipt the website could not read: no Approve button, approve on the website instead', async () => {
  const e = env({ BOT_LANGUAGE: 'en' });
  const rows = [topup(1, { status: 'approved' })];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {});
  rows.push(topup(2, { amount: '0.00', transaction_id: 'UNREAD-ABC123DEF456' }));
  await worker.scheduled({}, e, {});
  const [p] = photos(calls);
  assert.match(p.caption, /Amount not read from the receipt/);
  assert.match(p.caption, /approve on the website/);
  assert.doesNotMatch(p.caption, /0\.00|UNREAD/);
  const buttons = JSON.parse(p.reply_markup).inline_keyboard[0];
  assert.deepEqual(buttons.map(b => b.callback_data || b.url), ['tr:2', 'https://booksharekh.com/admin/topups']);
});

test('Approve credits once with the exact amount shown; a second tap does not', async () => {
  const e = env();
  const rows = [topup(5)];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {}); // first run alerts on top-ups already waiting
  assert.equal(photos(calls).length, 1);
  await telegram(e, press('ta:5'));
  assert.equal(s.decisions.length, 1);
  assert.deepEqual({ ...s.decisions[0].body, approval_id: undefined }, { amount: '10.00', transaction_id: 'TX5', approval_id: undefined });
  assert.match(s.decisions[0].body.approval_id, /^TG-\d+-\d+$/);
  assert.equal(lastText(calls), '✅ Top-up #5 +10.00 USD · dara (សមតុល្យ 15.00 USD)');
  await telegram(e, press('ta:5'));
  assert.equal(s.decisions.length, 1, 'no second call to the site');
  assert.equal(lastText(calls), 'រកមិនឃើញ។ សូមវាយ /topups');
  const audit = e.DB.db.prepare("SELECT event FROM audit_log WHERE event LIKE 'TOPUP%'").all().map(r => r.event);
  assert.deepEqual(audit, ['TOPUP_APPROVED']);
});

test('Reject, already-decided and changed top-ups are reported, never credited', async () => {
  const e = env();
  const rows = [topup(6), topup(7), topup(8)];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {});
  await telegram(e, press('tr:6'));
  assert.equal(lastText(calls), '❌ Top-up #6 10.00 USD · dara បានបដិសេធ');
  rows[1].status = 'approved'; // approved in the admin panel meanwhile
  await telegram(e, press('ta:7'));
  assert.equal(lastText(calls), '⚠️ Top-up #7: This top-up has already been approved.');
  rows[2].amount = '100.00'; // record changed after the alert
  await telegram(e, press('ta:8'));
  assert.match(lastText(calls), /^⚠️ Top-up #8: The top-up changed/);
  assert.equal(rows[2].status, 'pending');
});

test('only the owner can decide; /topups re-sends pending alerts', async () => {
  const e = env();
  const rows = [topup(9)];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {});
  await telegram(e, press('ta:9', 12345));
  assert.equal(s.decisions.length, 0);
  assert.equal(rows[0].status, 'pending');
  await telegram(e, msg('/topups'));
  assert.equal(photos(calls).length, 2);
  rows[0].status = 'rejected';
  await telegram(e, msg('/topups'));
  assert.equal(lastText(calls), '📭 គ្មាន topup រង់ចាំ');
  assert.ok(sent(calls).length >= 1);
});

test('only top-up alerts make a sound; every other message is silent', async () => {
  const e = env();
  const rows = [topup(20), topup(21, { has_image: false })];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {});
  await telegram(e, press('ta:20'));
  await telegram(e, msg('/help'));
  const photo = calls.find(c => c.url.endsWith('/sendPhoto')).body;
  assert.equal(photo.get('disable_notification'), 'false', 'receipt photo alert rings');
  const msgs = calls.filter(c => c.url.endsWith('/sendMessage')).map(c => c.body);
  const alert = msgs.find(m => /Top-up #21/.test(m.text) && m.reply_markup);
  assert.equal(alert.disable_notification, false, 'text-only top-up alert rings');
  const others = msgs.filter(m => m !== alert);
  assert.ok(others.length >= 2);
  for (const m of others) assert.equal(m.disable_notification, true, m.text.slice(0, 40));
});

// ---- Reading the receipt with the AI Manager's own keys ----
const reading = { is_receipt: true, amount: 0.5, currency: 'USD', transaction_id: '285725', recipient_name: 'SOUR BANDITH' };
const geminiOk = (r = reading) => [/generativelanguage\.googleapis\.com/, () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] }, finishReason: 'STOP' }], usageMetadata: {} })];
const unreadRow = id => topup(id, { amount: '0.00', transaction_id: `UNREAD-ABC${id}` });

async function newTopup(e, extraRoutes, row) {
  const rows = [topup(1, { status: 'approved' })];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], ...extraRoutes, s.route, s.requests]);
  await worker.scheduled({}, e, {});
  rows.push(row);
  await worker.scheduled({}, e, {});
  return { calls, s, photo: photos(calls)[0] };
}

test('unread receipt is read with Gemini and the alert shows the amount and ID with Approve', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key', TOPUP_AUTO_APPROVE_MAX: '0' });
  const { calls, s, photo } = await newTopup(e, [geminiOk()], unreadRow(2));
  const g = calls.find(c => /generativelanguage/.test(c.url));
  const parts = JSON.parse(g.init.body).contents[0].parts;
  assert.equal(parts[1].inline_data.mime_type, 'image/png', 'the receipt image is sent to Gemini');
  assert.ok(parts[1].inline_data.data.length > 0);
  assert.deepEqual(s.decisions.map(d => [d.action, d.body.amount, d.body.transaction_id, d.body.read_by]), [['reading', 0.5, '285725', 'google:gemini-3.8-flash']]);
  assert.match(photo.caption, /💵 0\.50 USD/);
  assert.match(photo.caption, /🧾 285725/);
  assert.deepEqual(JSON.parse(photo.reply_markup).inline_keyboard[0].map(b => b.callback_data), ['ta:2', 'tr:2']);
});

test('Gemini at its limit -> Claude reads the receipt (image block first)', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key', ANTHROPIC_API_KEY: 'a-key', AI_PAID_ENABLED: 'true', TOPUP_AUTO_APPROVE_MAX: '0' });
  const claude = [/api\.anthropic\.com/, () => Response.json({ content: [{ type: 'text', text: JSON.stringify({ ...reading, transaction_id: 'CLAUDE-1' }) }], stop_reason: 'end_turn', usage: {} })];
  const limited = [/generativelanguage\.googleapis\.com/, () => Response.json({ error: { code: 429, message: 'quota' } }, { status: 429 })];
  const { calls, s, photo } = await newTopup(e, [limited, claude], unreadRow(3));
  const a = calls.find(c => /api\.anthropic\.com/.test(c.url));
  const content = JSON.parse(a.init.body).messages[0].content;
  assert.equal(content[0].type, 'image');
  assert.equal(content[0].source.type, 'base64');
  assert.equal(s.decisions[0].body.transaction_id, 'CLAUDE-1');
  assert.match(s.decisions[0].body.read_by, /^anthropic:/);
  assert.match(photo.caption, /CLAUDE-1/);
  // The audit entry says why Gemini was skipped (so a paid fallback is explained).
  const entry = e.DB.db.prepare("SELECT details FROM audit_log WHERE event='TOPUP_RECEIPT_READ'").get().details;
  assert.match(entry, /^#3 anthropic:.* \| before: google: .*429/);
});

test('receipt paid to someone else: warning in the alert and no Approve button', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key' });
  const { photo } = await newTopup(e, [geminiOk({ ...reading, recipient_name: 'CHAN DARA' })], unreadRow(4));
  assert.match(photo.caption, /⚠️ Paid to CHAN DARA, not SOUR BANDITH/);
  assert.match(photo.caption, /Check this receipt on the website/);
  const buttons = JSON.parse(photo.reply_markup).inline_keyboard[0];
  assert.deepEqual(buttons.map(b => b.callback_data || b.url), ['tr:4', 'https://booksharekh.com/admin/topups']);
});

test('no AI key: the receipt is not read and the alert stays as before', async () => {
  const e = env({ BOT_LANGUAGE: 'en' });
  const { calls, s, photo } = await newTopup(e, [], unreadRow(5));
  assert.equal(calls.filter(c => /generativelanguage|anthropic|openai/.test(c.url)).length, 0);
  assert.equal(s.decisions.length, 0);
  assert.match(photo.caption, /Amount not read from the receipt/);
});

// ---- The website pings the Worker when a top-up is submitted ----
const ping = (e, ctx) => worker.fetch(new Request('https://w.example/hooks/topup', { method: 'POST' }), e, ctx);

test('website ping: the top-up is read and alerted right away, without waiting for the cron', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key', TOPUP_AUTO_APPROVE_MAX: '0' });
  const rows = [topup(1, { status: 'approved' })];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], geminiOk(), s.route, s.requests]);
  await worker.scheduled({}, e, {}); // the cursor exists (as in production)
  rows.push(unreadRow(2));
  const pending = [];
  const res = await ping(e, { waitUntil: p => pending.push(p) });
  assert.equal(res.status, 202, 'answers at once; the work continues in the background');
  await Promise.all(pending);
  const [p] = photos(calls);
  assert.match(p.caption, /Top-up #2/);
  assert.match(p.caption, /💵 0\.50 USD/);
});

test('a ping and the cron at the same time alert a top-up only once', async () => {
  const e = env({ BOT_LANGUAGE: 'en' });
  const rows = [topup(1, { status: 'approved' })];
  const s = site(rows);
  const calls = mockFetch([[/api\.telegram\.org/, () => Response.json({ ok: true, result: {} })], s.route, s.requests]);
  await worker.scheduled({}, e, {});
  rows.push(topup(2), topup(3));
  const pending = [];
  await Promise.all([ping(e, { waitUntil: p => pending.push(p) }), ping(e, { waitUntil: p => pending.push(p) }), worker.scheduled({}, e, {})]);
  await Promise.all(pending);
  const captions = photos(calls).map(p => (/Top-up #(\d+)/.exec(p.caption) || [])[1]);
  assert.deepEqual(captions.sort(), ['2', '3'], 'each top-up alerted exactly once');
});

// ---- Auto-approval of small, clean top-ups ----
test('clean receipt up to $5 is auto-approved: a message with user, amount and balance, no buttons', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key' });
  const { s, photo } = await newTopup(e, [geminiOk()], unreadRow(6));
  const approve = s.decisions.find(d => d.action === 'approve');
  assert.match(approve.body.approval_id, /^AUTO-6-/);
  assert.equal(approve.body.amount, '0.50');
  assert.match(photo.caption, /✅ Top-up #6 auto-approved/);
  assert.match(photo.caption, /👤 dara/);
  assert.ok(photo.caption.includes('💵 +0.50 USD'));
  assert.ok(photo.caption.includes('New balance: 15.00 USD'));
  assert.equal(photo.reply_markup, undefined, 'nothing to decide: no buttons');
  const entry = e.DB.db.prepare("SELECT details FROM audit_log WHERE event='TOPUP_AUTO_APPROVED'").get().details;
  assert.ok(entry.startsWith('#6 dara 0.50 USD AUTO-6-'), entry);
});

test('over $5: no auto-approval, the owner gets Approve / Reject', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key' });
  const { s, photo } = await newTopup(e, [geminiOk({ ...reading, amount: 5.5 })], unreadRow(7));
  assert.equal(s.decisions.filter(d => d.action === 'approve').length, 0);
  assert.deepEqual(JSON.parse(photo.reply_markup).inline_keyboard[0].map(b => b.callback_data), ['ta:7', 'tr:7']);
});

test('website refuses the auto-approval (daily cap): the owner gets Approve / Reject', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key' });
  const { photo } = await newTopup(e, [geminiOk()], { ...unreadRow(8), refuseAuto: true });
  assert.doesNotMatch(photo.caption, /auto-approved/);
  assert.deepEqual(JSON.parse(photo.reply_markup).inline_keyboard[0].map(b => b.callback_data), ['ta:8', 'tr:8']);
  assert.ok(e.DB.db.prepare("SELECT 1 FROM audit_log WHERE event='TOPUP_AUTO_SKIPPED'").get());
});

test('payee not visible on the receipt: never auto-approved', async () => {
  const e = env({ BOT_LANGUAGE: 'en', GEMINI_API_KEY: 'g-key' });
  const { s } = await newTopup(e, [geminiOk({ ...reading, recipient_name: null })], unreadRow(9));
  assert.equal(s.decisions.filter(d => d.action === 'approve').length, 0);
});
