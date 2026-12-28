// Venue-from-event-page: parsing Meetup-style JSON-LD and filling only missing locations.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { venueFromHtml, addVenueFromEventPage } from '../src/lib/page-venue.js';
import { extractAddress } from '../src/lib/geocode.js';

const page = (location) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Event', name: 'x', location })}</script></head></html>`;

describe('venueFromHtml', () => {
  test('a named place with a street gives "Name — street" and city/state when missing', () => {
    const html = page({ '@type': 'Place', name: 'MATTER Ltd.', address: { streetAddress: '2134 Market St, Denver, CO', addressLocality: 'Denver', addressRegion: 'CO' } });
    assert.equal(venueFromHtml(html), 'MATTER Ltd. \u2014 2134 Market St, Denver, CO');
  });

  test('adds locality and region when the street field has only the street', () => {
    const html = page({ name: 'Cafe', address: { streetAddress: '10 Main St', addressLocality: 'Denver', addressRegion: 'CO' } });
    assert.equal(venueFromHtml(html), 'Cafe \u2014 10 Main St, Denver, CO');
  });

  test('collapses the doubled comma Meetup produces', () => {
    const html = page({ name: 'Room For Friends Wine Bar', address: { streetAddress: '846 Santa Fe Drive,, Denver, CO' } });
    assert.equal(venueFromHtml(html), 'Room For Friends Wine Bar \u2014 846 Santa Fe Drive, Denver, CO');
  });

  test('the result is something the geocoder can extract an address from', () => {
    const html = page({ name: 'Room For Friends Wine Bar', address: { streetAddress: '846 Santa Fe Drive,, Denver, CO' } });
    assert.equal(extractAddress(venueFromHtml(html)), '846 Santa Fe Drive, Denver, CO');
  });

  test('a generic city/state venue is ignored', () => {
    const html = page({ name: 'Denver,CO', address: { streetAddress: 'Denver,CO, Denver,CO, CO', addressLocality: 'Denver,CO', addressRegion: 'CO' } });
    assert.equal(venueFromHtml(html), null);
  });

  test('a venue with no name and no street gives null; a name with no street gives the name', () => {
    assert.equal(venueFromHtml(page({ address: { addressLocality: 'Denver', addressRegion: 'CO' } })), null);
    assert.equal(venueFromHtml(page({ name: 'Corner House Pizza', address: { addressLocality: 'Denver' } })), 'Corner House Pizza');
  });

  test('pages without Event JSON-LD, or with bad JSON, give null', () => {
    assert.equal(venueFromHtml('<html></html>'), null);
    assert.equal(venueFromHtml('<script type="application/ld+json">{nope</script>'), null);
    assert.equal(venueFromHtml(undefined), null);
  });
});

describe('addVenueFromEventPage', () => {
  const html = page({ name: 'MATTER Ltd.', address: { streetAddress: '2134 Market St, Denver, CO' } });
  const ok = async () => ({ html, status: 200 });

  test('fills only events with no location and a URL', async () => {
    const events = [
      { url: 'https://x.test/1' },
      { url: 'https://x.test/2', location: 'Already set' },
      { title: 'no url' },
    ];
    const s = await addVenueFromEventPage(events, { fetchPage: ok, delayMs: 0 });
    assert.equal(events[0].location, 'MATTER Ltd. \u2014 2134 Market St, Denver, CO');
    assert.equal(events[1].location, 'Already set');
    assert.equal(events[2].location, undefined);
    assert.deepEqual(s, { filled: 1, checked: 1, failed: 0 });
  });

  test('HTTP errors and thrown errors count as failed and leave the event alone', async () => {
    const events = [{ url: 'https://x.test/404' }, { url: 'https://x.test/boom' }];
    const s = await addVenueFromEventPage(events, {
      delayMs: 0,
      fetchPage: async (u) => { if (u.endsWith('boom')) throw new Error('x'); return { html: '', status: 404 }; },
    });
    assert.equal(events[0].location, undefined);
    assert.equal(events[1].location, undefined);
    assert.equal(s.failed, 2);
  });
});
