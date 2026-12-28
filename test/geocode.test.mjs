// Address extraction and the cached geocoding of events (no real network calls).
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractAddress, stripUnit, geocodeEvents } from '../src/lib/geocode.js';

describe('extractAddress', () => {
  const cases = [
    ['Good Girl Cafe & Bookstore, 2807 S Broadway, Englewood, CO 80113', '2807 S Broadway, Englewood, CO 80113'],
    ['Little Blue Pigeon \u2014 1413 Larimer St, Denver, CO 80202, USA', '1413 Larimer St, Denver, CO 80202'],
    ['1700 N Humboldt St \u2014 1700 North Humboldt Street, Denver, CO 80218', '1700 North Humboldt Street, Denver, CO 80218'],
    ['Books Are Awesome! 11211 S Dransfeldt Rd #101 Parker, CO 80134-9386', '11211 S Dransfeldt Rd Parker, CO 80134-9386'],
    ['Spicy Librarian \u2014 3040 Blake Street, #110, Denver, CO 80205', '3040 Blake Street, Denver, CO 80205'],
    ['Velvet Lasso \u2014 3254 Navajo St Suite 100, Denver, CO, 80211', '3254 Navajo St, Denver, CO, 80211'],
    ['Edgewater Books \u2014 5505 West 20th Avenue #Ste 144, Edgewater, CO 80214', '5505 West 20th Avenue, Edgewater, CO 80214'],
    ['Tropes Bookstore \u2014 3316 Tejon Street #unit 104, Denver, CO 80211', '3316 Tejon Street, Denver, CO 80211'],
    ['Novel Strand Brewing Company \u2014 305 1st ave, Denver, CO', '305 1st ave, Denver, CO'],
    ['Venue, 1200 17th St, Denver, CO 80202', '1200 17th St, Denver, CO 80202'],
  ];
  for (const [input, expected] of cases) {
    test(`extracts from: ${input.slice(0, 50)}`, () => assert.equal(extractAddress(input), expected));
  }

  test('returns null when there is no house number or no Colorado state/ZIP', () => {
    for (const s of [
      'Denver, CO',
      'Colorado Springs, CO',
      'Fort Collins Senior Center, Fort Collins, CO',
      'Richards-Hart Estate \u2014 West 28th Avenue, Wheat Ridge, CO 80214',
      'Offsite: See Event Location Map',
      'The Bookies',
      'Study Room 1 at Broomfield Library & Auditorium',
      '',
      undefined,
    ]) assert.equal(extractAddress(s), null, String(s));
  });
});

describe('stripUnit', () => {
  test('removes unit designators but not words that contain them', () => {
    assert.equal(stripUnit('3040 Blake St, #110, Denver'), '3040 Blake St, Denver');
    assert.equal(stripUnit('3 Community Park Rd, Broomfield, CO'), '3 Community Park Rd, Broomfield, CO');
    assert.equal(stripUnit('100 Main St Suite 5, Denver, CO'), '100 Main St, Denver, CO');
  });
});

describe('geocodeEvents', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const now = new Date('2026-12-20T12:00:00Z');
  const dir = () => mkdtempSync(join(tmpdir(), 'geo-'));
  const censusHit = (lat, lng) => async () => ({ ok: true, json: async () => ({ result: { addressMatches: [{ coordinates: { x: lng, y: lat }, matchedAddress: 'X' }] } }) });
  const ev = (location, extra = {}) => ({ title: 't', start: '2026-12-22T18:00:00', source: 's', location, ...extra });

  test('geocodes once per address, sets lat/lng/address, and writes the cache', async () => {
    let calls = 0;
    globalThis.fetch = async (...a) => { calls++; return censusHit(39.7, -104.9)(...a); };
    const cachePath = join(dir(), 'cache.json');
    const events = [ev('Shop \u2014 1 Main St, Denver, CO 80202'), ev('Shop \u2014 1 Main St, Denver, CO 80202'), ev('Denver, CO')];
    const s = await geocodeEvents(events, { cachePath, delayMs: 0, now });
    assert.equal(calls, 1);
    assert.deepEqual([events[0].lat, events[0].lng, events[1].lat], [39.7, -104.9, 39.7]);
    assert.equal(events[0].address, '1 Main St, Denver, CO 80202');
    assert.equal(events[0].placeVia, 'geocoded (census)');
    assert.equal(events[2].lat, undefined);
    assert.equal(s.placed, 2);
    assert.equal(s.skipped, 1);
    assert.ok(JSON.parse(readFileSync(cachePath, 'utf8'))['1 main st, denver, co 80202']);
  });

  test('a cached address makes no network call', async () => {
    const cachePath = join(dir(), 'cache.json');
    writeFileSync(cachePath, JSON.stringify({ '1 main st, denver, co 80202': { lat: 1.5, lng: -2.5, provider: 'census' } }));
    globalThis.fetch = async () => { throw new Error('network must not be used'); };
    const events = [ev('Shop, 1 Main St, Denver, CO 80202')];
    const s = await geocodeEvents(events, { cachePath, delayMs: 0, now });
    assert.deepEqual([events[0].lat, events[0].lng], [1.5, -2.5]);
    assert.equal(s.fromCache, 1);
  });

  test('a miss is cached and not retried within 14 days', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({ result: { addressMatches: [] } }) }; };
    const cachePath = join(dir(), 'cache.json');
    const first = [ev('Shop, 9 Nowhere Rd, Denver, CO 80202')];
    await geocodeEvents(first, { cachePath, delayMs: 0, now });
    const callsAfterFirst = calls;
    assert.equal(first[0].lat, undefined);
    await geocodeEvents([ev('Shop, 9 Nowhere Rd, Denver, CO 80202')], { cachePath, delayMs: 0, now: new Date('2026-12-25T00:00:00Z') });
    assert.equal(calls, callsAfterFirst);
  });

  test('a result outside Colorado is rejected', async () => {
    globalThis.fetch = censusHit(40.7, -74.0);
    const events = [ev('Shop, 1 Main St, Denver, CO 80202')];
    await geocodeEvents(events, { cachePath: join(dir(), 'c.json'), delayMs: 0, now });
    assert.equal(events[0].lat, undefined);
  });

  test('offline mode never touches the network and does not write a cache', async () => {
    globalThis.fetch = async () => { throw new Error('no network'); };
    const cachePath = join(dir(), 'cache.json');
    const events = [ev('Shop, 1 Main St, Denver, CO 80202')];
    const s = await geocodeEvents(events, { cachePath, offline: true, delayMs: 0, now });
    assert.equal(events[0].lat, undefined);
    assert.equal(s.failed, 1);
    assert.equal(existsSync(cachePath), false);
  });

  test('network errors are not cached, so the address is retried next run', async () => {
    globalThis.fetch = async () => { throw new Error('boom'); };
    const cachePath = join(dir(), 'cache.json');
    const events = [ev('Shop, 1 Main St, Denver, CO 80202')];
    const s = await geocodeEvents(events, { cachePath, delayMs: 0, now });
    assert.equal(s.failed, 1);
    assert.equal(existsSync(cachePath), false);
  });

  test('an override with coordinates is used as-is, with no network call or cache write', async () => {
    globalThis.fetch = async () => { throw new Error('network must not be used'); };
    const cachePath = join(dir(), 'cache.json');
    const events = [ev('Richards-Hart Estate \u2014 West 28th Avenue, Wheat Ridge, CO 80214')];
    const overrides = { 'richards-hart estate \u2014 west 28th avenue, wheat ridge, co 80214': { lat: 39.7565, lng: -105.05522, address: 'West 28th Avenue, Wheat Ridge, CO 80214' } };
    const s = await geocodeEvents(events, { cachePath, overrides, delayMs: 0, now });
    assert.deepEqual([events[0].lat, events[0].lng], [39.7565, -105.05522]);
    assert.equal(events[0].placeVia, 'override');
    assert.equal(events[0].address, 'West 28th Avenue, Wheat Ridge, CO 80214');
    assert.equal(s.overridden, 1);
    assert.equal(existsSync(cachePath), false);
  });

  test('overrides supply an address for a venue name with none; events with coordinates or online are skipped', async () => {
    globalThis.fetch = censusHit(39.69, -104.92);
    const events = [ev('The Bookies'), ev('Shop, 1 Main St, Denver, CO 80202', { lat: 5, lng: 6 }), ev('Shop, 1 Main St, Denver, CO 80202', { online: true })];
    await geocodeEvents(events, { cachePath: join(dir(), 'c.json'), overrides: { 'the bookies': '2085 S Holly St, Denver, CO 80222' }, delayMs: 0, now });
    assert.equal(events[0].lat, 39.69);
    assert.equal(events[0].address, '2085 S Holly St, Denver, CO 80222');
    assert.equal(events[1].lat, 5);
    assert.equal(events[2].lat, undefined);
  });
});
