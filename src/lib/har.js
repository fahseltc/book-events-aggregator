// Read HTML pages out of browser capture files (HAR).
//
// When a site's Cloudflare challenge stops our headless browser, the way through is
// a real browser: open the site, click through its events pages, and save the
// traffic (browser dev tools > Network > "Save all as HAR"). This turns that file
// back into pages the extractors can parse.
import { readFile } from 'node:fs/promises';

/**
 * @param {string} file  path to a .har file
 * @returns {Promise<{ url: string, html: string }[]>}  successful HTML responses that
 *   carry a body, in the order they were captured. Images, scripts, JSON and failed
 *   requests are skipped.
 */
export async function readHarPages(file) {
  const har = JSON.parse(await readFile(file, 'utf8'));
  const pages = [];
  for (const entry of har?.log?.entries ?? []) {
    const res = entry.response;
    const content = res?.content;
    if (!content?.text || res.status !== 200) continue;
    if (!/^text\/html/i.test(content.mimeType ?? '')) continue;
    const html = content.encoding === 'base64' ? Buffer.from(content.text, 'base64').toString('utf8') : content.text;
    pages.push({ url: entry.request.url, html });
  }
  return pages;
}
