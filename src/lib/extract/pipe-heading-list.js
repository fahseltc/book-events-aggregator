// "Pipe heading" event list (Ampersands Books, Superior CO; a WordPress page).
//
// The events page is plain static HTML with no calendar plugin. Each event is
// one paragraph that starts with a bold line in the form
//   <strong>Wednesday, January 6 | 6 pm | fiction book club</strong>
// optionally followed by <br> and a description (which may hold a ticket link).
// Paragraphs without that bold line are ignored.
import { fetchHtml } from '../fetch.js';
import { parseEventDate } from '../dates.js';
import { decodeEntities } from '../html.js';

const HEADING_RE = /<strong>\s*([^<|]*?\d[^<|]*?)\s*\|\s*([^<|]+?)\s*\|\s*([^<]+?)\s*<\/strong>/i;

/**
 * @param {object} source  uses source.url, source.name, source.defaultLocation
 * @param {{ now?: Date, timeoutMs?: number }} ctx
 * @returns {Promise<import('../types.js').RawEvent[]>}
 */
export async function extractFromPipeHeadingList(source, ctx = {}) {
  const now = ctx.now || new Date();
  const { html, status } = await fetchHtml(source.url, { timeoutMs: ctx.timeoutMs });
  if (status >= 400) throw new Error(`HTTP ${status} from ${source.url}`);

  const out = [];
  for (const m of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const para = m[1];
    const h = para.match(HEADING_RE);
    if (!h) continue;
    const [whole, dateText, timeText, rawTitle] = h;
    const start = parseEventDate(`${clean(dateText)} ${clean(timeText)}`, { now });
    if (!start) continue;
    const title = clean(rawTitle);
    if (!title) continue;
    const description = clean(para.slice(para.indexOf(whole) + whole.length).replace(/<br\s*\/?>/gi, ' '));
    const link = para.match(/<a\b[^>]*href="([^"]+)"/i);
    out.push({
      title,
      description,
      start,
      end: undefined,
      location: source.defaultLocation || undefined,
      url: link ? decodeEntities(link[1]) : source.url,
      sourceName: source.name,
      sourceUrl: source.url,
      extractor: 'pipe-heading-list',
    });
  }
  if (source.enrichUrl) {
    try {
      await enrichFromBookClubs(out, source, { now, timeoutMs: ctx.timeoutMs });
    } catch {
      // Optional enrichment: the events from the main page stand on their own.
    }
  }
  return out;
}

// Optional second page (source.enrichUrl) listing book club meetings, each as
//   <strong>january fiction book club</strong> ... <strong>Meeting: </strong>Wednesday, January 6 at 6 p.m.
//   <strong>Book: </strong><em>Title</em> by Author ... <strong>Summary: </strong>text
// A meeting on the same date as an event with "book club" in its title adds the
// book to that title and the summary to its description. A meeting with no
// matching event is added as a new event.
async function enrichFromBookClubs(events, source, { now, timeoutMs }) {
  const { html, status } = await fetchHtml(source.enrichUrl, { timeoutMs });
  if (status >= 400) return;
  const re = /<strong>([^<]*book club[^<]*)<\/strong>|<strong>\s*Meeting:\s*<\/strong>([^<]*)|<strong>\s*Book:\s*<\/strong>([\s\S]*?)<\/p>|<strong>\s*Summary:\s*<\/strong>([\s\S]*?)<\/p>/gi;
  const clubs = [];
  let cur = null;
  let heading;
  for (const m of html.matchAll(re)) {
    if (m[1] !== undefined) heading = clean(m[1]);
    else if (m[2] !== undefined) {
      cur = { heading, start: parseEventDate(clean(m[2]), { now }) };
      clubs.push(cur);
    } else if (cur && m[3] !== undefined) cur.book = clean(m[3]);
    else if (cur && m[4] !== undefined) cur.summary = clean(m[4]);
  }
  for (const club of clubs) {
    if (!club.start || !club.book) continue;
    const kind = (club.heading || 'book club').replace(/^(january|february|march|april|may|june|july|august|september|october|november|december)\s+/i, '');
    const day = club.start.slice(0, 10);
    const ev = events.find((e) => e.start.slice(0, 10) === day && /book club/i.test(e.title));
    if (ev) {
      ev.title = `${ev.title}: ${club.book}`;
      ev.description = [club.summary, ev.description].filter(Boolean).join(' ');
    } else {
      events.push({
        title: `${kind}: ${club.book}`,
        description: club.summary,
        start: club.start,
        end: undefined,
        location: source.defaultLocation || undefined,
        url: source.enrichUrl,
        sourceName: source.name,
        sourceUrl: source.url,
        extractor: 'pipe-heading-list',
      });
    }
  }
}

function clean(v) {
  if (v == null) return undefined;
  const t = decodeEntities(String(v).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return t || undefined;
}
