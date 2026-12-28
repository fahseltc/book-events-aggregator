// Resolve an event's venue string to a branch in config/branches.json.
//
// Match order for one library system:
//   1. exact (case-insensitive) match on a branch name or alias
//   2. the venue is listed as virtual (`virtualNames`) or as not a place (`nonPlaceNames`)
//   3. a branch whose `contains` pattern occurs in the string; if several do, the one
//      that appears EARLIEST in the string wins (the venue name leads the string, and
//      multi-venue strings like "Library, Makerspace" resolve to the first venue)
// Anything else is unresolved (null): callers must not guess a place.

const norm = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Add place fields to events whose source is in the branch table, in place:
 *   venue    the branch name
 *   address  the branch street address
 *   lat/lng  the branch coordinates (only when the table has them)
 *   online   true when the venue is a virtual one
 * Events that already carry lat/lng, have no location, or whose venue is not in the
 * table are left untouched: a place is never guessed.
 * @param {object[]} events  normalized events (need `source` and `location`)
 * @param {{ systems: Record<string, any> }} table
 * @returns {{ placed: number, online: number, unplaced: number, noLocation: number }}
 */
export function placeEvents(events, table) {
  const stats = { placed: 0, online: 0, unplaced: 0, noLocation: 0 };
  for (const ev of events) {
    if (!table.systems || !table.systems[ev.source]) continue;
    if (ev.lat != null && ev.lng != null) continue;
    if (!ev.location) {
      stats.noLocation++;
      continue;
    }
    const r = resolveBranch(table, ev.source, ev.location);
    if (!r) {
      stats.unplaced++;
    } else if (r.kind === 'virtual') {
      ev.online = true;
      stats.online++;
    } else if (r.kind === 'branch') {
      ev.venue = r.branch.name;
      ev.address = r.branch.address;
      if (r.branch.lat != null && r.branch.lng != null) {
        ev.lat = r.branch.lat;
        ev.lng = r.branch.lng;
        ev.placeVia = 'branch table';
        stats.placed++;
      } else {
        stats.unplaced++;
      }
    }
  }
  return stats;
}

/**
 * @param {{ systems: Record<string, any> }} table  parsed branches.json
 * @param {string} system  source name (a key of table.systems)
 * @param {string} venue   location string from the event
 * @returns {{ kind: 'branch', branch: object, via: 'exact'|'contains' } | { kind: 'virtual'|'nonPlace' } | null}
 */
export function resolveBranch(table, system, venue) {
  const sys = table.systems && table.systems[system];
  if (!sys || !venue) return null;
  const v = norm(venue);
  const branches = sys.branches || [];

  for (const b of branches) {
    if ([b.name, ...(b.aliases || [])].some((n) => norm(n) === v)) return { kind: 'branch', branch: b, via: 'exact' };
  }
  if ((sys.virtualNames || []).some((n) => norm(n) === v)) return { kind: 'virtual' };
  if ((sys.nonPlaceNames || []).some((n) => norm(n) === v)) return { kind: 'nonPlace' };

  let best = null;
  for (const b of branches) {
    for (const pat of b.contains || []) {
      const at = v.indexOf(norm(pat));
      if (at !== -1 && (!best || at < best.at)) best = { at, branch: b };
    }
  }
  return best ? { kind: 'branch', branch: best.branch, via: 'contains' } : null;
}
