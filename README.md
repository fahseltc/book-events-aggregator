# book-events-aggregator

Crawl a configurable list of event sources (bookstore event pages, library RSS
feeds, etc.) and produce a single JSON list of **upcoming events** with date,
time, location, and description â€” ready to display however you like.

Node built-ins only, except Playwright, which is imported lazily and only when a
source needs a headless browser. Beyond dates and venues, each event is placed on
a map: library events get coordinates from a branch table, and other events with
a street address are geocoded once and cached (see
[Locations and map pins](#locations-and-map-pins)).

## Quick start

Requires Node 22.23.4 or newer (see `engines` in `package.json`).

```bash
# 1. Install dependencies (just Playwright, for JS-rendered sources).
npm install

# 2. Install the headless browser binary once (needed for render/provider sources).
npx playwright install chromium

# 3. Run the whole pipeline: crawl every source, then apply the keyword filter.
npm run pipeline

# 4. Browse the results in your browser.
npm run dev
#    then open http://127.0.0.1:8080/
```

That produces two files and opens a viewer over them:

- `output/events.json` â€” every upcoming event found, deduped.
- `output/events-filtered.json` â€” only events matching your keywords.

### Typical workflow

- **See all upcoming book events near you:** `npm run pipeline`, then
  `npm run dev` and use the **All events** tab.
- **Only the events you care about:** edit the keywords in
  `config/filters.json`, run `npm run filter` (no re-crawl needed), and use the
  **Filtered** tab. The filter reads the already-crawled data, so it's instant.
- **Add/remove a source:** edit `config/sources.json` (see
  [Configuring sources](#configuring-sources)), then `npm run crawl` again.
- **Add a one-off / annual event by hand:** edit `config/static-events.json`.
- **Use the data elsewhere:** the JSON files are plain and stable â€” load
  `output/events.json` into whatever you want (a site, a script, a calendar).

No command writes anywhere outside `output/` (and `.raw/` for `crawl:raw`), so
runs are safe to repeat.

## How it works

A generic, source-agnostic pipeline â€” no per-site code:

1. **Load** each configured source (plain HTTP `fetch`; optional headless render
   for JavaScript-rendered pages).
2. **Detect & extract**, in order of reliability:
   - **RSS/Atom feed** â€” if the response is a feed, parse `<item>`/`<entry>`
     elements directly. Preferred when available (structured + stable).
   - **JSON-LD** â€” parse `schema.org/Event` blocks embedded in the page. Exact.
   - **Heuristic** â€” segment the page into repeated "event cards" and parse
     dates/titles/locations from visible text. Fallback for plain HTML.
   - **Provider APIs** â€” some platforms expose a structured JSON API:
     - `bookmanager` (e.g. The Bookies) reads the BookManager API through a
       headless page session instead of scraping its calendar widget.
     - `tribe` reads the WordPress *The Events Calendar* REST API
       (`/wp-json/tribe/events/v1/events`) â€” cleaner than the plugin's RSS feed.
     - `eventbrite` discovers events from Eventbrite's public search page (see
       the Eventbrite note below).
3. **Two-stage crawl (HTML sources):** the configured URL is usually an *index*
   listing many events. Stage 1 discovers each event's detail-page link; stage 2
   visits those pages and extracts the richer per-event data (detail pages far
   more often carry JSON-LD). RSS sources skip this â€” feed items are already
   complete.
4. **Normalize** â†’ ISO dates, filter to upcoming-only, sort by start time, and
   **dedupe**. Dedup runs in two passes: an exact pass (same normalized title on
   the same day) and a fuzzy pass that merges the *same* event listed by
   *different* sources â€” start times within a few hours and highly similar
   titles (token overlap, plus substring containment for cases like
   "Author Talk" vs "Author Talk Live at Tattered Cover"). The richer record
   (structured provider, more fields, specific event URL) is kept.
5. **Write** `output/events.json`.

## Usage

```bash
npm run crawl                     # crawl all enabled sources -> output/events.json (pretty)
npm run filter                    # keyword-filter -> output/events-filtered.json (pretty)
npm run pipeline                  # crawl then filter, in one step
npm run dev                     # local events viewer at http://127.0.0.1:8080/
npm test                          # unit tests (node --test; no network)
npm run check                     # syntax-check every module
npm run crawl:raw                 # crawl + dump fetched index HTML to .raw/ (debug)
npm run snapshot -- --all         # re-capture every source's snapshot (see Snapshots)
npm run snapshot -- --source "Name"   # re-capture one source's snapshot
```

Direct CLI flags still work, e.g.:

```bash
node src/index.js --no-details    # skip stage 2 (faster, index data only)
node src/index.js --max-details 15
```

### Viewer

`npm run dev` starts a minimal loopback-only (127.0.0.1) static server and
opens a one-page viewer at <http://127.0.0.1:8080/>. Generate the data first
with `npm run pipeline`. The server only exposes `web/` and `output/`.

The viewer has five tabs â€” **All events** (`output/events.json`), **My filters**
(`output/events-filtered.json`), **New** (events first seen in the most recent
crawl), **Excluded** (events your Exclude words hid, with the offending word
highlighted â€” handy for spotting over-broad terms like `tween` matching
"be**tween**"), and **Places** (one row per distinct venue, for checking map
pins) â€” plus live, client-side filtering that works on top of the active tab:

- **Include**: type a term and press Enter to add it as a chip. An event shows
  if it matches **any** include chip (OR). Click a chip's **Ã—** to remove it.
- **Exclude**: same, but hides matching events. Exclude wins over include.
- Both support the `*` wildcard (e.g. `book*` matches `bookmobile`). They are
  matched against the same fields the pipeline used: title and description by
  default. The pipeline records this as `filterFields` in
  `output/events-filtered.json`, and the viewer reads it, so a tab's count matches
  the pipeline's. (Matching the source name too would make `book*` match every
  event from "Eventbrite (Denver **books**)".)
- **Search**: a free-text box for one-off lookups. It looks at everything on the
  card: title, description, location, and source.
- **Location**: chips that filter by pin status, each with a count: *Has
  coordinates*, *Online*, *Text only* (a location was found but could not be
  placed), and *No location*, plus the percentage with coordinates. Use it to
  jump straight to the gaps.

#### Checking locations by hand

Each card shows the location text as scraped, what it resolved to (venue and
address, after an arrow), and a status line. A green pin link such as
`ðŸ“ 40.20148, -105.00069` opens that exact spot in Google Maps, so you can compare
the pin with the address. Next to it is how the pin was found: `branch table`,
`geocoded (census)`, `geocoded (nominatim)`, or `override`. Other statuses are an
**Online** badge, **âš  no coordinates**, and **âš  no location**.

The **Places** tab groups events by venue, with the event count, the coordinates
link, the method, and the sources, and lists problem places first. A selector
switches between the site feed and all events. A wrong pin is then checked once
instead of once per event. The page cannot load a map (its security policy only
allows same-origin resources), so verification goes through the Google Maps links.

The Include/Exclude chips are **pre-populated from your `config/filters.json`**
(its `keywords` and `exclude` lists) so the viewer starts with your usual
filters. Remove any chip with its **Ã—**, or use **reset to defaults** / **clear
all** under the inputs. With the default chips, the **All events** tab shows the
same events as **My filters**.

These filters are purely in the browser (no re-crawl) and are saved in the URL
hash, so a filtered view can be bookmarked or shared and survives a reload â€”
once you edit them, your choices stick (defaults won't silently return).

### Filtering by keyword

Produce a filtered view keeping only events whose text matches keywords from
`config/filters.json`. This reads the already-generated `output/events.json`, so
you can re-filter instantly without re-crawling.

```bash
node src/filter.js --pretty       # -> output/events-filtered.json
npm run filter                    # same via npm script
```

Edit `config/filters.json` to control it:

```json
{
  "keywords": ["author", "book club", "signing", "poetry", "storytime"],
  "exclude": ["pokemon", "toddler"],
  "fields": ["title", "description"],
  "caseSensitive": false,
  "wholeWord": false
}
```

| Field | Meaning |
|-------|---------|
| `keywords` (required) | An event is kept if **any** keyword appears in the scanned fields |
| `exclude` | Blacklist â€” an event is **rejected** if any of these appear, even if it matched a keyword (overrides the whitelist) |
| `fields` | Which fields to scan: `title`, `description`, `location`, `source` (default: title + description) |
| `caseSensitive` | Match case-sensitively (default `false`) |
| `wholeWord` | Require whole-word matches, so `art` won't match `start` (default `false`) |

Keywords and excludes support a `*` wildcard that matches zero or more word
characters: `book*` matches `book`, `books`, and `bookmobile`. Use it in either
list (e.g. `"exclude": ["kid*"]`).

Each kept event is annotated with a `matchedKeywords` array (disable with
`--no-annotate`). Filter CLI options: `--in`, `--out`, `--config`, `--pretty`,
`--no-annotate`.

#### Tuning the filter

Broad include words such as `reading`, `book*`, `swap`, `exchange` and `sale` also
match events that are not book events, mostly through their descriptions: a
cooking kit that mentions a "recipe book", a prom dress swap, an English class
that teaches "reading and writing". Fix these with a **targeted Exclude term**
(a phrase like `take & make`, `seed swap`, `escape room`), not by narrowing the
include words, which would lose real events. Before adding one, check what it
would remove: re-run `npm run filter` and compare, or use the viewer's **Excluded**
tab. Prefer a phrase over a bare word when the bare word appears in real titles
(a `baby` exclude removed a book club whose book was titled "Boat Baby"). The same
goes for audience words: a bare `teens` also dropped events "for adults and older
teens", so the filter excludes the phrases `kids and teens`, `other teens`,
`teens game` and `support teens` instead (the singular `teen` is still excluded).

A venue whose name contains an include word causes the same trouble in reverse:
once a source's events carry descriptions, every event at "Fiction Beer Company"
matches `fiction` and every one at a shop with "Books" in its name matches
`book*`, whatever the event is. When a source gains descriptions (for example by
turning on `search.bodies`), re-check what the filter now keeps from it and add
targeted excludes for the non-book events (`poker night`, `trivia night`).

Excludes match the same fields as includes (title and description), so an exclude
word in an event's description can drop an event whose title is clearly a book
event. The viewer's **Excluded** tab shows exactly which word did it.

### Options

| Flag | Description |
|------|-------------|
| `--config <path>` | Sources config (default `config/sources.json`) |
| `--out <path>` | Output path (default `output/events.json`) |
| `--no-details` | Skip detail-page stage; use only index data |
| `--max-details <n>` | Cap detail-page visits per source (default 100) |
| `--concurrency <n>` | Parallel detail fetches (default 4) |
| `--delay <ms>` | Delay between detail fetches per worker (default 250) |
| `--include-past` | Keep past events (default: upcoming only) |
| `--no-geocode` | Don't look up coordinates for street addresses (the cache is still read) |
| `--no-fallback` | Don't use a source's snapshot when its live fetch fails |
| `--snapshot` | Capture mode: save the chosen sources' raw events to `snapshots/` instead of writing events (see [Snapshots](#snapshots)) |
| `--source <name>` | With `--snapshot`: the source to capture (repeatable) |
| `--all` | With `--snapshot`: capture every enabled source |
| `--from-har <file>` | With `--snapshot`: build the snapshot from a browser capture |
| `--save-raw` | Save fetched index HTML under `.raw/` for debugging |
| `--pretty` | Pretty-print output JSON |

## Configuring sources

Edit `config/sources.json`. Add or remove entries in the `sources` array; set
`"enabled": false` to disable one without deleting it.

```json
{
  "sources": [
    { "name": "Denver Book Society", "url": "https://thedenverbooksociety.com/events" },
    { "name": "Douglas County Libraries", "url": "https://go.dcl.org/feeds?data=...", "type": "rss" },
    { "name": "Tattered Cover", "url": "https://www.eventbrite.com/o/...", "type": "eventbrite" },
    { "name": "Little Blue Pigeon Books", "url": "https://.../event-list", "render": true }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `url` (required) | Page or feed URL to crawl |
| `name` | Human-readable label (shown as `source` in output) |
| `type` | `auto` (default, detects RSS vs HTML), `rss`, `html`, or a provider: `bookmanager`, `tribe`, `eventbrite`, `bibliocommons`, `squarespace` (Squarespace Events calendar), `squareonline`, `acuity` (Squarespace Scheduling), `wix`, `tockify`, `luma`, `compass` (Broomfield), `drupal-event-list`, `ical`, `supabase-events`, `pipe-heading-list` (static page of bold "Weekday, Month D | time | title" lines), or `static` |
| `search` | Provider search parameters: for `eventbrite` `{ place, query, pages }`; for `squarespace` `{ months, collectionId, bodies }` (`bodies: true` reads each event page's full text, since the month API's excerpt is often blank); for `drupal-event-list` `{ pages }` or `{ months }`; for `supabase-events` `{ months, titlePrefix }` |
| `file` | For `static`: path to the hand-maintained events JSON |
| `render` | `true` to use a headless browser for JS-rendered pages |
| `defaultLocation` | Fallback location, used only for events the crawl found no location for; a location parsed from the event always wins. Use a full street address so it can be geocoded. Leave unset for multi-branch library systems (see `config/branches.json`) |
| `enrichUrl` | For `pipe-heading-list`: a second page of book club meetings (`Meeting:`, `Book:`, `Summary:`). A meeting on the same date as a "book club" event adds the book to its title and the summary to its description; unmatched meetings become new events. Ignored if the page fails to load |
| `venueFromPage` | `true` for feeds that omit the venue (Meetup iCal, Broomfield's off-site events): fetch each event's own page and read the venue from its schema.org data. Only events with no location are fetched; generic venues such as "Denver,CO" are ignored |
| `excludeTitle` | A regex; events whose title matches are dropped (used for closure notices on the `ical` source) |
| `enabled` | `false` to skip this source |
| `timeoutMs` | Per-source fetch timeout override |

Most sources work with just `url` (and a `name`) â€” `type` defaults to `auto`,
which detects RSS vs HTML and extracts whatever structured data it finds. Reach
for the other types only when a site needs it (see the notes below).

### Hand-maintained events (`static`)

Some events aren't on any crawlable index â€” annual festivals, conventions, or
sites that block bots. Add those by hand in `config/static-events.json`; they're
normalized, deduped, and filtered alongside crawled events. Each needs at least
a `title` and an ISO `start`:

```json
{
  "events": [
    {
      "title": "Fort Collins Book Fest",
      "start": "2027-04-09T10:00:00",
      "end": "2027-04-11T17:00:00",
      "location": "Fort Collins Senior Center, Fort Collins, CO",
      "url": "https://focobookfest.org/",
      "source": "FoCo Book Fest",
      "enabled": true
    }
  ]
}
```

Set `"enabled": false` to keep an entry without including it. Past-dated events
are dropped automatically, so update the dates each year as they're announced.

#### Recurring events (`recurring`)

For events that repeat on a schedule, such as a monthly book club, add an entry
to the `recurring` array instead. Give it a `when` rule and the crawler expands
it into dated occurrences for the next `monthsAhead` months (default 6):

```json
{
  "recurring": [
    {
      "title": "All Genres Book Club",
      "when": "2nd Wednesday",
      "time": "19:00",
      "location": "The Corner Nook, 10421 S. Parker Rd, Parker, CO 80134",
      "url": "https://cornernookparker.com/",
      "source": "The Corner Nook",
      "exceptions": ["2026-12-09"]
    }
  ]
}
```

- `when`: the nth weekday of each month, such as `"2nd Wednesday"`,
  `"every fourth Tuesday"`, or `"1st Monday of the month"`. A 5th weekday skips
  months that don't have one.
- `time`: optional 24-hour local start time (`"19:00"`). Without it, the event
  is date-only and is stored as midnight.
- `durationMinutes`, `monthsAhead`, `exceptions` (dates to skip, `YYYY-MM-DD`),
  `enabled`, and `note` are also optional. Occurrences are generated fresh on
  every run, so there is nothing to update each month.

A malformed `when` or `time` fails the whole static source for that run, so
check the log line for the source after editing.

### JavaScript-rendered sources

Some sites (e.g. Shopify/Squarespace/Wix calendars) render events client-side,
so plain fetch returns little. Set `"render": true` on those sources. Playwright
is a dependency, but its browser binary must be installed once per machine:

```bash
npx playwright install chromium
```

Sources currently needing `render: true`: Little Blue Pigeon.
(The `bookmanager` and `eventbrite` provider sources drive the browser
themselves and don't use the `render` flag.)

### Snapshots

A **snapshot** is a committed copy of a source's raw events (`snapshots/<source>.json`).
When a source's live fetch fails (blocked, down, rate-limited), the crawl uses its
snapshot instead and logs `using snapshot from <date>`. This keeps sources that
block GitHub's servers, or that were briefly down, in the results. A snapshot older
than 14 days is flagged as stale in that log line.

```bash
npm run snapshot -- --all                    # capture every enabled source live
npm run snapshot -- --source "Spell Books"   # capture one (repeat --source for more)
```

Capturing fetches the source live and saves what it returns. A source that returns
**0 events never overwrites** an existing snapshot (the log says "existing snapshot
kept"), and a source that is blocked keeps its old snapshot, so a bad run cannot
erase good data. Commit the changed files under `snapshots/`. Snapshot events are
the raw extractor output, so `defaultLocation` and the branch table still apply to
them. Disable the fallback with `--no-fallback` when testing a source.

### Sites behind a Cloudflare challenge (snapshots and browser captures)

A few sites (Books Are Awesome, Sudden Fiction Books) show a "Just a moment..."
challenge that the headless browser can't pass, even from a home connection. Those
sources fall back to their committed **snapshot** (`snapshots/<name>.json`) when
the live fetch fails. To refresh a snapshot, capture the site in a real browser:

1. Open the site's events pages in your normal browser with the dev tools
   **Network** tab recording. Click through every page of the list (all
   `?page=N` pages, or each month you want).
2. Save the traffic: Network tab, "Save all as HAR". Put the `.har` anywhere.
3. Build the snapshot from it, then commit the changed file under `snapshots/`:

```bash
npm run snapshot -- --source "Books Are Awesome" --from-har path/to/books-are-awesome.har
# several at once: repeat --source and --from-har
```

`--from-har` reads only the saved pages, so no network is used. It works for
`drupal-event-list` sources (it reads both the list pages and the month-calendar
pages, and keeps the richer list data when an event is in both). Events from other
sites in the same capture are ignored. A capture only holds the pages you clicked,
so go through all the pages; the log shows how many events each snapshot got.
Other source types report that they don't support it yet.

### Client-rendered sites backed by a database (`supabase-events`)

Some small sites are JavaScript apps whose HTML contains no events: the page loads
them from a hosted database when it opens. FoCo Reading Club
(`focoreadingclub.com/events`) is one: its events are rows in a Supabase table.
If a site's events page is blank without JavaScript, open the browser's Network tab
and look for a `supabase.co/rest/v1/events` request.

```json
{
  "name": "FoCo Reading Club",
  "url": "https://focoreadingclub.com/events",
  "type": "supabase-events",
  "search": { "months": 6, "titlePrefix": "FoCo Reading Club" }
}
```

How it works (`src/lib/extract/supabase-events.js`), over plain HTTP with no browser:

1. It reads the events page and the site's own scripts to find the project address
   and the **public browser key** (Supabase's publishable key, built to be exposed
   to browsers and limited to reading by the table's access rules). It looks the key
   up on every run and nothing is stored in this repo, so a rotated key does not
   break the source. Only scripts from the site's own origin are read.
2. It fetches the active rows (`is_active = true`).
3. A **one-off** row has a `specific_date`. A **recurring** row has a
   `recurrence_rule`, which is expanded into dated events for the next `months`
   months (default 6) using the same rules the site itself uses, so the dates match
   what the site shows. Rules look like `LAST_SATURDAY`, `FIRST_WEDNESDAY`, or
   `FREQ=MONTHLY;INTERVAL=1;BYDAY=0;NTH=2;ANCHOR=2026-12-13` (`BYDAY` 0 = Sunday,
   `NTH` -1 = last; also `FREQ=WEEKLY`, `BYMONTHDAY`, `UNTIL`, `COUNT`). A rule it
   does not recognize is skipped with a warning on stderr, not guessed.

Things to know:

- **Titles** are often generic or all caps ("MORNING MEETUP"). The extractor
  title-cases all-caps titles and puts `titlePrefix` in front, which also gives the
  keyword filter a word to match (the club's name contains "Reading").
- **Venues are names only** ("Equinox Brewing, Fort Collins"), so the events get no
  map pin until the venue's address is added to `config/geocode-overrides.json` (see
  [Overrides](#overrides-configgeocode-overridesjson)). Add an entry when the club
  adds a venue.
- **Online events** (a venue naming Discord, Zoom, or "virtual") get `online: true`
  and no pin.
- If the site's script layout changes so the key can't be found, the source fails
  with a clear message and its snapshot is used.

### Eventbrite discovery

Eventbrite **retired their public event *search* API**, so there is no official
keyword/location search endpoint. The `eventbrite` source instead reads
Eventbrite's public search results page with the headless browser and parses the
`__SERVER_DATA__` JSON it embeds â€” no API key needed. Configure the search via
the source's `search` object:

```json
{
  "name": "Eventbrite (Denver books)",
  "url": "https://www.eventbrite.com/d/co--denver/books/",
  "type": "eventbrite",
  "search": { "place": "co--denver", "query": "books", "pages": 3 }
}
```

## Locations and map pins

Every event can carry a place: the original `location` text, plus a resolved
`venue`, `address`, coordinates (`lat`, `lng`), and an `online` flag. This is what
a "near me" feature needs. The rule throughout: **a place is never guessed.** An
event with no usable location stays without one, and the viewer flags it.

Locations are found in this order, and each step only fills what the previous one
left empty:

1. **The source itself.** Most extractors read a venue from the feed or page.
2. **LibNet/Communico venues** (Boulder, Aurora, Douglas County): the RSS feeds
   omit the venue, but the calendar's own JSON endpoint (`/eeventcaldata`, the same
   one used for seat counts) names it, e.g. `Main Library, Theater` or `Virtual`.
3. **`venueFromPage`** (Meetup, Broomfield's off-site events): the venue is read
   from each event page's schema.org data. Compass shows the placeholder "In the
   Community" for off-site events; the extractor drops it so the real venue
   (e.g. a brewery) is read from the page.
4. **`defaultLocation`** on the source, for sources that always happen in one place
   (a single bookstore, Gilpin's one library). Never overrides a parsed location.

Then two steps add coordinates, after events are normalized and deduped:

### Branch table for libraries (`config/branches.json`)

Library systems list many venues (branches, rooms), and a feed's venue string is
often a room name or a partial address. `config/branches.json` maps each system,
keyed by its **source name in `sources.json`**, to its branches:

```jsonc
{
  "systems": {
    "Denver Public Library": {
      "note": "where the data came from",
      "virtualNames": ["Virtual"],              // online venues: sets online:true, no pin
      "nonPlaceNames": ["Offsite: See Event Location Map"],  // not a place: left alone
      "branches": [
        {
          "name": "Sam Gary Branch Library",
          "aliases": ["Sam Gary"],              // exact alternative strings
          "contains": ["Sam Gary"],             // prefix/substring match, e.g. "Sam Gary Community Room"
          "address": "2961 Roslyn St, Denver, CO 80238",
          "lat": 39.75913, "lng": -104.90059,
          "geocodeAddress": "â€¦"                 // optional: address to geocode when maps know the building by another
        }
      ],
      "unmapped": [ { "name": "Large Computer Classroom", "events": 4 } ]  // seen, not yet mapped: a to-do list
    }
  }
}
```

A venue string resolves in this order: exact name or alias (case-insensitive), then
`virtualNames` / `nonPlaceNames`, then `contains` (if several branches match, the
one that appears **earliest** in the string wins, since the venue name leads).
Anything else is left unplaced. A resolved event gets `venue`, `address`, `lat`,
`lng`, and `placeVia: "branch table"`. The logic is in `src/lib/branches.js`.

**Adding or fixing a branch:** add it under its system, then run

```bash
node scripts/geocode-branches.mjs --dry-run   # preview coordinates for branches with null lat/lng
node scripts/geocode-branches.mjs             # write them
node scripts/geocode-branches.mjs --verify    # compare stored coordinates to the Census geocoder
```

The script fills only branches whose `lat`/`lng` are null and never overwrites
existing coordinates. For a building that no geocoder knows (a brand-new library),
set `lat`/`lng` by hand. `npm test` checks the table: system keys must be real
source names, every branch needs a street number and in-Colorado coordinates, and a
name, alias, or `contains` pattern can belong to only one branch in a system.
Entries in `unmapped` are venue strings seen in crawled events that still need an
address.

### Geocoding other events' addresses (`config/geocode-cache.json`)

Events from bookstores, breweries and Eventbrite carry an address in the location
text. The crawl pulls out a street address (it needs a house number and a
Colorado state or ZIP, so `Denver, CO` or a bare venue name is skipped), geocodes
it once, and remembers the answer in `config/geocode-cache.json`. **Commit this
file**: a known address makes no network call, which keeps the crawl fast and lets
it work when a geocoder is unreachable.

- **Providers:** the US Census geocoder first; OpenStreetMap Nominatim second, and
  only accepted when its result names the house number (otherwise it can return the
  middle of a long street, kilometres from the building). Results must fall inside
  Colorado.
- **Misses** are cached for 14 days; **network errors** are not cached, so they retry
  next run. After 3 errors in a row the run stops looking up addresses and the crawl
  carries on. `--no-geocode` turns lookups off entirely.
- Units are dropped before geocoding (`#110`, `Suite 100`), since geocoders reject them.

### Overrides (`config/geocode-overrides.json`)

For a location string that can't be geocoded as written, add an entry keyed by the
location text, lowercased with spaces collapsed:

```jsonc
{
  "the bookies": "2085 S Holly St, Denver, CO 80222",             // a venue name -> an address to geocode
  "richards-hart estate â€” west 28th avenue, wheat ridge, co 80214": {   // a known pin, no street number
    "lat": 39.7565, "lng": -105.05522, "address": "West 28th Avenue, Wheat Ridge, CO 80214"
  }
}
```

A string value is geocoded like any address. An object with `lat` and `lng` is used
as-is with no lookup (`placeVia: "override"`). Take coordinates from Google Maps or
the venue's own site.

### Checking the result

`npm run pipeline`, then `npm run dev` and use the viewer's **Location** chips and
**Places** tab (see [Viewer](#viewer)). `output/events.json` also records `places`
(branch-table results) and `geocoded` (address lookups) counts, so a regression in
coverage shows up in a diff.

## Output shape

```jsonc
{
  "generatedAt": "2026-10-12T17:00:00.000Z",
  "count": 94,
  "newCount": 12,        // events first seen in this run
  "existingCount": 82,   // events carried over from a prior run
  "places": { "placed": 2448, "online": 33, "unplaced": 13, "noLocation": 35 },   // branch-table results
  "geocoded": { "placed": 392, "fromCache": 32, "looked": 5, "missed": 0, "skipped": 35, "failed": 0, "overridden": 1 },
  "sources": [ /* per-source crawl report */ ],
  "events": [
    {
      "title": "Mah Jongg Workshop Series",
      "description": "Learn to play mah jongg...",
      "start": "2026-10-14T17:00:00",
      "end": "2026-10-14T19:00:00",
      "location": "1700 N Humboldt St â€” 1700 North Humboldt Street, Denver, CO 80218",
      "url": "https://www.eventbrite.com/e/...",
      "source": "Denver Book Society",
      "address": "1700 North Humboldt Street, Denver, CO 80218",  // resolved street address
      "lat": 39.74329,                // coordinates, only when the place is known
      "lng": -104.96961,
      "placeVia": "geocoded (census)",  // how: "branch table", "geocoded (census|nominatim)", or "override"
      // library events also get "venue": "Sam Gary Branch Library"; virtual events (a library's
      // "Virtual" venue, or a source that names Discord/Zoom) get "online": true and no coordinates.
      // All of these are absent when the place is unknown.
      "extractor": "jsonld",
      "soldOut": false,  // true/false when the source reports ticket availability, else null
      "seatsRemaining": 9,  // open seats/spots/tickets when the source reports a count, else null
      "firstSeen": "2026-10-12T17:00:00.000Z"  // the run this event first appeared in
    }
  ]
}
```

### Sold-out status and seats remaining

`soldOut` is `true` when the source says the event is full or tickets are gone,
`false` when it says there's room, and `null` when it says nothing. A full
event with a waitlist still counts as sold out. `seatsRemaining` is the number
of open seats/spots/tickets when the source gives a count, else `null`. When an
extractor gives only a count, `soldOut` is derived from it (0 = sold out).

| Source(s) | Where it comes from | soldOut | seatsRemaining |
|---|---|---|---|
| JSON-LD pages (`jsonld.js`): Eventbrite detail pages, so Eventbrite organizer sources and venue sites linking to Eventbrite | schema.org `offers[].availability`: `SoldOut` on every offer = sold out; any `InStock`/`LimitedAvailability`/`PreOrder` = on sale | yes | no |
| Eventbrite search (`eventbrite.js`) | Search results have no status, so one extra call per 50 events: `/api/v3/destination/events/?event_ids=â€¦&expand=ticket_availability` â†’ `is_sold_out` | yes | no |
| LibCal RSS (High Plains, Denver Public Library) (`rss.js`) | `<libcal:registrations>`, `<libcal:seats>` (total capacity), `<libcal:attending>`: seats âˆ’ attending | derived | yes |
| LibNet/Communico RSS (Boulder, Aurora, Douglas County) (`lib/libnet.js`) | The feed has none, so one extra call per source to the calendar's `/eeventcaldata` JSON, matched by the event id in the RSS link: `max_attendee` âˆ’ `total_registrants`, only when `allow_reg` and not third-party registration | derived | yes |
| BiblioCommons RSS (Jefferson County) (`bibliocommons.js`) | `<bc:registration_info>`: `is_full`, `capacity` âˆ’ `number_registered` (omitted = 0). Only when `is_required`; otherwise capacity is the room size | yes | yes |
| BiblioCommons JSON (Arapahoe) (`bibliocommons.js`) | Event node `isFull`, `numberRegistered`, and `definition.registrationInfo.cap` | yes | when capped |
| Luma (Cherry On Top) (`luma.js`) | `ticket_info.is_sold_out`, `ticket_info.spots_remaining` (null = no capacity) | yes | when capped |
| Acuity (Spell Books) (`acuity.js`) | `slotsAvailable` per class time | derived | yes |

Other sources leave both `null`. Checked and found nothing usable: Tockify,
Squarespace, Tribe (only a `ticketed` flag), Compass. **Wix** has
`registration.ticketing.soldOut`, but it is `true` on every event, including
ones whose page shows an open RSVP, so it is ignored. To add a source, set
`soldOut` and/or `seatsRemaining` on the raw events its extractor returns. When
dedupe merges two copies of an event, a known value from the dropped copy is
kept. LibNet lookups fail soft: the crawl log shows `seats:<n>` or
`seats: failed (...)` and the events keep their RSS data.

### New-vs-seen tracking

Each event carries a `firstSeen` stamp. On every crawl the tool reads the
previous `output/events.json`, carries forward `firstSeen` for events it has
seen before (matched by date + normalized title), and stamps genuinely new
events with the current run's time. The crawl prints a summary like:

```
Wrote 1438 upcoming event(s) from 17 source(s) to output/events.json
  153 NEW, 1285 already seen
```

In the viewer, each event shows an **Added \<date\>** tag, and events first seen
in the most recent run get a green **NEW** badge and a highlighted card. The
**New** tab lists just those latest-run events (it ignores the Include/Exclude
chips so nothing is hidden, though the Search box still narrows it).

## Tags and the local API

`npm run filter` also tags each kept event, using `config/tags.json`: a **kind**
per source (`library`, `bookstore`, `eventbrite`, `book-society`, ...), a kind for
the real venue when an event is listed on a platform like Eventbrite (the `hosts`
rules), and **topic** tags from content rules (`book-club`, `romance`, `free`,
`registration`, ...) that use the same matching as `filters.json`. The viewer's
**Tags** panel selects them. A source with no kind in `tags.json` is reported when
you run the filter ("Sources without a kind").

`npm run dev` also serves a small read-only JSON API on the same loopback port:

```
GET /api/events?set=filtered|all&tags=a,b&mode=any|all&not=c&q=text&limit=N
GET /api/tags?set=filtered|all
```

Tags exist only on the filtered set.

## Project layout

```
config/sources.json         editable source list (+ sources.schema.json)
config/filters.json         keyword filter config (+ filters.schema.json)
config/tags.json            source kinds, host rules and topic tags for filtered events
config/static-events.json   hand-maintained and recurring events (+ schema)
config/branches.json        library branch table: venue name -> address and coordinates
config/geocode-cache.json   remembered address -> coordinates lookups (commit this)
config/geocode-overrides.json  hand-set addresses/pins for venues that cannot be geocoded
snapshots/                  committed per-source fallback copies (see Snapshots)
src/index.js                CLI / orchestrator (crawl, venues, places, geocoding)
src/filter.js               CLI to produce a keyword-filtered, tagged events view
src/serve.js                loopback-only static server + JSON API for the viewer
src/lib/filter.js           keyword matching logic
src/lib/tags.js             source / host / topic tagging
src/lib/tag-query.js        tag and text queries for the local API
src/lib/fetch.js            HTTP fetch + lazy Playwright render
src/lib/html.js             dependency-free HTML helpers + card segmentation
src/lib/links.js            per-event detail-link discovery
src/lib/dates.js            freeform + RFC-822 date parsing
src/lib/recurrence.js       expands recurring events (static rules and calendar-app rules)
src/lib/normalize.js        normalize / dedupe / upcoming-filter / sort
src/lib/snapshot.js         read/write the per-source snapshots
src/lib/har.js              read browser captures (HAR) for --from-har
src/lib/libnet.js           LibNet/Communico seat counts and venues
src/lib/page-venue.js       venue from each event's own page (venueFromPage)
src/lib/branches.js         resolve a venue to a branch; add place fields to events
src/lib/geocode.js          extract street addresses and geocode them with a cache
src/lib/extract/index.js    per-page router: RSS > JSON-LD > heuristic
src/lib/extract/*.js        one extractor per platform: rss, jsonld, heuristic, and the
                            providers (bookmanager, tribe, eventbrite, bibliocommons, wix,
                            tockify, luma, compass, drupal-event-list, ical, squareonline,
                            acuity, squarespace-events, supabase-events, pipe-heading-list, static)
src/lib/env.js              dependency-free .env loader
scripts/check.mjs           syntax-check every module (npm run check)
scripts/geocode-branches.mjs  fill/verify branch coordinates
test/*.test.mjs             unit tests (npm test)
web/index.html              events viewer (tabs, filters, location checking)
.env.example                template for secrets (copy to .env, gitignored)
output/events.json          generated result (gitignored)
output/events-filtered.json generated filtered + tagged result (gitignored)
```

## Testing

```bash
npm test          # node --test over test/*.test.mjs; no network or browser needed
npm run check     # syntax-check every .js/.mjs under src/, test/ and scripts/
```

Tests use mocked network calls and the committed config, so they also catch a
broken `branches.json` or `filters.json`. There are tests for each feature area
(filters, tags, snapshots, HAR import, iCal, sold-out/seats, LibNet venues,
venue-from-page, branches, geocoding, Compass, Supabase events and recurrence rules). When you add a feature, add tests
beside it.

## Used by the website

The `pleasereadsomething` website's deploy workflow checks out this repo, runs
`npm run pipeline`, and copies `output/events-filtered.json` into the site with its
`sync:events` script. So **a change merged to `main` here changes what the live
site gets at its next crawl** (every 3rd night, and on every push to the site
repo). The site copies events as-is and ignores fields it does not use, so adding
event fields is safe. Removing or renaming a field the site reads (`title`,
`description`, `start`, `end`, `location`, `url`, `source`, `soldOut`, `seatsRemaining`, `tags`)
is not.

## Notes & limitations

## Notes & limitations

- Image/flyer OCR and Instagram are intentionally out of scope for now; the
  extractor interface leaves room to add them as additional source types later.
- Heuristic extraction is conservative by design (prefers missing an event over
  inventing one), so some unusual page layouts may yield fewer events.
- Dates without an explicit year are assumed to be the nearest future
  occurrence. An event that already happened this year therefore appears dated next
  year until the source drops it.
- Events with no usable location (city-only festivals, "Offsite" placeholders, hosts
  who never set a venue) stay unplaced on purpose; add a `geocode-overrides.json`
  entry if you know the place.
- The branch table covers the libraries in `config/branches.json`; a few venue
  strings are still listed under `unmapped` there.
