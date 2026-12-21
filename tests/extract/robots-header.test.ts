import { describe, expect, it } from 'vitest';
import { combineRobots, parseMetaRobots, parseXRobotsTag } from '../../src/extract/robots.ts';

const rule = (over: Partial<{ noindex: boolean; nofollow: boolean; other: string[] }>) => ({ noindex: false, nofollow: false, other: [], ...over });

describe('X-Robots-Tag: several crawlers in one value', () => {
  it('gives each crawler its own rules', () => {
    const header = parseXRobotsTag(['bingbot: noindex, googlebot: noindex']);
    expect(header).toEqual({ bingbot: rule({ noindex: true }), googlebot: rule({ noindex: true }) });
    expect(combineRobots({}, header)).toEqual({ noindex: true, nofollow: false });
  });

  it('keeps a directive with the crawler named before it', () => {
    expect(parseXRobotsTag(['googlebot: nofollow, bingbot: noindex, nofollow'])).toEqual({
      bingbot: rule({ noindex: true, nofollow: true }),
      googlebot: rule({ nofollow: true }),
    });
    expect(parseXRobotsTag(['noindex, googlebot: nofollow'])).toEqual({
      '*': rule({ noindex: true }),
      googlebot: rule({ nofollow: true }),
    });
  });

  it('gives the same result as the same rules in separate headers', () => {
    expect(parseXRobotsTag(['googlebot: nofollow, otherbot: noindex, nofollow'])).toEqual(
      parseXRobotsTag(['googlebot: nofollow', 'otherbot: noindex, nofollow']),
    );
  });

  it('keeps a date with a comma in unavailable_after in one piece', () => {
    expect(parseXRobotsTag(['unavailable_after: Friday, 25-Jun-27 15:00:00 PST, noindex'])).toEqual({
      '*': rule({ noindex: true, other: ['unavailable_after:friday, 25-jun-27 15:00:00 pst'] }),
    });
    expect(parseXRobotsTag(['googlebot: unavailable_after: Fri, 25 Jun 2027 15:00:00 GMT, bingbot: max-snippet:20, noarchive'])).toEqual({
      bingbot: rule({ other: ['max-snippet:20', 'noarchive'] }),
      googlebot: rule({ other: ['unavailable_after:fri, 25 jun 2027 15:00:00 gmt'] }),
    });
    expect(parseMetaRobots([{ name: 'robots', content: 'unavailable_after: Friday, 25-Jun-27 15:00:00 PST' }])).toEqual({
      '*': rule({ other: ['unavailable_after:friday, 25-jun-27 15:00:00 pst'] }),
    });
  });

  it('does not take a value directive for a crawler name inside a longer value', () => {
    expect(parseXRobotsTag(['noarchive, max-snippet: 20, max-image-preview: large'])).toEqual({
      '*': rule({ other: ['max-image-preview:large', 'max-snippet:20', 'noarchive'] }),
    });
  });
});

describe('max-snippet:-1', () => {
  it('is treated as absent in the meta tag and in the header', () => {
    expect(parseMetaRobots([{ name: 'robots', content: 'max-snippet:-1, max-image-preview:large' }])).toEqual({
      '*': rule({ other: ['max-image-preview:large'] }),
    });
    expect(parseXRobotsTag(['max-snippet: -1'])).toEqual({});
    expect(parseXRobotsTag(['max-snippet: 20'])).toEqual({ '*': rule({ other: ['max-snippet:20'] }) });
  });
});
