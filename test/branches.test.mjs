// Integrity checks for config/branches.json (the library branch table).
// Run with: npm test
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveBranch, placeEvents } from '../src/lib/branches.js';

const table = JSON.parse(readFileSync(new URL('../config/branches.json', import.meta.url), 'utf8'));
const sources = JSON.parse(readFileSync(new URL('../config/sources.json', import.meta.url), 'utf8'));
const sourceNames = new Set(sources.sources.map((s) => s.name));

describe('branches.json', () => {
  test('every system key is a source name in sources.json', () => {
    for (const sys of Object.keys(table.systems)) {
      assert.ok(sourceNames.has(sys), `unknown source: ${sys}`);
    }
  });

  test('each branch has a name and a street address', () => {
    for (const [sys, s] of Object.entries(table.systems)) {
      for (const b of s.branches || []) {
        assert.ok(b.name && b.name.trim(), `${sys}: branch without a name`);
        assert.ok(/\d/.test(b.address || ''), `${sys}/${b.name}: address needs a street number`);
      }
    }
  });

  test('lat and lng are both numbers or both null, and inside Colorado', () => {
    for (const [sys, s] of Object.entries(table.systems)) {
      for (const b of s.branches || []) {
        assert.equal(b.lat === null, b.lng === null, `${sys}/${b.name}: lat/lng must both be set or both null`);
        if (b.lat !== null) {
          assert.ok(b.lat > 36.9 && b.lat < 41.1, `${sys}/${b.name}: lat out of range`);
          assert.ok(b.lng > -109.1 && b.lng < -102, `${sys}/${b.name}: lng out of range`);
        }
      }
    }
  });

  test('an unmapped venue string is not already a branch name, alias, virtual or non-place name', () => {
    for (const [sys, s] of Object.entries(table.systems)) {
      const known = new Set(
        [...(s.branches || []).flatMap((b) => [b.name, ...(b.aliases || [])]), ...(s.virtualNames || []), ...(s.nonPlaceNames || [])]
          .map((n) => n.toLowerCase()),
      );
      for (const u of s.unmapped || []) {
        assert.ok(!known.has(u.name.toLowerCase()), `${sys}: "${u.name}" is listed as unmapped but is already mapped`);
        assert.ok(Number.isInteger(u.events) && u.events > 0, `${sys}: "${u.name}" needs an event count`);
      }
    }
  });

  test('a `contains` pattern belongs to only one branch within a system', () => {
    for (const [sys, s] of Object.entries(table.systems)) {
      const seen = new Map();
      for (const b of s.branches || []) {
        for (const p of b.contains || []) {
          assert.ok(typeof p === 'string' && p.trim(), `${sys}/${b.name}: empty contains pattern`);
          const key = p.toLowerCase();
          assert.ok(!seen.has(key) || seen.get(key) === b.name, `${sys}: pattern "${p}" is claimed by two branches`);
          seen.set(key, b.name);
        }
      }
    }
  });

  test('a name or alias maps to only one branch within a system', () => {
    for (const [sys, s] of Object.entries(table.systems)) {
      const seen = new Map();
      for (const b of s.branches || []) {
        for (const n of [b.name, ...(b.aliases || [])]) {
          const key = n.toLowerCase();
          assert.ok(!seen.has(key) || seen.get(key) === b.name, `${sys}: "${n}" is claimed by two branches`);
          seen.set(key, b.name);
        }
      }
    }
  });
});

describe('resolveBranch', () => {
  const at = (sys, venue) => resolveBranch(table, sys, venue);
  const name = (r) => r && r.branch && r.branch.name;

  test('exact name or alias wins', () => {
    assert.equal(name(at('Jefferson County Public Library', 'Columbine Library, W. Bowles Ave., Littleton')), 'Columbine Library');
    assert.equal(name(at('Aurora Public Library', "Tallyn's Reach Library")), "APL Tallyn's Reach Library");
  });

  test('is case-insensitive and tolerates curly quotes and extra spaces', () => {
    assert.equal(name(at('Aurora Public Library', "  apl   tallyn\u2019s reach library ")), "APL Tallyn's Reach Library");
  });

  test('Denver community rooms resolve to their branch by prefix', () => {
    assert.equal(name(at('Denver Public Library', 'Sam Gary Community Room')), 'Sam Gary Branch Library');
    assert.equal(name(at('Denver Public Library', 'Hadley Teen Space')), 'Hadley Branch Library');
    assert.equal(name(at('Denver Public Library', 'Virginia Village Mead Community Room')), 'Virginia Village Branch Library');
    assert.equal(name(at('Denver Public Library', 'Blair-Caldwell Links, Inc., Denver Chapter, Community Room')), 'Blair-Caldwell African American Research Library');
  });

  test('a string naming two venues resolves to the one that comes first', () => {
    assert.equal(name(at('Denver Public Library', 'Rodolfo "Corky" Gonzales Lena Archuleta Community Room')), 'Rodolfo "Corky" Gonzales Branch Library');
    assert.equal(name(at('Denver Public Library', 'Lena Archuleta Community Room')), 'Lena Archuleta Branch Library');
    assert.equal(name(at('Broomfield Library (Compass)', 'Broomfield Library & Auditorium, inventHQ Makerspace')), 'Broomfield Library & Auditorium');
  });

  test('Broomfield rooms resolve to the building; non-places are flagged, not placed', () => {
    assert.equal(name(at('Broomfield Library (Compass)', 'Study Room 1 at Broomfield Library & Auditorium')), 'Broomfield Library & Auditorium');
    assert.equal(name(at('Broomfield Library (Compass)', 'inventHQ Makerspace at inventHQ Makerspace')), 'inventHQ Makerspace');
    assert.equal(at('Broomfield Library (Compass)', 'Auditorium Rental Calendar').kind, 'nonPlace');
  });

  test('virtual venues are flagged as virtual', () => {
    assert.equal(at('High Plains Library District', 'Online').kind, 'virtual');
    assert.equal(at('Boulder Public Library', 'Virtual').kind, 'virtual');
  });

  test('Gilpin strings, including the zoom variant, resolve to the one building', () => {
    assert.equal(name(at('Gilpin County Library', 'Library Meeting Room, Hwy 119, Colorado 80422, USA')), 'Gilpin County Public Library');
    assert.equal(name(at('Gilpin County Library', 'Library Meeting Room, Hwy 119, Colorado 80422, USA, https://zoom.us/meeting/register/x#/registration')), 'Gilpin County Public Library');
  });

  test('unknown venues, unknown systems and empty input resolve to null', () => {
    assert.equal(at('Denver Public Library', 'Large Computer Classroom'), null);
    assert.equal(at('Nope Library', 'Sam Gary Community Room'), null);
    assert.equal(at('Denver Public Library', ''), null);
  });
});

describe('placeEvents', () => {
  const mk = (source, location, extra = {}) => ({ title: 't', start: '2026-12-08T18:00:00', source, location, ...extra });

  test('adds venue, address and coordinates to a library event', () => {
    const evs = [mk('Aurora Public Library', 'APL Central Library')];
    const s = placeEvents(evs, table);
    assert.equal(evs[0].venue, 'APL Central Library');
    assert.match(evs[0].address, /14949 East Alameda/);
    assert.equal(typeof evs[0].lat, 'number');
    assert.equal(typeof evs[0].lng, 'number');
    assert.equal(evs[0].placeVia, 'branch table');
    assert.equal(s.placed, 1);
  });

  test('a virtual venue sets online and no coordinates', () => {
    const evs = [mk('Boulder Public Library', 'Virtual')];
    const s = placeEvents(evs, table);
    assert.equal(evs[0].online, true);
    assert.equal(evs[0].lat, undefined);
    assert.equal(s.online, 1);
  });

  test('an unknown venue, a missing location and a non-table source are left alone', () => {
    const evs = [
      mk('Aurora Public Library', 'Second Dawn Brewing'),
      mk('Aurora Public Library', undefined),
      mk('Slowpoke Books', 'Slowpoke Books, 2383 South Downing Street, Denver, CO 80210'),
    ];
    const s = placeEvents(evs, table);
    for (const e of evs) {
      assert.equal(e.lat, undefined);
      assert.equal(e.venue, undefined);
    }
    assert.deepEqual(s, { placed: 0, online: 0, unplaced: 1, noLocation: 1 });
  });

  test('never overwrites coordinates an event already has', () => {
    const evs = [mk('Aurora Public Library', 'APL Central Library', { lat: 1, lng: 2 })];
    placeEvents(evs, table);
    assert.equal(evs[0].lat, 1);
    assert.equal(evs[0].venue, undefined);
  });

  test('a non-place venue sets nothing', () => {
    const evs = [mk('Broomfield Library (Compass)', 'Auditorium Rental Calendar')];
    placeEvents(evs, table);
    assert.equal(evs[0].lat, undefined);
    assert.equal(evs[0].online, undefined);
  });
});
