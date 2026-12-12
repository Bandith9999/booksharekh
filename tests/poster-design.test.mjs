// Posters: the owner's topic, topic book search, and designs that change from poster to poster.
import test from 'node:test';
import assert from 'node:assert/strict';
import { drain, makeEnv, mockFetch, msg, routes, telegram } from './harness.mjs';
import { POSTER_DESIGN, pickDesign, topicKeywords } from '../src/marketing/poster.js';

const SITE = 'https://booksharekh.com';
const book = (id, title) => ({ id, title, author: 'A', cover_url: `${SITE}/covers/${id}.jpg` });

test('topic keywords: filler words dropped, plurals trimmed', () => {
  assert.deepEqual(topicKeywords('design about the 5 books of the parenting for parents'), ['parenting', 'parent']);
  assert.deepEqual(topicKeywords('poster'), []);
});

test('designs: valid, never the same palette as the last poster; the layout follows the content', () => {
  const last = { layout: 'showcase', palette: 'cream', decor: 'glow' };
  const d = pickDesign({ layout: 'showcase', palette: 'cream', decor: 'shelf' }, [last]);
  assert.equal(d.layout, 'showcase', 'a showcase may follow a showcase');
  assert.notEqual(d.palette, 'cream');
  for (const k of Object.keys(POSTER_DESIGN)) assert.ok(POSTER_DESIGN[k].includes(d[k]), k);
  assert.equal(pickDesign({ layout: 'nope', palette: 'x' }, [], { kind: 'website' }).layout, 'phone');
  assert.equal(pickDesign({ layout: 'nope' }, [], { kind: 'books' }).layout, 'showcase');
});

test('E-Library poster: soft palettes only, no text fields besides the heading', async () => {
  const { POSTER_SCHEMA, posterJob } = await import('../src/marketing/poster.js');
  assert.ok(!POSTER_DESIGN.palette.includes('night'), 'no dark palette: covers must be clearly visible');
  assert.ok(!('quote' in POSTER_SCHEMA.properties) && !('book_notes' in POSTER_SCHEMA.properties));
  assert.deepEqual(Object.keys(posterJob({ heading: 'x', covers: ['a'] })).sort(), ['covers', 'decor', 'heading', 'layout', 'logo_url', 'palette']);
});

test('no Khmer text on the poster image: a Khmer heading is dropped, an English one is kept', async () => {
  const { posterHeading } = await import('../src/marketing/poster.js');
  assert.equal(posterHeading('Your Library'), 'Your Library');
  assert.equal(posterHeading('បណ្ណាល័យក្នុងដៃអ្នក'), '');
  assert.equal(posterHeading('Books on ស្នេហា'), '', 'mixed text is dropped too');
});

test('no price talk outside website posters; the website comes up only 1 time in 10', async () => {
  const { POSTER_THEMES, posterFacts } = await import('../src/marketing/poster.js');
  assert.equal(POSTER_THEMES.filter(t => t.kind === 'website').length, 1);
  assert.ok(POSTER_THEMES.length >= 10);
  assert.doesNotMatch(posterFacts({ kind: 'books' }).join('\n'), /\$\d|KHQR/);
  assert.doesNotMatch(posterFacts({ topic: '3 books about love' }).join('\n'), /\$\d/);
  assert.match(posterFacts({ kind: 'website' }).join('\n'), /Each book costs only \$/);
  assert.match(posterFacts({ topic: 'why our website is cheap' }).join('\n'), /Each book costs only \$/);
});

test('book price: $0.50 sale until the end of 31 Dec 2026 in Phnom Penh, then $1.00 (same as the website)', async () => {
  const { priceFact, siteFacts } = await import('../src/marketing/promo.js');
  const at = iso => Date.parse(iso);
  assert.match(priceFact(at('2026-12-12T02:00:00Z')), /\$0\.50 .*until 31 December 2026 \(normally \$1\.00\)/);
  assert.match(priceFact(at('2026-12-31T16:59:59Z')), /\$0\.50/, '23:59:59 in Phnom Penh is still the sale');
  assert.equal(priceFact(at('2026-12-31T17:00:00Z')), 'Each book costs only $1.00.', 'midnight 1 Jan 2027 in Phnom Penh');
  assert.ok(siteFacts(at('2027-03-01T00:00:00Z')).includes('Each book costs only $1.00.'));
  assert.ok(!siteFacts(at('2027-03-01T00:00:00Z')).join('\n').includes('$0.50'));
});

test('/poster <topic>: the topic reaches the AI and the site is searched for matching books first', async () => {
  const e = makeEnv({ LARAVEL_API_URL: SITE, LARAVEL_API_TOKEN: 'bsk_ai_x' });
  const searched = [];
  mockFetch([routes.telegram,
    [/\/api\/ai\/books\/search/, url => { searched.push(new URL(url).searchParams.get('q')); return Response.json({ data: [book(9, 'Parenting with Love')] }); }],
    [/\/api\/ai\/(books\?|users\/activity)/, url => Response.json(url.includes('activity') ? { total_users: 5 } : { data: [book(1, 'Emma'), book(2, 'Dracula')] })]]);
  await telegram(e, msg('/marketing poster about 5 parenting books for parents'));
  const input = JSON.parse(e.DB.db.prepare("SELECT input FROM agent_tasks WHERE action='write_poster'").get().input);
  assert.equal(input.topic, '5 parenting books for parents');
  assert.ok(searched.includes('parenting'));
  assert.deepEqual(input.candidates.map(c => [c.id, c.kind]).slice(0, 2), [[9, 'match'], [1, 'popular']]);
  await drain(e);
  const art = JSON.parse(e.DB.db.prepare("SELECT content FROM task_artifacts WHERE kind='poster'").get().content);
  assert.equal(art.posters[0].topic, '5 parenting books for parents');
  assert.ok(POSTER_DESIGN.layout.includes(art.posters[0].design.layout));
});
