// Splitting food names into words that can be compared, so small differences in wording
// ("tomatoes" and "Tomato", "mac and cheese" and "Mac & Cheese") don't hide a food.

/** Words that say nothing about which food it is. */
const FILLER = new Set(["and", "with", "of", "the"]);

const SPELLINGS: Record<string, string> = { yoghurt: "yogurt", yoghourt: "yogurt", mayo: "mayonnaise", humu: "hummu", houmou: "hummu" };

/** Scripts written without spaces, where a word can sit inside a longer run. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/**
 * Folds a plural and its singular into the same word. The result need not be real ("cookies" and
 * "cookie" both give "cooky"), only the same for both.
 */
function singular(w: string): string {
  if (w.length > 4 && /(ies|ie)$/.test(w)) return w.replace(/(ies|ie)$/, "y");
  if (w.length > 4 && w.endsWith("oes")) return w.slice(0, -2);
  const one = w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
  // "peaches", "radishes", "boxes", "glasses"
  return /(ch|sh|x|ss|zz)e$/.test(one) ? one.slice(0, -1) : one;
}

/** Lowercase, no accents or punctuation, plurals folded. Letters of every language are kept. */
export function words(text: string): string[] {
  const all = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/['’]s(?![\p{L}\p{N}])/gu, "s")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .map(singular)
    .map((w) => SPELLINGS[w] ?? w);
  const telling = all.filter((w) => !FILLER.has(w));
  return telling.length ? telling : all;
}

/** Every two or three neighbouring words run together, as in "redbull" for "Red Bull". */
const joined = (list: string[]) => list.flatMap((_, i) => [2, 3].filter((n) => i + n <= list.length).map((n) => list.slice(i, i + n)));

/** The searched words found in a food's words, whichever of the two writes them as one. */
export function wordsFound(list: string[], wanted: string[]): string[] {
  const runs = joined(list).map((r) => r.join(""));
  const split = new Set(joined(wanted).filter((r) => list.includes(r.join(""))).flat());
  return wanted.filter((w) => hasWord(list, w) || runs.includes(w) || split.has(w));
}

/** Whether a searched word is among a food's words. */
const hasWord = (list: string[], w: string) => list.includes(w) || (UNSPACED.test(w) && list.some((x) => x.includes(w)));
