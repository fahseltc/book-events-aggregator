// Recurring-event expansion for the static provider. Turns a rule such as
// "2nd Wednesday" into concrete dated occurrences inside a look-ahead window.
// Pure local-time date math with no dependencies.

const DEFAULT_MONTHS_AHEAD = 6;
const MAX_MONTHS_AHEAD = 24;

const ORDINALS = {
  '1st': 1, first: 1,
  '2nd': 2, second: 2,
  '3rd': 3, third: 3,
  '4th': 4, fourth: 4,
  '5th': 5, fifth: 5,
};

const WEEKDAYS = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

/**
 * Parse a rule like "2nd Wednesday", "every fourth tuesday", or
 * "3rd Wednesday of the month" into { n, weekday } (weekday 0 = Sunday).
 * @param {string} text
 */
export function parseWhen(text) {
  const m = String(text || '')
    .trim()
    .toLowerCase()
    .match(/^(?:every\s+)?([a-z0-9]+)\s+([a-z]+)(?:\s+of\s+(?:the|each)\s+month)?$/);
  const n = m && ORDINALS[m[1]];
  const weekday = m && WEEKDAYS[m[2]];
  if (!n || weekday === undefined) {
    throw new Error(`unrecognized "when" rule "${text}" (expected something like "2nd Wednesday")`);
  }
  return { n, weekday };
}

/**
 * Parse "HH:MM" (24-hour local time) into { hour, minute }.
 * @param {string} text
 */
export function parseTime24(text) {
  const m = String(text).match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) throw new Error(`invalid "time" "${text}" (expected 24-hour HH:MM, e.g. "19:00")`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

/**
 * The date of the nth given weekday in a month, or null when that month has
 * no nth such weekday (e.g. a 5th Tuesday).
 * @param {number} year
 * @param {number} monthIndex  0-based; may exceed 11 (rolls into next year)
 * @param {number} n           1..5, or -1 for the last such weekday of the month
 * @param {number} weekday     0 (Sunday) .. 6 (Saturday)
 * @returns {Date | null}
 */
export function nthWeekdayOfMonth(year, monthIndex, n, weekday) {
  const first = new Date(year, monthIndex, 1);
  if (n === -1) {
    const lastDay = new Date(year, monthIndex + 1, 0);
    return new Date(year, monthIndex, lastDay.getDate() - ((lastDay.getDay() - weekday + 7) % 7));
  }
  const offset = (weekday - first.getDay() + 7) % 7;
  const day = 1 + offset + (n - 1) * 7;
  const date = new Date(year, monthIndex, day);
  // Days past the end of the month overflow into the next month; reject those.
  return date.getMonth() === first.getMonth() ? date : null;
}

/**
 * Expand a recurring entry into local start/end ISO strings for every
 * occurrence from today through `monthsAhead` months out.
 *
 * Accepted fields: when (required), time ("HH:MM"), durationMinutes,
 * monthsAhead (default 6), exceptions (["YYYY-MM-DD", ...] dates to skip).
 * Without `time`, starts are date-only (normalize treats them as midnight).
 *
 * @param {object} entry
 * @param {Date} [now]
 * @returns {{ start: string, end: string | null }[]}
 */
export function expandRecurring(entry, now = new Date()) {
  const { n, weekday } = parseWhen(entry.when);
  const time = entry.time == null ? null : parseTime24(entry.time);

  const monthsAhead = entry.monthsAhead ?? DEFAULT_MONTHS_AHEAD;
  if (!Number.isInteger(monthsAhead) || monthsAhead < 1 || monthsAhead > MAX_MONTHS_AHEAD) {
    throw new Error(`"monthsAhead" must be an integer from 1 to ${MAX_MONTHS_AHEAD}`);
  }

  const skip = new Set(entry.exceptions || []);
  const duration = entry.durationMinutes ?? null;
  if (duration != null && (!Number.isInteger(duration) || duration <= 0)) {
    throw new Error(`"durationMinutes" must be a positive integer`);
  }

  return occurrenceDates(n, weekday, now, monthsAhead)
    .filter((d) => !skip.has(ymd(d)))
    .map((d) => {
      if (!time) return { start: ymd(d), end: null };
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), time.hour, time.minute);
      const end = duration
        ? new Date(start.getTime() + duration * 60000)
        : null;
      return { start: isoLocal(start), end: end ? isoLocal(end) : null };
    });
}

// ---------------------------------------------------------------------------
// Calendar-app rules (the `recurrence_rule` strings used by sites built on the
// FoCo Reading Club events table). Two spellings are accepted:
//   - RRULE-style:  FREQ=MONTHLY;INTERVAL=1;BYDAY=0;NTH=2;ANCHOR=2026-12-13
//                   FREQ=WEEKLY;INTERVAL=2;BYDAY=3;ANCHOR=2027-01-06
//     BYDAY is a comma list of weekday numbers, 0 = Sunday. MONTHLY needs either
//     BYMONTHDAY=1..31 or one BYDAY plus NTH of 1, 2, 3, 4 or -1 (last). Optional
//     UNTIL=YYYY-MM-DD and COUNT=n. INTERVAL is 1..12; ANCHOR is the first date
//     (and fixes which months/weeks a skip-interval rule lands on).
//   - Short names:  LAST_SATURDAY, FIRST_WEDNESDAY, FIRST_SATURDAY, LAST_WEDNESDAY,
//     and "MONTHLY:<nth>:<weekday>" / "WEEKLY:<interval>:<weekday>[:<anchor>]".
// The semantics mirror the site's own date calculation so our occurrences match
// the dates the site shows.
const SHORT_RULES = {
  LAST_SATURDAY: 'MONTHLY:-1:6',
  FIRST_WEDNESDAY: 'MONTHLY:1:3',
  FIRST_SATURDAY: 'MONTHLY:1:6',
  LAST_WEDNESDAY: 'MONTHLY:-1:3',
};
const isDateText = (s) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const baseRule = (freq) => ({ freq, interval: 1, weekdays: [], monthMode: 'nth', nth: 1, monthDay: 1 });

/**
 * Parse a calendar-app recurrence rule, or return null when it is empty or not one
 * of the supported forms (callers should skip such an event, not guess a schedule).
 * @param {string | null | undefined} text
 * @returns {{ freq: 'WEEKLY'|'MONTHLY', interval: number, weekdays: number[], monthMode: 'nth'|'day',
 *             nth: number, monthDay: number, anchor?: string, until?: string, count?: number } | null}
 */
export function parseCalendarRule(text) {
  if (!text) return null;
  const s = String(text).trim();
  if (s.startsWith('FREQ=')) {
    const kv = {};
    for (const part of s.split(';')) {
      const [k, v] = part.split('=');
      if (k && v !== undefined) kv[k] = v;
    }
    if (kv.FREQ !== 'WEEKLY' && kv.FREQ !== 'MONTHLY') return null;
    const rule = baseRule(kv.FREQ);
    rule.interval = clamp(Number(kv.INTERVAL) || 1, 1, 12);
    rule.weekdays = [...new Set((kv.BYDAY ?? '').split(',').filter(Boolean).map(Number))]
      .filter((d) => d >= 0 && d <= 6)
      .sort();
    if (isDateText(kv.ANCHOR)) rule.anchor = kv.ANCHOR;
    if (isDateText(kv.UNTIL)) rule.until = kv.UNTIL;
    if (Number(kv.COUNT) > 0) rule.count = Math.floor(Number(kv.COUNT));
    if (rule.freq === 'MONTHLY') {
      if (kv.BYMONTHDAY) {
        const day = Number(kv.BYMONTHDAY);
        if (!(day >= 1 && day <= 31)) return null;
        rule.monthMode = 'day';
        rule.monthDay = day;
      } else {
        const nth = Number(kv.NTH);
        if (![1, 2, 3, 4, -1].includes(nth) || rule.weekdays.length !== 1) return null;
        rule.nth = nth;
      }
    } else if (!rule.weekdays.length) {
      return null;
    }
    return rule;
  }
  const parts = (SHORT_RULES[s] ?? s).split(':');
  const weekday = Number(parts[2]);
  if (!(weekday >= 0 && weekday <= 6)) return null;
  if (parts[0] === 'MONTHLY') {
    const nth = Number(parts[1]);
    return [1, 2, 3, 4, -1].includes(nth) ? { ...baseRule('MONTHLY'), nth, weekdays: [weekday] } : null;
  }
  if (parts[0] === 'WEEKLY') {
    return {
      ...baseRule('WEEKLY'),
      interval: clamp(Number(parts[1]) || 1, 1, 4),
      weekdays: [weekday],
      anchor: isDateText(parts[3]) ? parts[3] : undefined,
    };
  }
  return null;
}

// Every occurrence of a parsed rule on or after its anchor (default: `today`), in order.
function* ruleOccurrences(rule, today) {
  const anchor = rule.anchor ? new Date(`${rule.anchor}T00:00:00`) : today;
  const until = rule.until ? new Date(`${rule.until}T00:00:00`) : null;
  let emitted = 0;
  // true = emit, false = before the anchor (skip), null = a limit was reached (stop)
  const accept = (d) => {
    if (d < anchor) return false;
    if ((until && d > until) || (rule.count && emitted >= rule.count)) return null;
    emitted++;
    return true;
  };
  if (rule.freq === 'MONTHLY') {
    for (let k = 0; k < 1200; k += rule.interval) {
      const year = anchor.getFullYear();
      const month = anchor.getMonth() + k;
      let d;
      if (rule.monthMode === 'day') {
        d = new Date(year, month, rule.monthDay);
        if (d.getMonth() !== ((month % 12) + 12) % 12) d = null; // e.g. the 31st of a 30-day month
      } else {
        d = nthWeekdayOfMonth(year, month, rule.nth, rule.weekdays[0]);
      }
      if (!d) continue;
      const a = accept(d);
      if (a === null) return;
      if (a) yield d;
    }
    return;
  }
  const weekStart = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
  for (let k = 0; k < 5200; k += rule.interval) {
    for (const wd of rule.weekdays) {
      const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + k * 7 + wd);
      const a = accept(d);
      if (a === null) return;
      if (a) yield d;
    }
  }
}

/**
 * Dates for a calendar-app rule from today through `monthsAhead` months out.
 * @param {string} ruleText  see parseCalendarRule
 * @param {{ now?: Date, monthsAhead?: number }} [opts]
 * @returns {Date[]} empty when the rule is unsupported or has no dates in the window
 */
export function expandCalendarRule(ruleText, opts = {}) {
  const rule = parseCalendarRule(ruleText);
  if (!rule) return [];
  const now = opts.now || new Date();
  const monthsAhead = clamp(Number(opts.monthsAhead) || DEFAULT_MONTHS_AHEAD, 1, MAX_MONTHS_AHEAD);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const until = new Date(now.getFullYear(), now.getMonth() + monthsAhead, now.getDate(), 23, 59, 59);
  const out = [];
  for (const d of ruleOccurrences(rule, today)) {
    if (d > until) break;
    if (d >= today) out.push(d);
    if (out.length >= 400) break;
  }
  return out;
}

/** Local `YYYY-MM-DD` for a Date. */
export function dateText(d) {
  return ymd(d);
}

// Occurrence dates in [today, today + monthsAhead months], oldest first.
function occurrenceDates(n, weekday, now, monthsAhead) {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const until = new Date(now.getFullYear(), now.getMonth() + monthsAhead, now.getDate(), 23, 59, 59);
  const out = [];
  for (let i = 0; i <= monthsAhead; i++) {
    const d = nthWeekdayOfMonth(now.getFullYear(), now.getMonth() + i, n, weekday);
    if (d && d >= from && d <= until) out.push(d);
  }
  return out;
}

function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isoLocal(d) {
  return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}

function pad(n) {
  return String(n).padStart(2, '0');
}
