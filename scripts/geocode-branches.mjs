#!/usr/bin/env node
// Fill in missing lat/lng in config/branches.json from public geocoders.
//
//   node scripts/geocode-branches.mjs            # geocode branches with null lat/lng
//   node scripts/geocode-branches.mjs --dry-run  # show what would change, write nothing
//   node scripts/geocode-branches.mjs --verify   # compare existing coordinates to the
//                                                # US Census geocoder; report big differences
//
// Providers, in order:
//   1. US Census geocoder (street-address level, no key). Preferred: it interpolates
//      along the actual address range, so it lands on the right building.
//   2. OpenStreetMap Nominatim, accepted ONLY when its result names the house number.
//      Without that check Nominatim can return the centroid of a long street, which was
//      measured at 2-5 km from the real branch.
// A branch may set `geocodeAddress` when mapping services know the building by another address.
// Only branches whose lat/lng are null are looked up; existing coordinates are never
// overwritten. Results must land inside Colorado's bounding box. Authoring-time tool:
// results are committed to the JSON.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = resolve(ROOT, 'config/branches.json');
const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
// Nominatim rejects bare fetches (403): it needs an identifying, browser-like UA.
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 book-events-aggregator/0.1 (branch geocoder)',
  Accept: 'application/json',
  'Accept-Language': 'en',
};
const CO = { latMin: 36.9, latMax: 41.1, lngMin: -109.1, lngMax: -102.0 };
const dryRun = process.argv.includes('--dry-run');
const verify = process.argv.includes('--verify');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inColorado = (m) => m.lat >= CO.latMin && m.lat <= CO.latMax && m.lng >= CO.lngMin && m.lng <= CO.lngMax;
const round = (n) => Number(n.toFixed(5));

// Census and Nominatim both choke on "Unit 110" / "Ste 3" / "#110"; drop it.
function stripUnit(address) {
  return address
    .replace(/,?\s*\b(?:unit|suite|ste|apt|room|rm|fl|floor|bldg|building)\b\.?\s*#?\w+|,?\s*#\s*\w+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function census(address) {
  const url = `${CENSUS}?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(stripUnit(address))}`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Census HTTP ${res.status}`);
  const m = (await res.json()).result?.addressMatches?.[0];
  if (!m) return null;
  return { lat: round(m.coordinates.y), lng: round(m.coordinates.x), label: m.matchedAddress, provider: 'census' };
}

async function nominatim(address) {
  const url = `${NOMINATIM}?q=${encodeURIComponent(stripUnit(address))}&format=jsonv2&limit=1&addressdetails=0&countrycodes=us`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || !data.length) return null;
  const label = data[0].display_name;
  // Require the street number in the matched label, else it is a street-level centroid.
  const number = (address.match(/^\s*(\d+)/) || [])[1];
  if (number && !new RegExp(`(^|[^\\d])${number}([^\\d]|$)`).test(label)) return null;
  return { lat: round(Number(data[0].lat)), lng: round(Number(data[0].lon)), label, provider: 'nominatim' };
}

async function lookup(address) {
  for (const fn of [census, nominatim]) {
    try {
      const m = await fn(address);
      await sleep(1100); // be polite: Nominatim policy is max 1 request/second
      if (m && inColorado(m)) return m;
    } catch (err) {
      console.log(`  ! ${fn.name}: ${err.message}`);
      await sleep(1100);
    }
  }
  return null;
}

const km = (a, b) => {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const table = JSON.parse(await readFile(FILE, 'utf8'));
let filled = 0;
let failed = 0;
let flagged = 0;
for (const [sys, s] of Object.entries(table.systems)) {
  for (const b of s.branches || []) {
    const have = b.lat !== null && b.lng !== null;
    if (verify) {
      if (!have) continue;
      const m = await lookup(b.geocodeAddress || b.address);
      if (!m) { console.log(`  ? ${sys} / ${b.name}: Census had no match to compare`); continue; }
      const d = km(b, m);
      if (d > 0.3) { flagged++; console.log(`  ! ${sys} / ${b.name}: stored ${b.lat},${b.lng} vs ${m.provider} ${m.lat},${m.lng}  (${d.toFixed(2)} km apart)`); }
      continue;
    }
    if (have) continue;
    const hit = await lookup(b.geocodeAddress || b.address);
    if (hit) {
      console.log(`  + ${sys} / ${b.name}: ${hit.lat}, ${hit.lng}  [${hit.provider}] ${hit.label}`);
      if (!dryRun) { b.lat = hit.lat; b.lng = hit.lng; }
      filled++;
    } else {
      console.log(`  - ${sys} / ${b.name}: no match for "${b.address}" (set lat/lng by hand)`);
      failed++;
    }
  }
}
if (verify) {
  console.log(`verify: ${flagged} branch(es) differ from the geocoder by more than 300 m`);
} else {
  if (!dryRun && filled) await writeFile(FILE, JSON.stringify(table, null, 2) + '\n');
  console.log(`${dryRun ? '[dry run] ' : ''}geocoded ${filled}, unresolved ${failed}`);
}
