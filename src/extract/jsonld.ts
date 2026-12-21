import type { CheerioAPI } from 'cheerio';
import type { JsonLdBlock, JsonLdInfo } from '../types.ts';

function collectTypes(node: unknown, into: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectTypes(item, into);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === '@type') {
      for (const type of Array.isArray(value) ? value : [value]) {
        if (typeof type === 'string' && type.trim() !== '') into.add(type.trim());
      }
    } else {
      collectTypes(value, into);
    }
  }
}

/** One entry per `<script type="application/ld+json">`: whether it parses, and its `@type` values. */
export function extractJsonLd($: CheerioAPI): JsonLdInfo {
  const blocks: JsonLdBlock[] = [];
  const all = new Set<string>();
  $('script[type]').each((_, element) => {
    const script = $(element);
    const type = (script.attr('type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/ld+json') return;
    try {
      const data: unknown = JSON.parse(script.text());
      // Valid JSON that is not an object or array is not usable structured data.
      if (typeof data !== 'object' || data === null) throw new SyntaxError('not an object');
      const types = new Set<string>();
      collectTypes(data, types);
      for (const t of types) all.add(t);
      blocks.push({ valid: true, types: [...types].sort() });
    } catch {
      blocks.push({ valid: false, types: [] });
    }
  });
  return {
    blocks,
    invalidCount: blocks.filter((block) => !block.valid).length,
    types: [...all].sort(),
  };
}
