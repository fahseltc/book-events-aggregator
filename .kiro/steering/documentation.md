# Documentation in this repo

This repo is used by the pleasereadsomething website's deploy workflow, and its
README is the main reference for how sources, filters, and locations work. Update
the docs in the same change as any big change or feature (see the global
"Keep documentation current" rule). Specifically:

## Where each kind of change is documented

| If you change... | Update |
|---|---|
| A CLI flag or npm script | README "Usage" and the "Options" table; the `--help` text in `src/index.js` / `src/filter.js` |
| A source type, or a field on a source in `config/sources.json` | README "Configuring sources" (the `type` list and field table) **and** `config/sources.schema.json` (`type` enum, property description). The schema has `additionalProperties: false`, so a field missing there is flagged as an error in editors |
| Filter or tag behavior (`config/filters.json`, `config/tags.json`, `src/lib/filter.js`, `src/lib/tags.js`) | README "Filtering by keyword", "Tuning the filter", "Tags and the local API"; `config/filters.schema.json` |
| Event fields (anything added to or removed from an event) | README "Output shape" example and the field notes; the "Used by the website" section if the website reads the field; `AggregatorEvent` in the website repo's `src/lib/events.ts` if it should use it |
| Location handling (`src/lib/branches.js`, `geocode.js`, `page-venue.js`, `libnet.js`, `config/branches.json`, `config/geocode-*.json`) | README "Locations and map pins"; the `_readme` in `config/branches.json` and `config/geocode-overrides.json`; the tests in `test/branches.test.mjs` and `test/geocode.test.mjs` |
| The viewer (`web/index.html`, `src/serve.js`) | README "Viewer" and "Tags and the local API" |
| Snapshots or the Cloudflare fallback | README "Snapshots" and "Sites behind a Cloudflare challenge" |
| A new file or directory | README "Project layout" |
| Anything that affects the website's crawl (`npm run pipeline`, output files, new network calls, new required files) | README "Used by the website" |

## Checks before you finish

- `npm test` and `npm run check` pass.
- The README still has no references to removed commands or options. For example
  the viewer is started with `npm run dev`; there is no `npm run serve`.
- New config files are committed. The pipeline imports some of them, and CI runs
  from a clean checkout.
- Mention which docs changed in the summary.
