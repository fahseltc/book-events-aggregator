// LibNet / Communico seat counts and venues (Boulder, Aurora, Douglas County libraries).
//
// These sources are read from their RSS feeds (`<site>/feeds?data=...`), which
// carry no registration data. The calendar's own JSON endpoint does:
//   GET <site>/eeventcaldata?event_type=0&req={"date":"YYYY-MM-DD","days":N,...}
// returns every event in the window with allow_reg, third_party_reg,
// max_attendee and total_registrants. The RSS links end in the same event id
// (".../event/17460865"), so we look each feed event up by id and attach
// seatsRemaining (= max_attendee - total_registrants, matching the page's
// "16 Seats Remaining" / "This event is full"). One request covers the whole
// feed span. The same response names each event's venue (`location`: a branch such
// as "Main Library" or "Main Library, Theater", "Virtual", or an off-site host such
// as "Second Dawn Brewing"), which the RSS feeds omit, so it also fills in
// `location` for events that have none. Fail soft: on any error the events are
// returned unchanged.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_DAYS = 180;

/** True for a LibNet/Communico RSS feed URL. */
export function isLibNetFeed(url) {
  return /\/feeds\?data=/i.test(String(url || ''));
}

/**
 * Attach seatsRemaining to LibNet feed events in place (see addLibNetDetails).
 * @returns {Promise<number>} how many events got a seat count
 */
export async function addLibNetSeats(events, source, opts = {}) {
  return (await addLibNetDetails(events, source, opts)).seats;
}

/**
 * Attach seatsRemaining and a venue `location` to LibNet feed events in place.
 * An existing location is never overwritten.
 * @param {import('./types.js').RawEvent[]} events
 * @param {{ url: string }} source
 * @param {{ now?: Date, timeoutMs?: number }} [opts]
 * @returns {Promise<{ seats: number, locations: number }>} how many events got each
 */
export async function addLibNetDetails(events, source, opts = {}) {
  const now = opts.now || new Date();
  const byId = new Map();
  for (const ev of events) {
    const id = (String(ev.url || '').match(/\/event\/(\d+)/) || [])[1];
    if (id) byId.set(id, ev);
  }
  if (byId.size === 0) return { seats: 0, locations: 0 };

  // Window: today through the latest feed event (plus a day), capped.
  const today = localDate(now);
  const last = events.map((e) => String(e.start || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1);
  const spanDays = last ? Math.ceil((Date.parse(last) - Date.parse(today)) / 86400000) + 2 : 31;
  const days = Math.min(MAX_DAYS, Math.max(1, spanDays));

  const req = { private: false, date: today, days, locations: [], ages: [], types: [] };
  const url = `${new URL(source.url).origin}/eeventcaldata?event_type=0&req=${encodeURIComponent(JSON.stringify(req))}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(Math.max(opts.timeoutMs ?? 0, 30000)),
  });
  if (!res.ok) throw new Error(`LibNet eeventcaldata HTTP ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error('LibNet eeventcaldata: unexpected response');

  let seatCount = 0;
  let locationCount = 0;
  for (const item of list) {
    const ev = byId.get(String(item.id));
    if (!ev) continue;
    const seats = seatsRemaining(item);
    if (seats != null) {
      ev.seatsRemaining = seats;
      seatCount++;
    }
    const loc = libnetLocation(item);
    if (loc && !ev.location) {
      ev.location = loc;
      locationCount++;
    }
  }
  return { seats: seatCount, locations: locationCount };
}

// The venue name for an event: `location`, falling back to `library`. Both carry
// the same text in the feeds checked (a branch name, "Virtual", or an off-site host).
export function libnetLocation(item) {
  const loc = String(item.location || item.library || '').replace(/\s+/g, ' ').trim();
  return loc || undefined;
}

// Only on-site registration with a real limit. Third-party registration
// (external sign-up) reports 0 registrants regardless, so it is skipped.
export function seatsRemaining(item) {
  if (String(item.allow_reg) !== '1' || String(item.third_party_reg) === '1') return null;
  const max = Number(item.max_attendee);
  const taken = Number(item.total_registrants || 0);
  if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(taken)) return null;
  return Math.max(0, max - taken);
}

// The calendar is in Mountain time; date the window by local wall-clock.
function localDate(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(now);
}
