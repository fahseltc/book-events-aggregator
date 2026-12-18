// Building a Drupal event-list source's events from saved browser pages (HAR import).
// The fixtures are tiny hand-made pages in the same markup the real sites use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractFromDrupalEventListHar } from '../src/lib/extract/drupal-event-list.js';
import { readHarPages } from '../src/lib/har.js';

const SOURCE = { name: 'Test Books', url: 'https://books.example.com/events' };

// One list-view event card, as the site renders it.
const listCard = (id, slug, title, date, time, body) => `
<article id="event-${id}" class="event-list">
  <div class="event-list__details">
    <h3 class="event-list__title"><a href="/event/${slug}" hreflang="en">${title}</a></h3>
    <div class="event-list__body">${body}</div>
    <div class="event-list__details--item"><span class="event-list__details--label">Date: </span> ${date} </div>
    <div class="event-list__details--item"><span class="event-list__details--label">Time: </span> ${time} </div>
    <div class="event-details__location--location"><span>Place:</span> <address>Test Books 1 Main St Town, CO 80000</address></div>
    <div class="event-list__links"></div>
  </div>
</article>`;

// A FullCalendar page: the month's events live in a JSON string in the settings block.
const calendarPage = (events) => {
  const options = JSON.stringify({ events });
  const settings = JSON.stringify({ fullCalendarView: [{ calendar_options: options }] });
  return `<html><body><script type="application/json" data-drupal-selector="drupal-settings-json">${settings}</script></body></html>`;
};
const calEvent = (url, name, start, end, place) => ({
  url,
  start,
  end,
  allDay: false,
  des: '',
  title: `<span>${name}</span><template><article><h2>${name}</h2><dl>Date: x Time: y Place: ${place}</dl></article></template>`,
});

test('list pages: reads title, time, place and blurb', () => {
  const html = listCard(1, '2027-02-03/poetry-night', 'Poetry Night', 'Wed, 2/3/2027', '7:00pm - 8:30pm', 'Open mic.');
  const [ev] = extractFromDrupalEventListHar(SOURCE, [{ url: 'https://books.example.com/events/2027/02', html }]);
  assert.equal(ev.title, 'Poetry Night');
  assert.equal(ev.start, '2027-02-03T19:00:00');
  assert.equal(ev.end, '2027-02-03T20:30:00');
  assert.equal(ev.description, 'Open mic.');
  assert.match(ev.location, /Test Books 1 Main St/);
  assert.equal(ev.url, 'https://books.example.com/event/2027-02-03/poetry-night');
});

test('calendar pages: reads events from the embedded JSON, in the venue\'s local time', () => {
  const html = calendarPage([calEvent('/event/2027-01-11/release-party', 'Release Party', '2027-01-11T21:00:00-07:00', '2027-01-11T23:00:00-07:00', 'Test Books 1 Main St Town, CO 80000')]);
  const [ev] = extractFromDrupalEventListHar(SOURCE, [{ url: 'https://books.example.com/events/calendar/2027/01', html }]);
  assert.equal(ev.title, 'Release Party');
  assert.equal(ev.start, '2027-01-11T21:00:00', 'offset is dropped, wall-clock kept');
  assert.equal(ev.end, '2027-01-11T23:00:00');
  assert.equal(ev.location, 'Test Books 1 Main St Town, CO 80000');
  assert.equal(ev.url, 'https://books.example.com/event/2027-01-11/release-party');
});

test('an event on both a list page and a calendar page is kept once, with the richer list data', () => {
  const list = listCard(2, '2027-01-11/release-party', 'Release Party', 'Mon, 1/11/2027', '9:00pm - 11:00pm', 'Come dressed up.');
  const cal = calendarPage([calEvent('/event/2027-01-11/release-party', 'Release Party', '2027-01-11T21:00:00-07:00', '2027-01-11T23:00:00-07:00', 'Test Books')]);
  const events = extractFromDrupalEventListHar(SOURCE, [
    { url: 'https://books.example.com/events/calendar/2027/01', html: cal },
    { url: 'https://books.example.com/events/2027/01', html: list },
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].description, 'Come dressed up.');
});

test('pages from other sites in the same capture are ignored; cancelled events are skipped', () => {
  const mine = calendarPage([
    calEvent('/event/2027-03-01/real', 'Real Event', '2027-03-01T18:00:00-07:00', null, 'Here'),
    calEvent('/event/2027-03-02/nope', 'Cancelled: Old Event', '2027-03-02T18:00:00-07:00', null, 'Here'),
  ]);
  const other = calendarPage([calEvent('/event/2027-03-03/x', 'Other Site Event', '2027-03-03T18:00:00-07:00', null, 'Elsewhere')]);
  const events = extractFromDrupalEventListHar(SOURCE, [
    { url: 'https://books.example.com/events/calendar/2027/03', html: mine },
    { url: 'https://other.example.org/events/calendar/2027/03', html: other },
  ]);
  assert.deepEqual(events.map((e) => e.title), ['Real Event']);
});

test('readHarPages keeps successful HTML bodies, decodes base64, skips the rest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'har-'));
  try {
    const entry = (url, status, mimeType, text, encoding) => ({
      request: { url },
      response: { status, content: { mimeType, text, ...(encoding ? { encoding } : {}) } },
    });
    const har = { log: { entries: [
      entry('https://a.test/page', 200, 'text/html; charset=utf-8', '<p>plain</p>'),
      entry('https://a.test/b64', 200, 'text/html', Buffer.from('<p>encoded</p>').toString('base64'), 'base64'),
      entry('https://a.test/blocked', 403, 'text/html', '<title>Just a moment...</title>'),
      entry('https://a.test/data.json', 200, 'application/json', '{}'),
      entry('https://a.test/empty', 200, 'text/html', ''),
    ] } };
    const file = join(dir, 'x.har');
    await writeFile(file, JSON.stringify(har));
    const pages = await readHarPages(file);
    assert.deepEqual(pages, [
      { url: 'https://a.test/page', html: '<p>plain</p>' },
      { url: 'https://a.test/b64', html: '<p>encoded</p>' },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
