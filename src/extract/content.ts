import type { CheerioAPI } from 'cheerio';

const NEVER_CONTENT = 'script, style, noscript, template, svg';

/**
 * Words in the main content: `<main>` (or `<body>` when there is none), after removing
 * the ignored selectors. A word is any run of non-space characters with a letter or digit.
 */
export function countWords($: CheerioAPI, ignoreSelectors: string[]): number {
  const main = $('main').first();
  const root = (main.length > 0 ? main : $('body').first()).clone();
  root.find([NEVER_CONTENT, ...ignoreSelectors].join(', ')).remove();
  // Text nodes are joined with a space, so words in neighbouring elements stay separate.
  const parts = root
    .find('*')
    .addBack()
    .contents()
    .toArray()
    .flatMap((node) => (node.nodeType === 3 ? [node.data] : []));
  return parts
    .join(' ')
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}
