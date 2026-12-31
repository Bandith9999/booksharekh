// The website's Add Book asks the Worker for a new book's genres, series and publisher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import worker from '../src/index.js';
import { makeEnv, mockFetch } from './harness.mjs';

const TOKEN = 'bsk_ai_x';
const env = (more = {}) => makeEnv({ LARAVEL_API_URL: 'https://booksharekh.com', LARAVEL_API_TOKEN: TOKEN, GEMINI_API_KEY: 'g-key', ANTHROPIC_API_KEY: 'a-key', AI_PAID_ENABLED: 'true', ...more });
const BOOK = { title: 'Twisted Games', author: 'Ana Huang', genres: ['Romance', 'Fantasy', 'Fiction', 'Non-Fiction'], catalogue: { publishers: ['Bloom Books'], subjects: ['Fiction, romance, contemporary'] } };
const ANSWER = { genres: ['Romance', 'Fiction', 'Not In The List'], series: 'Twisted', series_number: 2, publisher: 'Bloom Books' };
const gemini = (answer = ANSWER) => [/generativelanguage/, () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] }, finishReason: 'STOP' }] })];
const claude = (answer = ANSWER) => [/api\.anthropic\.com/, () => Response.json({ model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] })];

function ask(e, { data = BOOK, time = Math.floor(Date.now() / 1000), token = TOKEN, sent } = {}) {
  const body = JSON.stringify(data);
  // Exactly what the website does: HMAC with the stored SHA-256 hash of the token.
  const signature = createHmac('sha256', createHash('sha256').update(token).digest('hex')).update(`${time}.${body}`).digest('hex');
  return worker.fetch(new Request('https://w.example/hooks/book', { method: 'POST', headers: { 'X-Time': String(time), 'X-Signature': signature }, body: sent ?? body }), e, {});
}

test('answers with genres from the list, the series and the publisher', async () => {
  const calls = mockFetch([gemini()]);
  const res = await ask(env());
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).book, { genres: ['Romance', 'Fiction'], series: 'Twisted', series_number: 2, publisher: 'Bloom Books', by: 'google' });
  assert.equal(calls.length, 1);
  assert.match(calls[0].body.contents[0].parts[0].text, /Bloom Books/, 'the AI gets the catalogue record');
});

test('refuses requests the website did not sign, without asking an AI', async () => {
  const calls = mockFetch([gemini()]);
  const e = env();
  assert.equal((await ask(e, { token: 'bsk_ai_other' })).status, 401);
  assert.equal((await ask(e, { time: Math.floor(Date.now() / 1000) - 3600 })).status, 401, 'an old request cannot be repeated');
  assert.equal((await ask(e, { sent: JSON.stringify({ ...BOOK, title: 'Changed' }) })).status, 401);
  assert.equal((await worker.fetch(new Request('https://w.example/hooks/book', { method: 'POST', body: '{}' }), e, {})).status, 401);
  assert.equal((await ask(env({ LARAVEL_API_TOKEN: '' }), { token: '' })).status, 401);
  assert.equal(calls.length, 0);
});

test('Claude takes over when Gemini is at its limit, and Gemini then rests', async () => {
  const e = env();
  const calls = mockFetch([[/generativelanguage/, () => Response.json({ error: { code: 429, message: 'per day' } }, { status: 429 })], claude()]);
  assert.equal((await (await ask(e)).json()).book.by, 'anthropic');
  assert.equal((await (await ask(e)).json()).book.by, 'anthropic');
  assert.equal(calls.filter(c => /generativelanguage/.test(c.url)).length, 1);
});

test('no AI, a standalone book and the daily limit', async () => {
  mockFetch([]);
  assert.equal((await ask(env({ GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '' }))).status, 503);
  const e = env({ AI_BOOK_DAILY_MAX: '2' });
  mockFetch([gemini({ genres: ['Romance'], series: null, series_number: 3, publisher: null })]);
  assert.deepEqual((await (await ask(e)).json()).book, { genres: ['Romance'], series: null, series_number: null, publisher: null, by: 'google' });
  assert.equal((await ask(e)).status, 200);
  assert.equal((await ask(e)).status, 429);
  assert.equal((await ask(env(), { data: { title: 1 } })).status, 400);
});
