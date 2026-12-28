// LibNet/Communico venue lookup: addLibNetDetails fills `location` from the
// calendar JSON endpoint, never overwrites one, and still returns seat counts.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addLibNetDetails, addLibNetSeats, libnetLocation } from '../src/lib/libnet.js';
import { resolveBranch } from '../src/lib/branches.js';

const now = new Date('2026-12-07T12:00:00-07:00');
const source = { url: 'https://boulderlibrary.libnet.info/feeds?data=x' };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const mockFetch = (list) => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => list });
};
const ev = (id, extra = {}) => ({ title: 't' + id, start: '2026-12-08T18:00:00', url: `https://calendar.boulderlibrary.org/event/${id}`, ...extra });

describe('libnetLocation', () => {
  test('uses location, falls back to library, trims and collapses spaces', () => {
    assert.equal(libnetLocation({ location: '  Main   Library ' }), 'Main Library');
    assert.equal(libnetLocation({ location: '', library: 'Reynolds Library' }), 'Reynolds Library');
    assert.equal(libnetLocation({}), undefined);
    assert.equal(libnetLocation({ location: '   ' }), undefined);
  });
});

describe('addLibNetDetails', () => {
  test('fills location by event id and counts it', async () => {
    mockFetch([
      { id: '1', location: 'Main Library', allow_reg: '0' },
      { id: '2', location: 'Virtual', allow_reg: '0' },
      { id: '3', location: 'Second Dawn Brewing', allow_reg: '0' },
    ]);
    const events = [ev(1), ev(2), ev(3), ev(4)];
    const r = await addLibNetDetails(events, source, { now });
    assert.deepEqual(events.map((e) => e.location), ['Main Library', 'Virtual', 'Second Dawn Brewing', undefined]);
    assert.equal(r.locations, 3);
  });

  test('never overwrites a location the event already has', async () => {
    mockFetch([{ id: '1', location: 'Main Library', allow_reg: '0' }]);
    const events = [ev(1, { location: 'Somewhere else' })];
    const r = await addLibNetDetails(events, source, { now });
    assert.equal(events[0].location, 'Somewhere else');
    assert.equal(r.locations, 0);
  });

  test('still reports seats alongside locations', async () => {
    mockFetch([{ id: '1', location: 'Reynolds Library', allow_reg: '1', third_party_reg: '0', max_attendee: '20', total_registrants: '4' }]);
    const events = [ev(1)];
    const r = await addLibNetDetails(events, source, { now });
    assert.equal(events[0].seatsRemaining, 16);
    assert.deepEqual(r, { seats: 1, locations: 1 });
  });

  test('addLibNetSeats keeps returning just the seat count', async () => {
    mockFetch([{ id: '1', location: 'Main Library', allow_reg: '1', third_party_reg: '0', max_attendee: '5', total_registrants: '1' }]);
    assert.equal(await addLibNetSeats([ev(1)], source, { now }), 1);
  });

  test('events with no id in the link are skipped without a request', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, json: async () => [] }; };
    const r = await addLibNetDetails([{ title: 'x', start: '2026-12-08T18:00:00', url: 'https://example.com/no-id' }], source, { now });
    assert.deepEqual(r, { seats: 0, locations: 0 });
    assert.equal(called, false);
  });
});

describe('LibNet venue names line up with the branch table', () => {
  const table = JSON.parse(readFileSync(new URL('../config/branches.json', import.meta.url), 'utf8'));
  // Venue names as the calendar endpoint returns them (measured Dec 2026).
  const seen = {
    'Boulder Public Library': ['Main Library', 'Meadows Library', 'Reynolds Library', 'NoBo Library', 'Gunbarrel Library', 'Main Library, Theater', 'NoBo Library, Makerspace STUDIO 24'],
    'Aurora Public Library': ["APL Tallyn's Reach Library", 'APL Central Library', 'APL Mission Viejo Library', 'APL Martin Luther King, Jr. Library', 'APL Hoffman Heights Library', 'Aurora History Museum'],
    'Douglas County Libraries': ['Castle Rock', 'Parker', 'Highlands Ranch', 'Lone Tree', 'Castle Pines', 'Roxborough'],
  };
  test('every branch name the endpoint returns resolves to a branch with coordinates', () => {
    for (const [sys, names] of Object.entries(seen)) {
      for (const n of names) {
        const r = resolveBranch(table, sys, n);
        assert.ok(r && r.kind === 'branch', `${sys}: "${n}" does not resolve`);
        assert.ok(r.branch.lat !== null && r.branch.lng !== null, `${sys}: "${n}" resolves to a branch without coordinates`);
      }
    }
  });
  test('"Virtual" resolves as online, not as a place', () => {
    for (const sys of Object.keys(seen)) assert.equal(resolveBranch(table, sys, 'Virtual')?.kind, 'virtual', sys);
  });
});
