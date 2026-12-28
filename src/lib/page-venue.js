// Venue from each event's own page (schema.org Event JSON-LD), for sources whose
// feed omits the location. Meetup's iCal feed, for example, has no LOCATION, but every
// event page lists the venue in structured data. Opt in per source with
// `"venueFromPage": true`; it only touches events that have no location and a URL.
//
// Generic or empty venues are ignored (Meetup shows "Denver,CO" when the host never set
// one), so a vague place is never turned into a pin. Fail soft: a page that cannot be
// fetched or parsed just leaves that event without a location.
import { fetchHtml } from './fetch.js';
import { extractJsonLdBlocks } from './html.js';

const MAX_PAGES = 100;

/**
 * Build a location string from an event page's HTML, or null.
 * Returns "Name — street, city, ST" when there is a street address, just the name when
 * the venue is named but has no street, and null for empty or generic venues.
 * @param {string} html
 * @returns {string | null}
 */
export function venueFromHtml(html) {
  for (const raw of extractJsonLdBlocks(html || '')) {
    let data;
    try { data = JSON.parse(raw); } catch { continue; }
    for (const node of (Array.isArray(data) ? data : [data])) {
      if (!node || !/Event$/i.test(String(Array.isArray(node['@type']) ? node['@type'][0] : node['@type']))) continue;
      const place = Array.isArray(node.location) ? node.location[0] : node.location;
      const loc = placeToText(place);
      if (loc) return loc;
    }
  }
  return null;
}

const clean = (s) => (s == null ? '' : String(s)).replace(/\s+/g, ' ').replace(/\s*,(\s*,)+/g, ',').trim();
// "Denver,CO", "Denver, CO", "Colorado" with no real name: a city/state, not a venue.
const isGeneric = (name) => !name || /^[A-Za-z .]+,\s*(?:CO|Colorado)$/i.test(name);

function placeToText(place) {
  if (!place || typeof place !== 'object') return null;
  const name = clean(place.name);
  const a = place.address && typeof place.address === 'object' ? place.address : {};
  const street = clean(a.streetAddress);
  const hasStreet = /^\d{1,6}\s+\S/.test(street);
  const namePart = isGeneric(name) ? '' : name;
  if (hasStreet) {
    // Some pages already put city and state in the street field.
    const full = /,\s*[A-Za-z .]+,?\s*(?:CO|Colorado)\b/i.test(street)
      ? street
      : [street, clean(a.addressLocality), clean(a.addressRegion)].filter(Boolean).join(', ');
    return namePart && !full.toLowerCase().includes(namePart.toLowerCase()) ? `${namePart} \u2014 ${full}` : full;
  }
  return namePart || null;
}

/**
 * Fill in `location` from each event's page, in place.
 * @param {object[]} events  raw or normalized events (need `url`, `location`)
 * @param {{ concurrency?: number, delayMs?: number, timeoutMs?: number, fetchPage?: Function }} [opts]
 * @returns {Promise<{ filled: number, checked: number, failed: number }>}
 */
export async function addVenueFromEventPage(events, opts = {}) {
  const { concurrency = 4, delayMs = 250, timeoutMs = 20000, fetchPage = fetchHtml } = opts;
  const todo = events.filter((e) => !e.location && /^https?:\/\//i.test(e.url || '')).slice(0, MAX_PAGES);
  const stats = { filled: 0, checked: todo.length, failed: 0 };
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const ev = todo[next++];
      try {
        const { html, status } = await fetchPage(ev.url, { timeoutMs });
        if (status >= 400) { stats.failed++; continue; }
        const loc = venueFromHtml(html);
        if (loc) { ev.location = loc; stats.filled++; }
      } catch {
        stats.failed++;
      }
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return stats;
}
