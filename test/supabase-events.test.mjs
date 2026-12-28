// Supabase-table events (FoCo Reading Club): the site's recurrence-rule grammar, the
// row -> event mapping, and finding the public key in the site's own scripts.
// No real network calls.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseCalendarRule, expandCalendarRule, nthWeekdayOfMonth, dateText } from '../src/lib/recurrence.js';
import { extractFromSupabaseEvents, rowToEvents, parseClock, formatTitle, discoverSupabase } from '../src/lib/extract/supabase-events.js';

// A Monday. "Today" for every expansion below, so the dates are fixed.
const now = new Date('2026-12-28T12:00:00');
const dates = (rule, opts = {}) => expandCalendarRule(rule, { now, monthsAhead: 6, ...opts }).map(dateText);

describe('nthWeekdayOfMonth: last weekday', () => {
  test('n = -1 gives the last such weekday of the month', () => {
    assert.equal(dateText(nthWeekdayOfMonth(2027, 0, -1, 6)), '2027-01-30'); // last Saturday of Jan 2027
    assert.equal(dateText(nthWeekdayOfMonth(2027, 1, -1, 6)), '2027-02-27');
    assert.equal(dateText(nthWeekdayOfMonth(2026, 11, -1, 3)), '2026-12-30'); // last Wednesday of Dec 2026
  });
  test('n = 1..4 still behave as before', () => {
    assert.equal(dateText(nthWeekdayOfMonth(2027, 0, 1, 3)), '2027-01-06');
    assert.equal(nthWeekdayOfMonth(2027, 1, 5, 2), null); // no 5th Tuesday in Feb 2027
  });
});

describe('parseCalendarRule', () => {
  test('short names', () => {
    assert.deepEqual(parseCalendarRule('LAST_SATURDAY').weekdays, [6]);
    assert.equal(parseCalendarRule('LAST_SATURDAY').nth, -1);
    assert.equal(parseCalendarRule('FIRST_WEDNESDAY').nth, 1);
    assert.equal(parseCalendarRule('MONTHLY:2:0').freq, 'MONTHLY');
    assert.equal(parseCalendarRule('WEEKLY:2:3:2027-01-06').anchor, '2027-01-06');
  });
  test('the RRULE-style form the site stores', () => {
    const r = parseCalendarRule('FREQ=MONTHLY;INTERVAL=1;BYDAY=0;NTH=2;ANCHOR=2026-12-13');
    assert.deepEqual([r.freq, r.interval, r.weekdays, r.nth, r.anchor], ['MONTHLY', 1, [0], 2, '2026-12-13']);
  });
  test('unsupported or malformed rules are null, never guessed', () => {
    for (const bad of ['FREQ=DAILY', 'FREQ=MONTHLY;BYDAY=1;NTH=5', 'FREQ=MONTHLY;BYDAY=1,2;NTH=1', 'FREQ=WEEKLY', 'FREQ=MONTHLY;BYMONTHDAY=40', 'garbage', 'MONTHLY:9:2', '', null, undefined]) {
      assert.equal(parseCalendarRule(bad), null, String(bad));
    }
  });
});

describe('expandCalendarRule', () => {
  test('matches the dates the live site showed (Dec 2026 crawl)', () => {
    assert.deepEqual(dates('LAST_SATURDAY').slice(0, 2), ['2027-01-30', '2027-02-27']);
    assert.deepEqual(dates('FIRST_WEDNESDAY').slice(0, 2), ['2027-01-06', '2027-02-03']);
    assert.deepEqual(dates('FREQ=MONTHLY;INTERVAL=1;BYDAY=0;NTH=2;ANCHOR=2026-12-13').slice(0, 2), ['2027-01-10', '2027-02-14']);
  });
  test('past occurrences are not returned', () => {
    // the last Saturday of December 2026 was the 26th, before "today"
    assert.ok(!dates('LAST_SATURDAY').includes('2026-12-26'));
  });
  test('INTERVAL skips months, counted from the anchor', () => {
    assert.deepEqual(dates('FREQ=MONTHLY;INTERVAL=2;BYDAY=0;NTH=2;ANCHOR=2026-12-13'), ['2027-02-14', '2027-04-11', '2027-06-13']);
  });
  test('weekly with an interval and an anchor', () => {
    assert.deepEqual(dates('FREQ=WEEKLY;INTERVAL=2;BYDAY=3;ANCHOR=2027-01-06').slice(0, 3), ['2027-01-06', '2027-01-20', '2027-02-03']);
    assert.deepEqual(dates('WEEKLY:2:3:2027-01-06').slice(0, 2), ['2027-01-06', '2027-01-20']);
  });
  test('COUNT and UNTIL stop the series', () => {
    assert.deepEqual(dates('FREQ=MONTHLY;BYDAY=3;NTH=1;COUNT=2;ANCHOR=2027-01-01'), ['2027-01-06', '2027-02-03']);
    assert.deepEqual(dates('FREQ=MONTHLY;BYDAY=3;NTH=1;UNTIL=2027-02-28;ANCHOR=2027-01-01'), ['2027-01-06', '2027-02-03']);
  });
  test('BYMONTHDAY skips months that lack the day', () => {
    assert.deepEqual(dates('FREQ=MONTHLY;BYMONTHDAY=31'), ['2026-12-31', '2027-01-31', '2027-03-31', '2027-05-31']);
  });
  test('an unsupported rule gives no dates', () => {
    assert.deepEqual(dates('FREQ=DAILY'), []);
  });
});

describe('parseClock and formatTitle', () => {
  test('parses 12- and 24-hour clock text', () => {
    assert.deepEqual(parseClock('10:00am'), { h: 10, m: 0 });
    assert.deepEqual(parseClock('7:00 PM'), { h: 19, m: 0 });
    assert.deepEqual(parseClock('12:00am'), { h: 0, m: 0 });
    assert.deepEqual(parseClock('12:30pm'), { h: 12, m: 30 });
    assert.deepEqual(parseClock('18:30'), { h: 18, m: 30 });
    assert.equal(parseClock('soon'), null);
    assert.equal(parseClock(null), null);
  });
  test('shouting titles become readable and get the club name', () => {
    assert.equal(formatTitle('MORNING MEETUP', 'FoCo Reading Club'), 'FoCo Reading Club: Morning Meetup');
    assert.equal(formatTitle('Virtual Silent Reading Meetup', 'FoCo Reading Club'), 'FoCo Reading Club: Virtual Silent Reading Meetup');
    assert.equal(formatTitle('FoCo Reading Club Picnic', 'FoCo Reading Club'), 'FoCo Reading Club Picnic'); // already named
    assert.equal(formatTitle('MORNING MEETUP', ''), 'Morning Meetup');
  });
});

describe('rowToEvents', () => {
  const source = { name: 'FoCo Reading Club', url: 'https://focoreadingclub.com/events' };
  const ctx = { source, now, months: 6, prefix: 'FoCo Reading Club' };

  test('a one-off row becomes one event with start and end', () => {
    const [e] = rowToEvents({ title: 'Book Swap', event_type: 'one-off', specific_date: '2027-03-05', time_start: '7:00 PM', time_end: '9:00 PM', location: 'Somewhere, Fort Collins', description: 'Swap!' }, ctx);
    assert.equal(e.start, '2027-03-05T19:00:00');
    assert.equal(e.end, '2027-03-05T21:00:00');
    assert.equal(e.location, 'Somewhere, Fort Collins');
    assert.equal(e.extractor, 'supabase-events');
    assert.equal(e.online, undefined);
  });

  test('a recurring row expands to many events, each with the same clock times', () => {
    const evs = rowToEvents({ title: 'EVENING CHILL HANG', event_type: 'recurring', recurrence_rule: 'FIRST_WEDNESDAY', time_start: '6:00pm', time_end: '8:00pm', location: 'Equinox Brewing, Fort Collins' }, ctx);
    assert.ok(evs.length >= 5);
    assert.equal(evs[0].start, '2027-01-06T18:00:00');
    assert.equal(evs[0].end, '2027-01-06T20:00:00');
    assert.equal(evs[0].title, 'FoCo Reading Club: Evening Chill Hang');
  });

  test('Discord/Zoom venues are marked online', () => {
    const [e] = rowToEvents({ title: 'Silent Reading', specific_date: '2027-03-05', time_start: '7:00 PM', location: 'Discord - quiet reading room' }, ctx);
    assert.equal(e.online, true);
  });

  test('an address column is joined to the venue', () => {
    const [e] = rowToEvents({ title: 'X', specific_date: '2027-03-05', location: 'The Cafe', address: '1 Main St, Fort Collins, CO' }, ctx);
    assert.equal(e.location, 'The Cafe \u2014 1 Main St, Fort Collins, CO');
  });

  test('a missing or non-later end time is left out; a missing start time gives a date-only start', () => {
    assert.equal(rowToEvents({ title: 'X', specific_date: '2027-03-05', time_start: '7:00 PM', time_end: '6:00 PM' }, ctx)[0].end, undefined);
    assert.equal(rowToEvents({ title: 'X', specific_date: '2027-03-05' }, ctx)[0].start, '2027-03-05');
  });

  test('an unsupported recurrence rule is skipped with a warning on stderr', () => {
    const realWrite = process.stderr.write;
    let warned = '';
    process.stderr.write = (s) => { warned += s; return true; };
    try {
      assert.deepEqual(rowToEvents({ title: 'Odd', recurrence_rule: 'FREQ=DAILY' }, ctx), []);
    } finally {
      process.stderr.write = realWrite;
    }
    assert.match(warned, /skipped "Odd".*FREQ=DAILY/);
  });

  test('rows with no title, or with neither a date nor a rule, give nothing', () => {
    assert.deepEqual(rowToEvents({ specific_date: '2027-03-05' }, ctx), []);
    assert.deepEqual(rowToEvents({ title: 'No date' }, ctx), []);
  });
});

describe('finding the API address and key in the site scripts', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const KEY = 'sb_publishable_TESTKEY0123456789abcdef';
  const BASE = 'https://abcdefghijklmn.supabase.co';
  const page = '<html><script type="module" src="/assets/index-1.js"></script><link href="/assets/router-2.js"><script src="https://cdn.other.com/x.js"></script></html>';

  function mockSite({ scripts, rows = [], restStatus = 200 }) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, headers: init.headers || {} });
      if (u.startsWith(BASE)) {
        return { ok: restStatus < 400, status: restStatus, json: async () => rows, text: async () => JSON.stringify(rows), url: u };
      }
      const body = u.endsWith('/events') ? page : scripts[u.split('/').pop()] ?? '';
      return { ok: true, status: 200, text: async () => body, url: u, json: async () => ({}) };
    };
    return calls;
  }

  test('reads the project URL and key from a same-origin script', async () => {
    mockSite({ scripts: { 'index-1.js': 'var a=1', 'router-2.js': `const c={url:"${BASE}",key:"${KEY}"}` } });
    assert.deepEqual(await discoverSupabase('https://club.example/events'), { base: BASE, key: KEY });
  });

  test('never fetches scripts from another origin', async () => {
    const calls = mockSite({ scripts: { 'index-1.js': '', 'router-2.js': `${BASE} ${KEY}` } });
    await discoverSupabase('https://club.example/events');
    assert.ok(!calls.some((c) => c.url.includes('cdn.other.com')));
  });

  test('throws a clear error when the key cannot be found', async () => {
    mockSite({ scripts: { 'index-1.js': 'nothing here', 'router-2.js': 'nor here' } });
    await assert.rejects(() => discoverSupabase('https://club.example/events'), /Could not find the Supabase project URL/);
  });

  test('end to end: sends the key and returns events', async () => {
    const calls = mockSite({
      scripts: { 'index-1.js': '', 'router-2.js': `${BASE} ${KEY}` },
      rows: [{ title: 'ONE OFF', event_type: 'one-off', specific_date: '2027-03-05', time_start: '7:00 PM', time_end: '8:00 PM', location: 'A Cafe, Fort Collins' }],
    });
    const evs = await extractFromSupabaseEvents({ name: 'Club', url: 'https://club.example/events', search: { titlePrefix: 'Club' } }, { now });
    assert.equal(evs.length, 1);
    assert.equal(evs[0].title, 'Club: One Off');
    const rest = calls.find((c) => c.url.startsWith(BASE));
    assert.equal(rest.headers.apikey, KEY);
    assert.match(rest.url, /is_active=eq\.true/);
  });

  test('an HTTP error from the API fails the source (so the snapshot fallback runs)', async () => {
    mockSite({ scripts: { 'index-1.js': '', 'router-2.js': `${BASE} ${KEY}` }, restStatus: 401 });
    await assert.rejects(() => extractFromSupabaseEvents({ name: 'Club', url: 'https://club.example/events' }, { now }), /HTTP 401/);
  });
});
