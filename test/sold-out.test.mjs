// soldOut / seatsRemaining: per-source parsing -> raw event -> normalized event.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromJsonLd } from '../src/lib/extract/jsonld.js';
import { extractFromRss } from '../src/lib/extract/rss.js';
import { extractFromBiblioCommonsRss } from '../src/lib/extract/bibliocommons.js';
import { addLibNetSeats, seatsRemaining as libnetSeats } from '../src/lib/libnet.js';
import { normalizeEvents } from '../src/lib/normalize.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const mockFetch = (body) => {
  globalThis.fetch = async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
};

const now = new Date('2026-12-01T12:00:00Z');

function page(offers, name = 'DBS Winter Gathering') {
  const node = {
    '@context': 'https://schema.org',
    '@type': 'SocialEvent',
    name,
    startDate: '2026-12-07T18:00:00-07:00',
    url: 'https://www.eventbrite.com/e/dbs-winter-gathering-tickets-2004620462767',
  };
  if (offers !== undefined) node.offers = offers;
  return `<script type="application/ld+json">${JSON.stringify(node)}</script>`;
}

const soldOutOf = (offers) => extractFromJsonLd(page(offers), { sourceName: 'Test' })[0].soldOut;

describe('jsonld soldOut', () => {
  test('Eventbrite bare "SoldOut" offer -> true', () => {
    // Shape copied from the live sold-out Eventbrite page.
    assert.equal(soldOutOf([{ '@type': 'AggregateOffer', availability: 'SoldOut', priceCurrency: 'USD' }]), true);
  });
  test('schema.org URL form -> true', () => {
    assert.equal(soldOutOf({ availability: 'https://schema.org/SoldOut' }), true);
  });
  test('any tier still on sale -> false', () => {
    assert.equal(soldOutOf([{ availability: 'SoldOut' }, { availability: 'http://schema.org/InStock' }]), false);
  });
  test('no offers or no availability -> undefined', () => {
    assert.equal(soldOutOf(undefined), undefined);
    assert.equal(soldOutOf({ price: '10' }), undefined);
  });
});

describe('normalize soldOut', () => {
  test('passes booleans through, defaults to null', () => {
    const [a, b] = normalizeEvents(
      [
        { title: 'Sold Out Thing', start: '2026-12-07T18:00', soldOut: true, extractor: 'jsonld' },
        { title: 'Other Thing', start: '2026-12-08T18:00', extractor: 'heuristic' },
      ],
      { now },
    );
    assert.equal(a.soldOut, true);
    assert.equal(b.soldOut, null);
  });
  test('dedupe keeps a known status from the dropped duplicate', () => {
    const [ev] = normalizeEvents(
      [
        // Richer (jsonld + description + location) but no ticket status.
        { title: 'Winter Gathering', start: '2026-12-07T18:00', description: 'd', location: 'l', extractor: 'jsonld' },
        { title: 'Winter Gathering', start: '2026-12-07T18:00', soldOut: true, extractor: 'heuristic' },
      ],
      { now },
    );
    assert.equal(ev.extractor, 'jsonld');
    assert.equal(ev.soldOut, true);
  });
});

const libcalItem = (reg, seats, attending) => `<item><title>BYOB Book Club</title>
<link>https://highplains.libcal.com/event/15444466</link>
<pubDate>Mon, 07 Dec 2026 18:00:00 -0700</pubDate>
<libcal:registrations>${reg}</libcal:registrations><libcal:seats>${seats}</libcal:seats>
<libcal:attending>${attending}</libcal:attending><libcal:waitlist>true</libcal:waitlist></item>`;

describe('LibCal RSS seatsRemaining', () => {
  const one = (xml) => extractFromRss(`<rss><channel>${xml}</channel></rss>`, { sourceName: 'T' })[0];
  test('seats - attending (page said "9 seats available")', () => {
    assert.equal(one(libcalItem('true', 10, 1)).seatsRemaining, 9);
  });
  test('full -> 0', () => assert.equal(one(libcalItem('true', 12, 12)).seatsRemaining, 0));
  test('no registration -> undefined', () => assert.equal(one(libcalItem('false', 0, 0)).seatsRemaining, undefined));
});

describe('BiblioCommons RSS registration_info', () => {
  const item = (info) => `<item><title><![CDATA[Kid Chefs]]></title><link>https://x.bibliocommons.com/events/1</link>
<bc:start_date_local>2026-12-10T16:00</bc:start_date_local><bc:is_cancelled>false</bc:is_cancelled>
<bc:registration_info>${info}</bc:registration_info></item>`;
  const run = async (info) => {
    mockFetch(`<rss>${item(info)}</rss>`);
    return (await extractFromBiblioCommonsRss({ name: 'T', url: 'https://gw/rss/events', search: { pages: 1 } }))[0];
  };
  test('required + full', async () => {
    const e = await run('<bc:is_required>true</bc:is_required><bc:is_full>true</bc:is_full><bc:capacity>10</bc:capacity><bc:number_registered>10</bc:number_registered>');
    assert.equal(e.soldOut, true);
    assert.equal(e.seatsRemaining, 0);
  });
  test('required, open; number_registered omitted means 0', async () => {
    const e = await run('<bc:is_required>true</bc:is_required><bc:is_full>false</bc:is_full><bc:capacity>38</bc:capacity>');
    assert.equal(e.soldOut, false);
    assert.equal(e.seatsRemaining, 38);
  });
  test('not required: room capacity is not a sign-up limit', async () => {
    const e = await run('<bc:is_required>false</bc:is_required><bc:is_full>false</bc:is_full><bc:capacity>36</bc:capacity>');
    assert.equal(e.soldOut, undefined);
    assert.equal(e.seatsRemaining, undefined);
  });
});

describe('LibNet seats', () => {
  test('max_attendee - total_registrants (page said "16 Seats Remaining")', () => {
    assert.equal(libnetSeats({ allow_reg: '1', third_party_reg: '0', max_attendee: '20', total_registrants: '4' }), 16);
  });
  test('over-registered clamps to 0', () => {
    assert.equal(libnetSeats({ allow_reg: '1', third_party_reg: '0', max_attendee: '12', total_registrants: '13' }), 0);
  });
  test('no registration / third-party / no limit -> null', () => {
    assert.equal(libnetSeats({ allow_reg: '0', max_attendee: '20', total_registrants: '0' }), null);
    assert.equal(libnetSeats({ allow_reg: '1', third_party_reg: '1', max_attendee: '20', total_registrants: '0' }), null);
    assert.equal(libnetSeats({ allow_reg: '1', third_party_reg: '0', max_attendee: '0', total_registrants: '0' }), null);
  });
  test('attaches by event id from the RSS link', async () => {
    mockFetch([
      { id: '17460865', allow_reg: '1', third_party_reg: '0', max_attendee: '20', total_registrants: '4' },
      { id: '999', allow_reg: '1', third_party_reg: '0', max_attendee: '5', total_registrants: '5' },
    ]);
    const events = [
      { title: 'Banned Books Club', start: '2026-12-07T18:00:00', url: 'https://calendar.boulderlibrary.org/event/17460865' },
      { title: 'Other', start: '2026-12-08T18:00:00', url: 'https://calendar.boulderlibrary.org/event/123' },
    ];
    const n = await addLibNetSeats(events, { url: 'https://boulderlibrary.libnet.info/feeds?data=x' }, { now });
    assert.equal(n, 1);
    assert.equal(events[0].seatsRemaining, 16);
    assert.equal(events[1].seatsRemaining, undefined);
  });
});

describe('normalize seatsRemaining', () => {
  test('a count implies soldOut; explicit flag wins; default null', () => {
    const evs = normalizeEvents(
      [
        { title: 'A', start: '2026-12-07T10:00', seatsRemaining: 0, extractor: 'rss' },
        { title: 'B', start: '2026-12-07T11:00', seatsRemaining: 9, extractor: 'rss' },
        { title: 'C', start: '2026-12-07T12:00', seatsRemaining: 3, soldOut: true, extractor: 'luma' },
        { title: 'D', start: '2026-12-07T13:00', extractor: 'rss' },
      ],
      { now },
    );
    const by = Object.fromEntries(evs.map((e) => [e.title, [e.soldOut, e.seatsRemaining]]));
    assert.deepEqual(by, { A: [true, 0], B: [false, 9], C: [true, 3], D: [null, null] });
  });
});
