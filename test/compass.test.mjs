// Compass (Broomfield) list parsing: the "In the Community" off-site placeholder must not
// become the event's location, but real rooms must be kept.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromCompass } from '../src/lib/extract/compass.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const card = (slug, title, location) => `
<article class="lc-event event-card">
  <h2><a href="/event/${slug}" aria-label="${title} on Monday, January 11, 2027 @ 6:00pm - ${location}">${title}</a></h2>
  <div class="lc-list-event-date">Monday, January 11, 2027 at 6:00pm</div></div>
  <div class="lc-list-event-location">${location}</div>
  <div class="lc-list-event-program-type-label">Program Type:</div>Community Event</div>
</article>`;

function mockList(cards) {
  globalThis.fetch = async (url) => {
    const page = Number(new URL(url).searchParams.get('page') || 0);
    return { ok: true, status: 200, text: async () => (page === 0 ? cards.join('\n') : '') };
  };
}

describe('extractFromCompass locations', () => {
  const source = { name: 'Broomfield Library (Compass)', url: 'https://compass.broomfield.org/events/list', search: { pages: 2 } };

  test('the off-site placeholder is dropped so the page venue can be filled in', async () => {
    mockList([card('obob-65301', 'One Book One Broomfield 2027 Title Reveal Party', 'In the Community at In the Community')]);
    const evs = await extractFromCompass(source, {});
    assert.equal(evs.length, 1);
    assert.equal(evs[0].location, undefined);
    assert.equal(evs[0].url, 'https://compass.broomfield.org/event/obob-65301');
  });

  test('a real room is kept as the location', async () => {
    mockList([card('study-1', 'Quiet Study', 'Study Room 1 at Broomfield Library & Auditorium')]);
    const evs = await extractFromCompass(source, {});
    assert.equal(evs[0].location, 'Study Room 1 at Broomfield Library & Auditorium');
  });

  test('only a leading "In the Community" is treated as the placeholder', async () => {
    mockList([card('x', 'Event', 'The Garage, In the Community Center')]);
    const evs = await extractFromCompass(source, {});
    assert.equal(evs[0].location, 'The Garage, In the Community Center');
  });
});
