#!/usr/bin/env node
// book-events-aggregator — two-stage crawler.
//   Stage 1 (index): fetch each configured URL, discover per-event detail links,
//                     and extract any events already inlined on the index.
//   Stage 2 (detail): visit each discovered event page and extract rich data
//                     (JSON-LD preferred). Detail data is merged over the index
//                     summary. Finally normalize -> upcoming-only -> JSON.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';

import { loadSource, fetchHtml } from './lib/fetch.js';
import { isLibNetFeed, addLibNetDetails } from './lib/libnet.js';
import { discoverEventLinks } from './lib/links.js';
import { extractEvents } from './lib/extract/index.js';
import { extractFromBookManager } from './lib/extract/bookmanager.js';
import { extractFromTribe } from './lib/extract/tribe.js';
import { extractFromEventbrite } from './lib/extract/eventbrite.js';
import { extractStaticEvents } from './lib/extract/static.js';
import { extractFromBiblioCommons, extractFromBiblioCommonsRss } from './lib/extract/bibliocommons.js';
import { extractFromWix } from './lib/extract/wix.js';
import { extractFromTockify } from './lib/extract/tockify.js';
import { extractFromLuma } from './lib/extract/luma.js';
import { extractFromCompass } from './lib/extract/compass.js';
import { extractFromDrupalEventList, extractFromDrupalEventListHar } from './lib/extract/drupal-event-list.js';
import { readHarPages } from './lib/har.js';
import { extractFromIcal } from './lib/extract/ical.js';
import { extractFromSquareOnline } from './lib/extract/squareonline.js';
import { extractFromAcuity } from './lib/extract/acuity.js';
import { extractFromSquarespaceEvents } from './lib/extract/squarespace-events.js';
import { extractFromSupabaseEvents } from './lib/extract/supabase-events.js';
import { extractFromPipeHeadingList } from './lib/extract/pipe-heading-list.js';
import { normalizeEvents, eventKey } from './lib/normalize.js';
import { placeEvents } from './lib/branches.js';
import { geocodeEvents } from './lib/geocode.js';
import { addVenueFromEventPage } from './lib/page-venue.js';
import { readSnapshot, writeSnapshot, snapshotAgeDays, STALE_DAYS, SNAPSHOT_DIR } from './lib/snapshot.js';
import { loadEnv } from './lib/env.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    config: 'config/sources.json',
    out: 'output/events.json',
    concurrency: 4,
    delayMs: 250,
    maxDetails: 100,
    snapshot: false, // capture mode: write snapshots/ instead of the events output
    snapshotSources: [],
    snapshotAll: false,
    fromHar: [], // browser captures (.har) to build snapshots from, instead of fetching
    noFallback: false, // skip reading snapshots when a live source fails
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') args.config = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--include-past') args.includePast = true;
    else if (a === '--no-details') args.noDetails = true;
    else if (a === '--no-geocode') args.noGeocode = true;
    else if (a === '--save-raw') args.saveRaw = true;
    else if (a === '--pretty') args.pretty = true;
    else if (a === '--concurrency') args.concurrency = Number(argv[++i]) || 4;
    else if (a === '--delay') args.delayMs = Number(argv[++i]) || 0;
    else if (a === '--max-details') args.maxDetails = Number(argv[++i]) || 100;
    else if (a === '--snapshot') args.snapshot = true;
    else if (a === '--source') args.snapshotSources.push(argv[++i]);
    else if (a === '--all') args.snapshotAll = true;
    else if (a === '--from-har') args.fromHar.push(argv[++i]);
    else if (a === '--no-fallback') args.noFallback = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

const HELP = `book-events-aggregator — crawl event index pages into a JSON list.

Usage: node src/index.js [options]

Options:
  --config <path>     Sources config (default: config/sources.json)
  --out <path>        Output JSON path (default: output/events.json)
  --no-details        Skip stage 2; use only what the index pages show
  --no-geocode        Don't look up coordinates for street addresses (cache still read)
  --max-details <n>   Cap detail-page visits per source (default: 100)
  --snapshot          Capture mode: fetch the chosen sources live and save their
                      raw events to snapshots/ (no events.json is written)
  --source <name>     With --snapshot: a source to capture (repeatable)
  --all               With --snapshot: capture every enabled source
  --from-har <file>   With --snapshot: build the snapshot from a browser capture
                      (.har, repeatable) instead of fetching. For sites behind a
                      Cloudflare challenge. Currently drupal-event-list sources.
  --no-fallback       Don't use snapshots when a live source fails
  --concurrency <n>   Parallel detail fetches (default: 4)
  --delay <ms>        Delay between detail fetches per worker (default: 250)
  --include-past      Keep past events (default: upcoming only)
  --save-raw          Save fetched index HTML under .raw/ for debugging
  --pretty            Pretty-print output JSON
  -h, --help          Show this help
`;

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  loadEnv(); // make .env secrets available to providers

  const configPath = resolve(ROOT, args.config);
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const defaults = config.defaults || {};
  const sources = (config.sources || []).filter((s) => s.enabled !== false);

  if (args.snapshot) {
    if (!args.snapshotAll && args.snapshotSources.length === 0) {
      process.stderr.write('Choose sources to capture: --source "<name>" (repeatable) or --all\n');
      process.exitCode = 1;
      return;
    }
    const names = sources.map((s) => s.name);
    const unknown = args.snapshotSources.filter((n) => !names.includes(n));
    if (unknown.length) {
      process.stderr.write(`Unknown or disabled source(s): ${unknown.join(', ')}\nEnabled sources:\n  ${names.join('\n  ')}\n`);
      process.exitCode = 1;
      return;
    }
  }
  if (args.fromHar.length && !args.snapshot) {
    process.stderr.write('--from-har only works with --snapshot (it builds a snapshot from a capture).\n');
    process.exitCode = 1;
    return;
  }
  // Pages saved from a real browser, read once and shared by every source being captured.
  args.harPages = [];
  for (const file of args.fromHar) args.harPages.push(...(await readHarPages(file)));
  if (args.fromHar.length) {
    process.stdout.write(`Read ${args.harPages.length} saved page(s) from ${args.fromHar.length} capture file(s).\n`);
  }

  const now = new Date();
  const outPath = resolve(ROOT, args.out);

  // Load the prior output (if any) to carry forward each event's firstSeen date,
  // so we can tell genuinely new events from ones we've already seen.
  const runStamp = now.toISOString();
  const priorFirstSeen = await loadPriorFirstSeen(outPath);

  const allRaw = [];
  const report = [];

  for (const src of sources) {
    const source = {
      name: src.name,
      url: src.url,
      type: src.type ?? 'auto',
      render: src.render ?? defaults.render ?? false,
      timeoutMs: src.timeoutMs ?? defaults.timeoutMs ?? 20000,
      details: src.details,
      search: src.search,
      file: src.file,
      acuity: src.acuity,
      defaultLocation: src.defaultLocation,
      enrichUrl: src.enrichUrl,
      excludeTitle: src.excludeTitle,
    };
    const line = { source: source.name || source.url, url: source.url };
    const captureThis = args.snapshot && (args.snapshotAll || args.snapshotSources.includes(src.name));
    if (args.snapshot && !captureThis) continue;

    try {
      const raw = await crawlSource(source, args, now, line);
      // Feeds that omit the venue (Meetup iCal): read it from each event's own page.
      if (src.venueFromPage && !args.noDetails) {
        const v = await addVenueFromEventPage(raw, { timeoutMs: source.timeoutMs });
        line.venuesFromPages = v.filled;
      }
      if (captureThis) {
        // Never overwrite a good snapshot with an empty result.
        if (raw.length === 0) {
          line.error = 'live fetch returned 0 events; existing snapshot kept';
        } else {
          await writeSnapshot(ROOT, src.name, { url: src.url, events: raw, capturedAt: runStamp });
          line.snapshotSaved = raw.length;
        }
      }
      allRaw.push(...withDefaultLocation(raw, source.defaultLocation));
    } catch (err) {
      line.error = err.message;
      // Live fetch failed (blocked, down, rate-limited): use the committed snapshot.
      if (!args.snapshot && !args.noFallback) {
        const snap = await readSnapshot(ROOT, src.name);
        if (snap) {
          allRaw.push(...withDefaultLocation(snap.events, source.defaultLocation));
          line.fallback = {
            capturedAt: snap.capturedAt,
            count: snap.events.length,
            ageDays: snapshotAgeDays(snap.capturedAt, now),
          };
        }
      }
    }
    report.push(line);
    logSourceLine(line);
  }

  if (args.snapshot) {
    const saved = report.filter((l) => l.snapshotSaved != null).length;
    const failed = report.filter((l) => l.error && l.snapshotSaved == null).length;
    process.stdout.write(`\nSaved ${saved} snapshot(s) to ${SNAPSHOT_DIR}/. ${failed} failed.\n`);
    process.exitCode = failed ? 1 : 0;
    return;
  }

  const events = normalizeEvents(allRaw, {
    now,
    includePast: args.includePast,
    priorFirstSeen,
    runStamp,
  });

  // Resolve each library event's venue to a branch: adds venue, address, lat/lng,
  // or online. Optional: a missing or unreadable table just skips this step.
  let placeStats = null;
  try {
    const table = JSON.parse(await readFile(resolve(ROOT, 'config/branches.json'), 'utf8'));
    placeStats = placeEvents(events, table);
  } catch (err) {
    if (err.code !== 'ENOENT') process.stderr.write(`  (branch table skipped: ${err.message})\n`);
  }

  // Everything else with a street address in its location text (bookstores, venues,
  // Eventbrite): geocode once per address, remembered in config/geocode-cache.json.
  // Fail soft: a lookup problem never blocks the crawl.
  let geoStats = null;
  try {
    let overrides = {};
    try {
      overrides = JSON.parse(await readFile(resolve(ROOT, 'config/geocode-overrides.json'), 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    geoStats = await geocodeEvents(events, {
      cachePath: resolve(ROOT, 'config/geocode-cache.json'),
      overrides,
      offline: !!args.noGeocode,
    });
  } catch (err) {
    process.stderr.write(`  (geocoding skipped: ${err.message})\n`);
  }

  const newCount = events.filter((e) => e.firstSeen === runStamp).length;
  const existingCount = events.length - newCount;

  await mkdir(dirname(outPath), { recursive: true });
  const payload = {
    generatedAt: runStamp,
    count: events.length,
    newCount,
    existingCount,
    ...(placeStats ? { places: placeStats } : {}),
    ...(geoStats ? { geocoded: geoStats } : {}),
    sources: report,
    events,
  };
  await writeFile(outPath, JSON.stringify(payload, null, args.pretty ? 2 : 0) + '\n');

  process.stdout.write(
    `\nWrote ${events.length} upcoming event(s) from ${sources.length} source(s) to ${args.out}\n`,
  );
  process.stdout.write(
    `  \x1b[32m${newCount} NEW\x1b[0m, ${existingCount} already seen\n`,
  );
}

// Read the previous output file and map each event's key -> firstSeen, so a
// re-run preserves when each event first appeared.
async function loadPriorFirstSeen(outPath) {
  const map = new Map();
  try {
    const prior = JSON.parse(await readFile(outPath, 'utf8'));
    for (const ev of prior.events || []) {
      if (ev && ev.start && ev.title) {
        map.set(eventKey(ev), ev.firstSeen || prior.generatedAt);
      }
    }
  } catch {
    // No prior output (first run) or unreadable — everything will be "new".
  }
  return map;
}

/**
 * Crawl one source: index -> discover links -> visit details -> merge.
 * @returns {Promise<import('./lib/types.js').RawEvent[]>}
 */
async function crawlSource(source, args, now, line) {
  if (args.fromHar?.length && source.type !== 'drupal-event-list') {
    throw new Error(`--from-har isn't supported for "${source.type}" sources yet (only drupal-event-list).`);
  }
  // Provider sources: platform-specific API extraction.
  if (source.type === 'bookmanager') {
    const events = await extractFromBookManager(source.url, {
      sourceName: source.name,
      now,
      timeoutMs: source.timeoutMs,
    });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'bookmanager';
    line.links = 0;
    return events;
  }
  if (source.type === 'tribe') {
    const events = await extractFromTribe(source.url, {
      sourceName: source.name,
      now,
      timeoutMs: source.timeoutMs,
    });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'tribe';
    line.links = 0;
    return events;
  }
  if (source.type === 'eventbrite') {
    const events = await extractFromEventbrite(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'eventbrite';
    line.links = 0;
    return events;
  }
  if (source.type === 'static') {
    const path = resolve(ROOT, source.file || source.url || 'config/static-events.json');
    const events = await extractStaticEvents(path, { sourceName: source.name, now });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'static';
    line.links = 0;
    return events;
  }
  if (source.type === 'bibliocommons') {
    // URLs containing /rss/ use the RSS feed reader; everything else uses the JSON gateway.
    const events = /\/rss\//i.test(source.url)
      ? await extractFromBiblioCommonsRss(source, { now, timeoutMs: source.timeoutMs })
      : await extractFromBiblioCommons(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'bibliocommons';
    line.links = 0;
    return events;
  }
  if (source.type === 'wix') {
    const events = await extractFromWix(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'wix';
    line.links = 0;
    return events;
  }
  if (source.type === 'tockify') {
    const events = await extractFromTockify(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'tockify';
    line.links = 0;
    return events;
  }
  if (source.type === 'luma') {
    const events = await extractFromLuma(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'luma';
    line.links = 0;
    return events;
  }
  if (source.type === 'compass') {
    const events = await extractFromCompass(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'compass';
    line.links = 0;
    return events;
  }
  if (source.type === 'drupal-event-list') {
    const events = args.fromHar?.length
      ? extractFromDrupalEventListHar(source, args.harPages)
      : await extractFromDrupalEventList(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'drupal-event-list';
    line.links = 0;
    return events;
  }
  if (source.type === 'ical') {
    const events = await extractFromIcal(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'ical';
    line.links = 0;
    return events;
  }
  if (source.type === 'squareonline') {
    const events = await extractFromSquareOnline(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'squareonline';
    line.links = 0;
    return events;
  }
  if (source.type === 'acuity') {
    const events = await extractFromAcuity(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'acuity';
    line.links = 0;
    return events;
  }
  if (source.type === 'squarespace') {
    const events = await extractFromSquarespaceEvents(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'squarespace';
    line.links = 0;
    return events;
  }
  if (source.type === 'pipe-heading-list') {
    const events = await extractFromPipeHeadingList(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'pipe-heading-list';
    line.links = 0;
    return events;
  }
  if (source.type === 'supabase-events') {
    const events = await extractFromSupabaseEvents(source, { now, timeoutMs: source.timeoutMs });
    line.status = 200;
    line.indexEvents = events.length;
    line.indexVia = 'supabase-events';
    line.links = 0;
    return events;
  }

  const { html, status } = await loadSource(source);
  line.status = status;
  if (args.saveRaw) await saveRaw(source, html);

  const ctx = { sourceName: source.name, sourceUrl: source.url, now, type: source.type };

  // Stage 1: events inlined on the index (if any) + detail-link discovery.
  const indexResult = extractEvents(html, ctx);
  const indexEvents = indexResult.events;
  line.indexEvents = indexEvents.length;
  line.indexVia = indexResult.via;

  // RSS/feed sources are already complete per-event records — no detail stage.
  if (indexResult.via === 'rss') {
    line.links = 0;
    // LibNet/Communico feeds carry no seat or venue data; look both up from the
    // calendar's JSON endpoint by event id. Optional enrichment: never fail the source.
    if (isLibNetFeed(source.url)) {
      try {
        const d = await addLibNetDetails(indexEvents, source, { now, timeoutMs: source.timeoutMs });
        line.seatCounts = d.seats;
        line.locationCounts = d.locations;
      } catch (err) {
        line.seatError = err.message;
      }
    }
    return indexEvents;
  }

  // A source can opt out of the detail stage (details: false) when its index
  // page already lists complete events and its links point elsewhere.
  if (source.details === false) {
    line.links = 0;
    return indexEvents;
  }

  const links = discoverEventLinks(html, source.url);
  line.links = links.length;

  if (args.noDetails || links.length === 0) {
    // No second stage: index events are all we have.
    return indexEvents;
  }

  // Stage 2: fetch each detail page and extract rich event data.
  const capped = links.slice(0, args.maxDetails);
  const detailEvents = await mapWithConcurrency(
    capped,
    args.concurrency,
    async (link) => {
      try {
        const res = await fetchHtml(link.url, { timeoutMs: source.timeoutMs });
        const detCtx = { sourceName: source.name, sourceUrl: link.url, now };
        const { events } = extractEvents(res.html, detCtx);
        if (events.length === 0) {
          // Detail page gave nothing parseable; keep the index summary link.
          return [summaryToRaw(link, source)];
        }
        // Point each detail event at its own page.
        return events.map((e) => ({ ...e, url: e.url || link.url }));
      } catch {
        return [summaryToRaw(link, source)];
      }
    },
    args.delayMs,
  );

  line.detailEvents = detailEvents.flat().length;

  // Merge: prefer detail-page events; fall back to index events when a source
  // inlines everything and has no useful detail pages.
  const merged = detailEvents.flat();
  return merged.length ? merged : indexEvents;
}

// Turn an index-discovered link + its summary text into a minimal raw event,
// so we never silently drop an event whose detail page failed to parse.
function summaryToRaw(link, source) {
  return {
    title: link.summaryText || undefined,
    description: undefined,
    start: link.summaryText, // normalize() will try to parse a date out of it
    end: undefined,
    location: undefined,
    url: link.url,
    sourceName: source.name,
    sourceUrl: source.url,
    extractor: 'heuristic',
  };
}

async function mapWithConcurrency(items, concurrency, worker, delayMs) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await worker(items[i]);
      if (delayMs) await sleep(delayMs);
    }
  };
  const pool = Array.from({ length: Math.max(1, concurrency) }, run);
  await Promise.all(pool);
  return results;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function saveRaw(source, html) {
  const dir = resolve(ROOT, '.raw');
  await mkdir(dir, { recursive: true });
  const safe = (source.name || source.url).replace(/[^a-z0-9]+/gi, '_').slice(0, 60);
  await writeFile(join(dir, `${safe}.html`), html);
}

function logSourceLine(line) {
  if (line.snapshotSaved != null) {
    process.stdout.write(`  ● ${line.source}: snapshot saved (${line.snapshotSaved} events)\n`);
    return;
  }
  if (line.error) {
    process.stdout.write(`  ✗ ${line.source}: ${line.error}\n`);
    if (line.fallback) {
      const f = line.fallback;
      const stale = f.ageDays > STALE_DAYS ? `, ${Math.floor(f.ageDays)} days old: refresh it with --snapshot` : '';
      process.stdout.write(
        `  ↺ ${line.source}: using snapshot from ${f.capturedAt.slice(0, 10)} ` +
        `(${f.count} events${stale})\n`,
      );
    }
    return;
  }
  const detail =
    line.detailEvents != null ? ` details:${line.detailEvents}` : ' (no detail stage)';
  const seats =
    line.seatError ? ` seats: failed (${line.seatError})` : line.seatCounts != null ? ` seats:${line.seatCounts} venues:${line.locationCounts ?? 0}` : '';
  process.stdout.write(
    `  ✓ ${line.source}: index:${line.indexEvents}(${line.indexVia}) ` +
    `links:${line.links}${detail} (HTTP ${line.status})${seats}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err.stack || err.message}\n`);
  process.exit(1);
});

// A source's configured defaultLocation fills in events that came back without a
// location. Extractors that set their own location (e.g. a venue per event) win.
function withDefaultLocation(events, defaultLocation) {
  if (!defaultLocation) return events;
  return events.map((ev) => (ev.location ? ev : { ...ev, location: defaultLocation }));
}
