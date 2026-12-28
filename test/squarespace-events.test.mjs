// Squarespace Events calendar: reading each event page's body for a full description.
// No real network calls.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromSquarespaceEvents, addBodies } from '../src/lib/extract/squarespace-events.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// What a real event's body looks like: styling <script>/<style> blocks around the text.
const BODY =
  '<div class="sqs-layout"><div class="sqs-block-html">' +
  '<script type="application/json" data-sqsp-text-block-highlight-attributes>[ {"shape":"underline","id":"9c11"} ]</script>' +
  '<div class="sqs-html-content"><p>January&#39;s book is <a href="x"><strong>Orange World by Karen Russell</strong></a></p>' +
  '<p>WHAT TO KNOW:</p><ul><li><p>Buy the book from us before the event date and get 10% off</p></li>' +
  '<li><p>We&#39;ll have snacks, BYO (non-alcoholic) drink!</p></li></ul></div>' +
  '<style id="container-styles">#block-1 .sqs-html-content { --pad: 6%; }</style></div></div>';

const monthItems = [
  { title: 'The Weird Book Club', fullUrl: '/calendar/weird', excerpt: '', structuredContent: { startDate: Date.parse('2027-01-12T18:00:00-07:00'), endDate: Date.parse('2027-01-12T20:00:00-07:00') } },
  { title: 'Cozy Hours', fullUrl: '/calendar/cozy', excerpt: '<p>Just excerpt text</p>', structuredContent: { startDate: Date.parse('2027-01-14T10:00:00-07:00'), endDate: Date.parse('2027-01-14T12:00:00-07:00') } },
];

function mockSite(pages) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/api/open/GetItemsByMonth')) {
      const month = new URL(u).searchParams.get('month');
      return { ok: true, status: 200, url: u, text: async () => JSON.stringify(month === '01-2027' ? monthItems : []) };
    }
    const path = new URL(u).pathname;
    if (pages[path] === 404) return { ok: false, status: 404, url: u, text: async () => 'not found' };
    if (pages[path] === 'boom') throw new Error('network down');
    return { ok: true, status: 200, url: u, text: async () => JSON.stringify({ item: { body: pages[path] ?? '' } }) };
  };
  return calls;
}

const now = new Date('2026-12-28T12:00:00');
const src = (search = {}) => ({ name: 'Slowpoke Books', url: 'https://shop.example/calendar', search: { collectionId: 'a'.repeat(24), months: 2, ...search } });

describe('squarespace bodies', () => {
  test('without the option, no event pages are fetched and the excerpt is the description', async () => {
    const calls = mockSite({ '/calendar/weird': BODY });
    const evs = await extractFromSquarespaceEvents(src(), { now });
    assert.equal(evs.length, 2);
    assert.ok(!calls.some((c) => c.includes('format=json')));
    assert.equal(evs.find((e) => e.title === 'Cozy Hours').description, 'Just excerpt text');
    assert.equal(evs.find((e) => e.title === 'The Weird Book Club').description, undefined);
  });

  test('bodies:true fills the description from the page body, without styling data', async () => {
    mockSite({ '/calendar/weird': BODY, '/calendar/cozy': '<p>Longer cozy hours text</p>' });
    const evs = await extractFromSquarespaceEvents(src({ bodies: true }), { now, delayMs: 0 });
    const d = evs.find((e) => e.title === 'The Weird Book Club').description;
    assert.equal(d, "January's book is Orange World by Karen Russell WHAT TO KNOW: Buy the book from us before the event date and get 10% off We'll have snacks, BYO (non-alcoholic) drink!");
    assert.ok(!/shape|underline|container-styles|--pad/.test(d), 'no styling data in the description');
    assert.equal(evs.find((e) => e.title === 'Cozy Hours').description, 'Longer cozy hours text'); // the body wins over the excerpt
  });

  test('a page that 404s, throws, or has an empty body keeps the excerpt', async () => {
    mockSite({ '/calendar/weird': 404, '/calendar/cozy': '' });
    const evs = await extractFromSquarespaceEvents(src({ bodies: true }), { now, delayMs: 0 });
    assert.equal(evs.find((e) => e.title === 'Cozy Hours').description, 'Just excerpt text');
    assert.equal(evs.find((e) => e.title === 'The Weird Book Club').description, undefined);
    mockSite({ '/calendar/weird': 'boom', '/calendar/cozy': 'boom' });
    const evs2 = await extractFromSquarespaceEvents(src({ bodies: true }), { now, delayMs: 0 });
    assert.equal(evs2.length, 2); // an unreadable page never drops the event
  });

  test('addBodies returns how many descriptions it filled and truncates very long ones', async () => {
    const long = `<p>${'word '.repeat(1000)}</p>`;
    const events = [{ url: 'https://shop.example/calendar/a' }, { url: 'https://shop.example/calendar/b' }];
    const n = await addBodies(events, {
      delayMs: 0,
      fetchPage: async (u) => ({ status: 200, html: JSON.stringify({ item: { body: u.includes('/a') ? long : '' } }) }),
    });
    assert.equal(n, 1);
    assert.ok(events[0].description.length <= 2001);
    assert.ok(events[0].description.endsWith('\u2026'));
    assert.equal(events[1].description, undefined);
  });
});
