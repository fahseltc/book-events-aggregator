// Address geocoding for events whose location is a street address in text.
//
// Library events get coordinates from config/branches.json (branches.js). Everything
// else (bookstores, breweries, Eventbrite venues) carries an address in the location
// string; this module pulls that address out and geocodes it once, then remembers the
// answer in a committed cache so later runs make no network calls for known addresses.
//
// Providers, in order: US Census geocoder (street-address level), then OpenStreetMap
// Nominatim, accepted ONLY when its result names the house number (otherwise it can
// return a street centroid kilometres from the building). Results must fall inside
// Colorado. Strings with no house number (city-only, "Offsite", bare venue names) are
// never geocoded: a wrong pin is worse than none.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 book-events-aggregator/0.1 (event geocoder)',
  Accept: 'application/json',
  'Accept-Language': 'en',
};
const CO = { latMin: 36.9, latMax: 41.1, lngMin: -109.1, lngMax: -102.0 };
const MISS_RETRY_DAYS = 14;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inColorado = (m) => m.lat >= CO.latMin && m.lat <= CO.latMax && m.lng >= CO.lngMin && m.lng <= CO.lngMax;
const round5 = (n) => Number(Number(n).toFixed(5));

/** Normalize a location string for use as an override key. */
export function normalizeLocation(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Drop a secondary unit/suite designator; geocoders fail on "Unit 110", "#107", "Ste 100".
export function stripUnit(address) {
  return String(address)
    .replace(/,?\s*#\s*(?:unit|ste|suite)?\s*\w+/gi, '')
    .replace(/,?\s*\b(?:unit|suite|ste|apt|room|rm|fl|floor|bldg|building)\b\.?\s*#?\w+/gi, '')
    .replace(/\s*,\s*,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Pull a geocodable street address out of a free-text location, or null.
 * Accepts "Name — 123 Main St, Denver, CO 80202, USA", "Name, 123 Main St, ...",
 * and "Name! 123 Main St #101 Parker, CO 80134". Requires a house number and a
 * Colorado state or ZIP, so "Study Room 1 at X", "Denver, CO" and bare names give null.
 * @param {string} location
 * @returns {string | null} the address with any unit removed
 */
export function extractAddress(location) {
  if (!location) return null;
  const s = String(location).replace(/\s+/g, ' ').trim();
  // "Venue — address": the address follows the last dash.
  const segments = s.split(/\s+[\u2014\u2013]\s+/);
  // A house number is followed by a street name: a word ("Main") or an ordinal ("1st").
  const HOUSE = /\b(\d{1,6})\s+(?=[A-Za-z]|\d+(?:st|nd|rd|th)\b)/;
  const seg = [...segments].reverse().find((x) => HOUSE.test(x));
  if (!seg) return null;
  const m = seg.match(HOUSE);
  let addr = seg.slice(m.index).replace(/,?\s*(?:USA|United States)\s*$/i, '').trim();
  if (!/\b(?:CO|Colorado)\b/i.test(addr) && !/\b\d{5}(?:-\d{4})?\b/.test(addr)) return null;
  addr = stripUnit(addr);
  // Must still start with the house number and name a street (not "1 at the library").
  if (!HOUSE.test(addr) || !/^\d/.test(addr) || addr.split(/\s+/).length < 3) return null;
  return addr;
}

async function census(address) {
  const res = await fetch(`${CENSUS}?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(address)}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`Census HTTP ${res.status}`);
  const m = (await res.json()).result?.addressMatches?.[0];
  if (!m) return null;
  return { lat: round5(m.coordinates.y), lng: round5(m.coordinates.x), label: m.matchedAddress, provider: 'census' };
}

async function nominatim(address) {
  const res = await fetch(`${NOMINATIM}?q=${encodeURIComponent(address)}&format=jsonv2&limit=1&addressdetails=0&countrycodes=us`, { headers: HEADERS });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || !data.length) return null;
  const label = data[0].display_name;
  const number = (address.match(/^\s*(\d+)/) || [])[1];
  if (number && !new RegExp(`(^|[^\\d])${number}([^\\d]|$)`).test(label)) return null;
  return { lat: round5(data[0].lat), lng: round5(data[0].lon), label, provider: 'nominatim' };
}

/**
 * Geocode one street address. Returns null when no provider has it (a normal outcome);
 * throws only when every provider failed with a network/HTTP error.
 */
export async function geocodeAddress(address, { delayMs = 1100 } = {}) {
  let lastError = null;
  let answered = false;
  for (const fn of [census, nominatim]) {
    try {
      const m = await fn(address);
      answered = true;
      if (delayMs) await sleep(delayMs);
      if (m && inColorado(m)) return m;
    } catch (err) {
      lastError = err;
      if (delayMs) await sleep(delayMs);
    }
  }
  if (!answered && lastError) throw lastError;
  return null;
}

const cacheKey = (address) => normalizeLocation(address);

export async function readCache(path) {
  try {
    const j = JSON.parse(await readFile(path, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

async function writeCache(path, cache) {
  const sorted = Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(sorted, null, 2) + '\n');
}

/**
 * Add lat/lng (and an `address`) to events whose location holds a street address.
 * Skips events that already have coordinates or are online. Known addresses come from
 * the cache with no network call; unknown ones are geocoded once and remembered, and
 * misses are remembered too (retried after 14 days).
 *
 * @param {object[]} events  normalized events
 * @param {{ cachePath: string, overrides?: Record<string,string>, offline?: boolean,
 *           delayMs?: number, now?: Date }} opts
 *   overrides: normalized location string -> either a street address to geocode, for
 *   venues whose location text has none (e.g. "the bookies" -> "2085 S Holly St,
 *   Denver, CO 80222"), or { lat, lng, address? } when the pin is known and no street
 *   number exists to geocode
 * @returns {Promise<{ placed: number, fromCache: number, looked: number, missed: number, skipped: number, failed: number, overridden: number }>}
 */
export async function geocodeEvents(events, opts) {
  const { cachePath, overrides = {}, offline = false, delayMs = 1100, now = new Date() } = opts;
  const stats = { placed: 0, fromCache: 0, looked: 0, missed: 0, skipped: 0, failed: 0, overridden: 0 };
  const cache = await readCache(cachePath);
  let dirty = false;
  let consecutiveErrors = 0;
  const resolved = new Map(); // address -> {lat,lng} | null (this run)

  const fresh = (entry) => {
    if (!entry) return false;
    if (!entry.miss) return true;
    return (now - new Date(entry.at)) / 86400000 < MISS_RETRY_DAYS;
  };

  for (const ev of events) {
    if (ev.online || (typeof ev.lat === 'number' && typeof ev.lng === 'number')) continue;
    const loc = (ev.location || '').trim();
    if (!loc) continue;
    const ov = overrides[normalizeLocation(loc)];
    // An override with fixed coordinates is final: no lookup, no cache.
    if (ov && typeof ov === 'object' && Number.isFinite(ov.lat) && Number.isFinite(ov.lng)) {
      ev.lat = ov.lat;
      ev.lng = ov.lng;
      ev.placeVia = 'override';
      if (!ev.address && ov.address) ev.address = ov.address;
      stats.overridden++;
      stats.placed++;
      continue;
    }
    const address = (typeof ov === 'string' ? ov : null) || extractAddress(loc);
    if (!address) { stats.skipped++; continue; }

    const key = cacheKey(address);
    let hit;
    if (resolved.has(key)) {
      hit = resolved.get(key);
    } else if (fresh(cache[key])) {
      hit = cache[key].miss ? null : cache[key];
      stats.fromCache++;
      resolved.set(key, hit);
    } else if (offline || consecutiveErrors >= 3) {
      stats.failed++;
      continue;
    } else {
      try {
        const m = await geocodeAddress(address, { delayMs });
        stats.looked++;
        consecutiveErrors = 0;
        cache[key] = m ? { lat: m.lat, lng: m.lng, provider: m.provider, label: m.label } : { miss: true, at: now.toISOString() };
        dirty = true;
        hit = m ? cache[key] : null;
        if (!m) stats.missed++;
        resolved.set(key, hit);
      } catch {
        consecutiveErrors++;
        stats.failed++;
        continue;
      }
    }
    if (hit) {
      ev.lat = hit.lat;
      ev.lng = hit.lng;
      ev.placeVia = hit.provider ? `geocoded (${hit.provider})` : 'geocoded';
      if (!ev.address) ev.address = address;
      stats.placed++;
    }
  }
  if (dirty) await writeCache(cachePath, cache);
  return stats;
}
