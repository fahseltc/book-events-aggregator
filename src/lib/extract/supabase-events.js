// Events stored in a Supabase table behind a client-rendered site (FoCo Reading Club).
//
// The events page is a JavaScript app: its HTML has no events. In the browser it calls
//   GET <project>.supabase.co/rest/v1/events?select=*&is_active=eq.true
// with the site's PUBLIC browser key, and builds the page from the rows. We make the
// same call over plain HTTP, with no browser:
//   1. read the events page and its own same-origin scripts to find the project URL
//      and the public key (a "publishable"/anon key is designed to be exposed to
//      browsers, and it is read-only through the table's row-level security). It is
//      looked up each run instead of being stored in this repo, so a rotated key
//      does not break the source.
//   2. fetch the active rows.
//   3. one-off rows (event_type "one-off") have a specific_date; recurring rows
//      carry a recurrence_rule that is expanded into dated occurrences with the same
//      rules the site uses (see parseCalendarRule in ../recurrence.js).
//
// Row columns used: title, event_type, recurrence_rule, specific_date, time_start,
// time_end, location, address, description. A recurring row whose rule we do not
// recognize is skipped and reported on stderr; it never invents a schedule.
import { fetchHtml } from '../fetch.js';
import { expandCalendarRule, dateText } from '../recurrence.js';

const DEFAULT_MONTHS = 6;
const MAX_SCRIPTS = 25;
const KEY_RE = /sb_publishable_[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/;
const URL_RE = /https:\/\/[a-z0-9]{10,}\.supabase\.co/;

/**
 * @param {object} source  source.url is the events page; source.search.months (default 6)
 *   sets how far ahead recurring events are expanded; source.search.titlePrefix, when
 *   set, is put before each title ("FoCo Reading Club: Morning Meetup")
 * @param {{ now?: Date, timeoutMs?: number }} [ctx]
 * @returns {Promise<import('../types.js').RawEvent[]>}
 */
export async function extractFromSupabaseEvents(source, ctx = {}) {
  const now = ctx.now || new Date();
  const timeoutMs = ctx.timeoutMs ?? 20000;
  const months = Number(source.search && source.search.months) || DEFAULT_MONTHS;
  const prefix = (source.search && source.search.titlePrefix) || '';
  const { base, key } = await discoverSupabase(source.url, timeoutMs);
  const rows = await fetchRows(base, key, timeoutMs);
  const out = [];
  for (const row of rows) out.push(...rowToEvents(row, { source, now, months, prefix }));
  return out;
}

/**
 * Find the Supabase project URL and public key in the page's own scripts.
 * Only scripts served from the page's origin are read.
 */
export async function discoverSupabase(pageUrl, timeoutMs = 20000) {
  const origin = new URL(pageUrl).origin;
  const { html, status } = await fetchHtml(pageUrl, { timeoutMs });
  if (status >= 400) throw new Error(`Supabase events page returned HTTP ${status}`);
  const scripts = [...new Set(
    [...html.matchAll(/(?:src|href)="([^"]+\.js[^"]*)"/g)]
      .map((m) => new URL(m[1], pageUrl).href)
      .filter((u) => new URL(u).origin === origin),
  )].slice(0, MAX_SCRIPTS);
  let base = (html.match(URL_RE) || [])[0] || null;
  let key = (html.match(KEY_RE) || [])[0] || null;
  for (const u of scripts) {
    if (base && key) break;
    try {
      const { html: js } = await fetchHtml(u, { timeoutMs });
      base ||= (js.match(URL_RE) || [])[0] || null;
      key ||= (js.match(KEY_RE) || [])[0] || null;
    } catch {
      // an unreachable script just means we look in the next one
    }
  }
  if (!base || !key) {
    throw new Error('Could not find the Supabase project URL and public key in the site scripts (site may have changed).');
  }
  return { base, key };
}

async function fetchRows(base, key, timeoutMs) {
  const res = await fetch(`${base}/rest/v1/events?select=*&is_active=eq.true`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Supabase events API returned HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error('Supabase events API: unexpected response');
  return rows;
}

/** Turn one table row into zero or more raw events. */
export function rowToEvents(row, { source, now, months, prefix }) {
  if (!row || !row.title) return [];
  const base = {
    title: formatTitle(row.title, prefix),
    description: str(row.description),
    location: locationText(row),
    ...(isOnline(row.location) ? { online: true } : {}),
    url: source.url,
    sourceName: source.name,
    sourceUrl: source.url,
    extractor: 'supabase-events',
  };
  const startClock = parseClock(row.time_start);
  const endClock = parseClock(row.time_end);
  const at = (date, clock) => (clock ? `${date}T${hhmm(clock)}:00` : date);
  const endFor = (date) => {
    // a missing or non-later end time means "unknown", not a guess
    if (!startClock || !endClock || endClock.h * 60 + endClock.m <= startClock.h * 60 + startClock.m) return undefined;
    return at(date, endClock);
  };

  if (row.specific_date && /^\d{4}-\d{2}-\d{2}$/.test(row.specific_date)) {
    return [{ ...base, start: at(row.specific_date, startClock), end: endFor(row.specific_date) }];
  }
  if (row.recurrence_rule) {
    const dates = expandCalendarRule(row.recurrence_rule, { now, monthsAhead: months });
    if (dates.length === 0 && !hasValidRule(row.recurrence_rule)) {
      process.stderr.write(`  (supabase-events: skipped "${row.title}": unsupported recurrence_rule "${row.recurrence_rule}")\n`);
    }
    return dates.map((d) => ({ ...base, start: at(dateText(d), startClock), end: endFor(dateText(d)) }));
  }
  return [];
}

// A rule can be valid yet have no dates in the window (e.g. it has ended); only an
// unparseable one is worth a warning.
function hasValidRule(rule) {
  return expandCalendarRule(rule, { now: new Date('2000-01-01T00:00:00'), monthsAhead: 24 }).length > 0;
}

/** "10:00am", "7:00 PM", "18:30" -> { h, m } (24-hour), or null when unreadable. */
export function parseClock(text) {
  const m = String(text || '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3] && m[3].toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h <= 23 && min <= 59 ? { h, m: min } : null;
}

const hhmm = (c) => `${String(c.h).padStart(2, '0')}:${String(c.m).padStart(2, '0')}`;

// Titles come in shouting ("MORNING MEETUP") and without the club's name; make them
// readable out of context.
export function formatTitle(title, prefix) {
  let t = String(title).replace(/\s+/g, ' ').trim();
  if (t && t === t.toUpperCase() && /[A-Z]/.test(t)) {
    t = t.toLowerCase().replace(/(^|[\s/(-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
  }
  if (prefix && !t.toLowerCase().includes(prefix.toLowerCase())) t = `${prefix}: ${t}`;
  return t;
}

function locationText(row) {
  const place = str(row.location);
  const address = str(row.address);
  if (place && address && !place.includes(address)) return `${place} \u2014 ${address}`;
  return place || address;
}

// Discord, Zoom and similar: an event with no physical place.
const isOnline = (location) => /\b(discord|zoom|virtual|online|webinar)\b/i.test(String(location || ''));

function str(v) {
  if (v == null) return undefined;
  const t = String(v).replace(/\s+/g, ' ').trim();
  return t || undefined;
}
