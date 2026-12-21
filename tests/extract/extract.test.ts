import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';
import { canonicalFromLinkHeader, canonicalTargets } from '../../src/extract/canonical.ts';
import { countWords } from '../../src/extract/content.ts';
import { extractJsonLd } from '../../src/extract/jsonld.ts';
import { extractPage } from '../../src/extract/page.ts';
import {
  buildRobotsInfo,
  formatRobotsRules,
  parseMetaRobots,
  parseXRobotsTag,
} from '../../src/extract/robots.ts';
import type { Headers } from '../../src/types.ts';

const PAGE = 'https://site.test/routes/a';
const IGNORE = ['.price', '.seats', '.live-note', '.deal-box', '.stamp'];

function page(head: string, body = '<main><h1>Title</h1></main>', headers: Headers = {}) {
  return extractPage(`<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`, headers, PAGE, IGNORE);
}

const meta = (content: string, name = 'robots') => parseMetaRobots([{ name, content }]);

describe('robots: meta tag', () => {
  it('treats a missing tag, an empty tag, "index, follow" and "all" as the same', () => {
    const none = parseMetaRobots([]);
    expect(meta('index, follow')).toEqual(none);
    expect(meta('')).toEqual(none);
    expect(meta('all')).toEqual(none);
    expect(meta('INDEX,FOLLOW')).toEqual(none);
  });

  it('ignores case, order and spacing', () => {
    const expected = meta('noindex, nofollow');
    expect(meta('NOFOLLOW,NOINDEX')).toEqual(expected);
    expect(meta('  NoIndex ,   NoFollow  ')).toEqual(expected);
    expect(meta('nofollow, noindex, nofollow')).toEqual(expected);
  });

  it('reads "none" as "noindex, nofollow"', () => {
    expect(meta('none')).toEqual(meta('noindex, nofollow'));
  });

  it('tells noindex and nofollow apart', () => {
    expect(meta('noindex')['*']).toMatchObject({ noindex: true, nofollow: false });
    expect(meta('index, nofollow')['*']).toMatchObject({ noindex: false, nofollow: true });
  });

  it('keeps other directives, sorted', () => {
    expect(meta('noarchive, max-snippet: 20, NOIMAGEINDEX')['*']?.other).toEqual([
      'max-snippet:20',
      'noarchive',
      'noimageindex',
    ]);
  });

  it('keeps googlebot rules apart from general rules and merges repeated tags', () => {
    const rules = parseMetaRobots([
      { name: 'robots', content: 'nofollow' },
      { name: 'GoogleBot', content: 'noindex' },
      { name: 'robots', content: 'noarchive' },
    ]);
    expect(rules).toEqual({
      '*': { noindex: false, nofollow: true, other: ['noarchive'] },
      googlebot: { noindex: true, nofollow: false, other: [] },
    });
  });
});

describe('robots: X-Robots-Tag header', () => {
  it('reads repeated headers', () => {
    expect(parseXRobotsTag(['noindex', 'nofollow'])).toEqual(parseXRobotsTag(['noindex, nofollow']));
  });

  it('reads bot-specific rules', () => {
    expect(parseXRobotsTag(['googlebot: noindex, nofollow', 'otherbot: noindex', 'noarchive'])).toEqual({
      '*': { noindex: false, nofollow: false, other: ['noarchive'] },
      googlebot: { noindex: true, nofollow: true, other: [] },
      otherbot: { noindex: true, nofollow: false, other: [] },
    });
  });

  it('does not mistake a directive with a value for a bot name', () => {
    expect(parseXRobotsTag(['max-snippet: 50', 'unavailable_after: 25 Jun 2027 15:00:00 PST'])).toEqual({
      '*': {
        noindex: false,
        nofollow: false,
        other: ['max-snippet:50', 'unavailable_after:25 jun 2027 15:00:00 pst'],
      },
    });
  });

  it('treats "all" and an empty header as no rules', () => {
    expect(parseXRobotsTag(['all'])).toEqual({});
    expect(parseXRobotsTag([''])).toEqual({});
    expect(parseXRobotsTag(['googlebot: index, follow'])).toEqual({});
  });
});

describe('robots: combined result', () => {
  it('stores the two sources separately', () => {
    const info = buildRobotsInfo([{ name: 'robots', content: 'index, follow' }], ['noindex']);
    expect(info.meta).toEqual({});
    expect(info.header).toEqual({ '*': { noindex: true, nofollow: false, other: [] } });
    expect(info.combined).toEqual({ noindex: true, nofollow: false });
  });

  it('lets the most restrictive rule win over both sources', () => {
    const info = buildRobotsInfo([{ name: 'robots', content: 'nofollow' }], ['googlebot: noindex']);
    expect(info.combined).toEqual({ noindex: true, nofollow: true });
  });

  it('does not let a rule for another bot change the result for Google', () => {
    const info = buildRobotsInfo([], ['otherbot: noindex']);
    expect(info.combined).toEqual({ noindex: false, nofollow: false });
    expect(info.header['otherbot']?.noindex).toBe(true);
  });

  it('formats rules for people', () => {
    expect(formatRobotsRules({})).toBe('index, follow');
    expect(formatRobotsRules(parseXRobotsTag(['googlebot: none', 'noarchive']))).toBe(
      'noarchive; googlebot: noindex, nofollow',
    );
  });
});

describe('page fields', () => {
  it('reads robots meta tags and the header from a page', () => {
    const fields = page('<meta name="ROBOTS" content="NOINDEX"><meta name="googlebot" content="nofollow">', undefined, {
      'x-robots-tag': ['noarchive'],
    });
    expect(fields.robots.meta).toEqual({
      '*': { noindex: true, nofollow: false, other: [] },
      googlebot: { noindex: false, nofollow: true, other: [] },
    });
    expect(fields.robots.header).toEqual({ '*': { noindex: false, nofollow: false, other: ['noarchive'] } });
    expect(fields.robots.combined).toEqual({ noindex: true, nofollow: true });
  });

  it('gives the same title for different entities and whitespace', () => {
    const a = page('<title>Ferries, Buses &amp; Island Transfers | TripAsia</title>');
    const b = page('<title>\n  Ferries, Buses &#38;   Island&nbsp;Transfers\t| TripAsia\n</title>');
    const c = page('<title>Ferries, Buses &#x26; Island Transfers | TripAsia</title>');
    expect(a.title).toBe('Ferries, Buses & Island Transfers | TripAsia');
    expect(b.title).toBe(a.title);
    expect(c.title).toBe(a.title);
  });

  it('reports a missing or empty title as null, and ignores titles inside SVG', () => {
    expect(page('').title).toBeNull();
    expect(page('<title>  </title>').title).toBeNull();
    expect(page('', '<main><svg><title>Logo</title></svg><h1>X</h1></main>').title).toBeNull();
  });

  it('lists every H1, including empty ones', () => {
    expect(page('', '<main><h1 class="a">One &amp; only</h1></main>').h1).toEqual(['One & only']);
    expect(page('', '<main><h1>One</h1><h1> Two\n words </h1></main>').h1).toEqual(['One', 'Two words']);
    expect(page('', '<main><h1>  </h1></main>').h1).toEqual(['']);
    expect(page('', '<main><h2>No heading</h2></main>').h1).toEqual([]);
  });

  it('reads the meta description', () => {
    expect(page('<meta name="description" content=" Compare  buses ">').metaDescription).toBe('Compare buses');
    expect(page('<meta name="description" content="">').metaDescription).toBeNull();
    expect(page('').metaDescription).toBeNull();
  });
});

describe('canonical', () => {
  it('resolves a relative canonical to the same target as the absolute form', () => {
    const absolute = page(`<link rel="canonical" href="${PAGE}">`);
    const relative = page('<link rel="canonical" href="/routes/a">');
    const upper = page('<LINK REL="Canonical" HREF="HTTPS://SITE.TEST/routes/a">');
    expect(canonicalTargets(absolute.canonical)).toEqual([PAGE]);
    expect(canonicalTargets(relative.canonical)).toEqual([PAGE]);
    expect(canonicalTargets(upper.canonical)).toEqual([PAGE]);
  });

  it('keeps trailing slash, path case and query string significant', () => {
    const targets = (href: string) => canonicalTargets(page(`<link rel="canonical" href="${href}">`).canonical);
    expect(targets('/routes/a/')).toEqual([`${PAGE}/`]);
    expect(targets('/Routes/A')).toEqual(['https://site.test/Routes/A']);
    expect(targets('/routes/a?ref=1')).toEqual([`${PAGE}?ref=1`]);
  });

  it('lists duplicates, missing and empty canonicals', () => {
    const two = page('<link rel="canonical" href="/routes/a"><link rel="canonical" href="/routes/b">');
    expect(two.canonical.html).toHaveLength(2);
    expect(canonicalTargets(two.canonical)).toEqual(['https://site.test/routes/a', 'https://site.test/routes/b']);
    expect(page('<link rel="stylesheet" href="/x.css">').canonical.html).toEqual([]);
    expect(page('<link rel="canonical" href="">').canonical.html).toEqual([{ raw: '', resolved: null }]);
  });

  it('ignores a canonical in the body', () => {
    expect(page('', '<main><link rel="canonical" href="/elsewhere"><h1>X</h1></main>').canonical.html).toEqual([]);
  });

  it('reads the HTTP Link header, including several links and repeated headers', () => {
    expect(
      canonicalFromLinkHeader(
        ['</x.css>; rel=preload; as=style, </routes/a>; rel="canonical"', '<https://site.test/other>; REL=Canonical'],
        PAGE,
      ),
    ).toEqual([
      { raw: '/routes/a', resolved: PAGE },
      { raw: 'https://site.test/other', resolved: 'https://site.test/other' },
    ]);
    const fields = page(`<link rel="canonical" href="${PAGE}">`, undefined, { link: ['</routes/b>; rel="canonical"'] });
    expect(fields.canonical.header).toEqual([{ raw: '/routes/b', resolved: 'https://site.test/routes/b' }]);
    expect(canonicalTargets(fields.canonical)).toHaveLength(2);
  });
});

describe('JSON-LD', () => {
  const ld = (json: string) => `<script type="application/ld+json">${json}</script>`;

  it('collects every @type, including nested ones, arrays and @graph', () => {
    const info = extractJsonLd(
      load(
        ld('{"@context":"https://schema.org","@type":"FAQPage","mainEntity":[{"@type":"Question","acceptedAnswer":{"@type":"Answer"}}]}') +
          ld('{"@graph":[{"@type":["Article","NewsArticle"]},{"@type":"BreadcrumbList"}]}'),
      ),
    );
    expect(info.blocks).toEqual([
      { valid: true, types: ['Answer', 'FAQPage', 'Question'] },
      { valid: true, types: ['Article', 'BreadcrumbList', 'NewsArticle'] },
    ]);
    expect(info.invalidCount).toBe(0);
    expect(info.types).toEqual(['Answer', 'Article', 'BreadcrumbList', 'FAQPage', 'NewsArticle', 'Question']);
  });

  it('marks a block that does not parse as invalid and keeps the others', () => {
    const info = extractJsonLd(load(ld('{"@type":"FAQPage",}') + ld('{"@type":"BreadcrumbList"}') + ld('')));
    expect(info.blocks.map((block) => block.valid)).toEqual([false, true, false]);
    expect(info.invalidCount).toBe(2);
    expect(info.types).toEqual(['BreadcrumbList']);
  });

  it('gives the same result when only text inside changes', () => {
    const a = extractJsonLd(load(ld('{"@type":"Question","name":"How long?"}')));
    const b = extractJsonLd(load(ld('{\n  "name": "How far?",\n  "@type": "Question"\n}')));
    expect(a).toEqual(b);
  });

  it('ignores other scripts', () => {
    const info = extractJsonLd(load('<script>window.x = {"nonce":"abc"};</script><script type="text/javascript">1</script>'));
    expect(info.blocks).toEqual([]);
  });
});

describe('content size', () => {
  const body = (price: string, seats: string, viewers: string, stamp: string) => `
    <header><p>Site navigation words that are outside main</p></header>
    <main>
      <h1>Bangkok to Pattaya</h1>
      <div class="deal-box">Deal of the hour: ${price} to anywhere, ends soon</div>
      <p>Buses run all day from the Eastern Bus Terminal.</p>
      <p class="live-note">${viewers} people looked at this route in the last hour</p>
      <table><tr><td>Coral Coast Bus</td><td class="price">${price}</td><td><span class="seats low">${seats}</span></td></tr></table>
      <script>var nonce = "${stamp}";</script><style>.x { color: red }</style>
    </main>
    <footer><span class="stamp">Page generated ${stamp}</span></footer>`;

  it('counts words in main only, without ignored selectors, scripts or styles', () => {
    const $ = load(body('฿120', '33 seats left', '20', 'abc'));
    // "Bangkok to Pattaya" (3) + the sentence (9) + "Coral Coast Bus" (3)
    expect(countWords($, IGNORE)).toBe(15);
  });

  it('does not change with prices, seats, visitor counts or request stamps', () => {
    const a = countWords(load(body('฿120', '33 seats left', '20', 'abc')), IGNORE);
    const b = countWords(load(body('from ฿1,490 per car', 'Only 2 seats left today', '1 204', 'x y z')), IGNORE);
    expect(b).toBe(a);
  });

  it('does not change with card order', () => {
    const cards = ['<a class="card"><b>Bangkok</b> to Chiang Mai</a>', '<a class="card">Hanoi to <b>Sapa</b></a>'];
    const a = countWords(load(`<main>${cards.join('')}</main>`), IGNORE);
    const b = countWords(load(`<main>${[...cards].reverse().join('')}</main>`), IGNORE);
    expect(a).toBe(7);
    expect(b).toBe(a);
  });

  it('counts words in neighbouring elements separately and skips bare symbols', () => {
    expect(countWords(load('<main><b>Bus</b><span>2h 30m</span><span>→</span><span>·</span></main>'), [])).toBe(3);
  });

  it('falls back to the body when there is no main element', () => {
    expect(countWords(load('<body><p>four words right here</p></body>'), IGNORE)).toBe(4);
  });

  it('sees a collapse', () => {
    expect(countWords(load('<main><h1>Bangkok to Pattaya</h1></main>'), IGNORE)).toBe(3);
    expect(countWords(load('<main></main>'), IGNORE)).toBe(0);
  });
});

describe('internal links', () => {
  it('lists same-host targets once, absolute, without fragments or the page itself', () => {
    const fields = page(
      '',
      `<nav><a href="/">Home</a><a href="https://site.test/about#team">About</a><a href="/about">About again</a></nav>
       <main><h1>X</h1>
         <a href="/routes/a">self</a><a href="#top">self fragment</a><a href="b">relative</a>
         <a href="https://elsewhere.test/x">external</a><a href="mailto:a@site.test">mail</a><a>no href</a>
       </main>`,
    );
    expect(fields.internalLinks).toEqual(['https://site.test/', 'https://site.test/about', 'https://site.test/routes/b']);
  });

  it('respects <base href>', () => {
    const fields = page('<base href="/guides/">', '<main><h1>X</h1><a href="trains">Trains</a></main>');
    expect(fields.internalLinks).toEqual(['https://site.test/guides/trains']);
  });
});
