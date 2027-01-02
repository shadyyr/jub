import { canonicalBarcode } from "./barcode";
import type { FoodDraft } from "./types";
import { canBeZero, kcalFromMacros, plausiblePer100 } from "./food-checks";
import { words, wordsFound } from "./food-words";
import { NUTRIENTS, roundNutrient, type Nutrients } from "./nutrients";
import { measureFromLabel } from "./units";

// Open Food Facts: a free, open product database. No key, no account, no usage cost.
// Called from our own route handler so we can identify the app as they ask.
const UA = "jub/0.1 (personal food diary)";
/** It is run by volunteers and can be slow. Past this, say so rather than keep someone waiting. */
const TIMEOUT_MS = 8_000;
const FIELDS =
  "code,product_name,brands,quantity,serving_size,serving_quantity,serving_quantity_unit,product_quantity_unit,nutrition_data_per,nutriments";

type OffProduct = {
  code?: string;
  product_name?: string;
  brands?: string | string[];
  serving_size?: string;
  serving_quantity?: number | string;
  serving_quantity_unit?: string;
  product_quantity_unit?: string;
  /** Pack size as printed, e.g. "1/2 Gallon" or "2.272 l". */
  quantity?: string;
  /** Which figures were copied from the label: "100g" or "serving". The others are worked out. */
  nutrition_data_per?: string;
  nutriments?: Record<string, number | string | undefined>;
};

function n(v: unknown): number | null {
  // A blank is a figure that isn't listed, not a zero.
  const x = typeof v === "string" ? (v.trim() === "" ? NaN : Number(v)) : v;
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

const round = (x: number) => Math.round(x * 10) / 10;

/** Drinks are labelled in millilitres, and their "per 100 g" figures are per 100 ml. */
const kind = (u?: string): "g" | "ml" | null =>
  !u ? null : /^(ml|cl|dl|l|fl\s*oz)$/i.test(u.trim()) ? "ml" : /^(mg|g|kg|oz|lb)$/i.test(u.trim()) ? "g" : null;

type Figures = (key: string) => number | null;

/** Calories, from kilojoules when that is all the label gives. "energy" on its own is always in kJ. */
function energy(at: Figures): number | null {
  const kj = at("energy-kj") ?? at("energy");
  const kcal = at("energy-kcal");
  // No calories beside plenty of kilojoules is a box left at 0.
  return kcal != null && !(kcal === 0 && kj != null && kj > 40) ? kcal : kj == null ? null : kj / 4.184;
}

/** Text from a listing. Anyone can edit one, so it may be no text at all, or a page of it. */
const text = (v: unknown): string | undefined => (typeof v === "string" ? v.trim().slice(0, 200) || undefined : undefined);

/** A jar of these is used by the pinch, however small the jar. */
const BY_THE_PINCH = /\b(paprika|cinnamon|cumin|turmeric|oregano|basil|thyme|rosemary|parsley|nutmeg|cloves?|cayenne|chill?i powder|curry powder|garlic powder|onion powder|ginger|pepper|salt|spices?|seasoning|herbs?|yeast|baking (?:soda|powder)|instant coffee|bouillon|stock cubes?)(?:,?\s+(?:powder|ground|dried|smoked|whole|leaves|flakes))*$/i;

/**
 * With no serving listed, the pack can tell us one, when it is plainly a single portion: one of a
 * multipack ("4 x 12 fl oz", "330 ml x 6") or a small can or bar. Anything else a pack might hold,
 * such as dressing, oil, sauce or a litre of milk, is not had in one go, so it gets no serving.
 */
function portionOfPack(quantity: string | undefined, per100: Figures): { label: string; amount: number } | null {
  const q = quantity?.trim();
  if (!q) return null;
  const before = q.match(/^(?:\d+\s*[x×*]\s*)+(\d.*)$/i);
  const after = q.match(/^(\d.*?)\s*[x×*]\s*\d+$/i);
  let one = (before ?? after)?.[1].trim();
  // "4 x 125 g (500 g)" ends with the total, unlike "4 x 12 fl oz (355 ml)", which says the same twice.
  const first = one?.split(/[(=,;]/)[0].trim();
  if (one && first && first !== one) {
    const [a, b] = [first, one.slice(first.length)].map(measureFromLabel);
    if (a && (!b || Math.abs(a.amount - b.amount) > a.amount * 0.05)) one = first;
  }
  // "12 pack", "6 ct": the amount beside it may be for one or for all of them.
  if (/[x×*]\s*\d|\d\s*[x×*]/i.test(one ?? q) || (!one && /\b(pack|pk|ct|count|pcs|pieces)\b/i.test(q))) return null;
  const size = measureFromLabel(one ?? q);
  const kcal = energy(per100);
  if (!size || kcal == null) return null;
  const sodium = per100("sodium") ?? 0;
  const limit = size.unit === "ml" ? 600 : one ? 200 : 60;
  // Drinks are mostly water; dressing, syrup, cream and oil are not. Soy sauce and stock are given
  // away by their salt, in grams per 100.
  const portion = size.unit === "ml" ? kcal <= 120 && sodium <= 0.6 : sodium <= 2.5;
  if (!portion || size.amount > limit || (kcal * size.amount) / 100 > 600) return null;
  return { label: one ?? `whole pack (${q})`, amount: size.amount };
}

export function toDraft(listing: OffProduct): FoodDraft | null {
  const name = text(listing?.product_name);
  if (!name) return null;
  const p = {
    ...listing,
    serving_size: text(listing.serving_size),
    quantity: text(listing.quantity),
    serving_quantity_unit: text(listing.serving_quantity_unit),
    product_quantity_unit: text(listing.product_quantity_unit),
  };
  const nut = p.nutriments ?? {};

  let per100: Figures = (key) => n(nut[`${key}_100g`]);
  let perServing: Figures = (key) => n(nut[`${key}_serving`]);
  const inServing = measureFromLabel(p.serving_size ?? "");
  // "1 bar (40 g)" says how much it is. The amount kept beside it can be missing, or be 400, or the 2 of "2 cookies".
  let printed = /\d\s*(?:g|gr|grams?|ml|cl|dl|kg)\b/i.test(p.serving_size ?? "") ? inServing : null;
  // "3 cookies (12 g each)", "2 x 25 g"
  const count = Number(p.serving_size?.match(/^(\d{1,2})\s*[x×]\s*\d|^(\d{1,2})\b.*\beach\b/i)?.slice(1).find(Boolean) ?? 1);
  if (printed && count > 1) printed = { ...printed, amount: printed.amount * count };
  let listed = n(p.serving_quantity) || null;
  const sameUnit = !printed || (kind(p.serving_quantity_unit) ?? printed.unit) === printed.unit;
  if (printed && (!listed || (sameUnit && Math.max(listed / printed.amount, printed.amount / listed) > 1.5))) {
    // Unless typed per serving, the figures for a serving were worked out from that amount.
    if (listed && p.nutrition_data_per !== "serving" && energy(per100) != null) perServing = () => null;
    listed = printed.amount;
  }
  const exact = !!inServing && listed != null && Math.abs(inServing.amount - listed) <= listed * 0.02;
  const ofServing = (exact ? inServing.unit : null) ?? kind(p.serving_quantity_unit) ?? inServing?.unit ?? null;
  const ofPack = measureFromLabel(p.quantity ?? "")?.unit ?? kind(p.product_quantity_unit);

  let label = p.serving_size?.trim() || undefined;
  let amount = label ? listed : null;

  // A mix sold by weight with a serving in ml, such as 250 ml of soup from a 20 g sachet: the serving
  // is what you drink, but the figures are for the powder. Many of these don't give a pack size.
  let powder = false;
  if (label && ofServing === "ml" && ofPack !== "ml") {
    const made100: Figures = (key) => n(nut[`${key}_prepared_100g`]);
    const madeServing: Figures = (key) => n(nut[`${key}_prepared_serving`]);
    if (energy(madeServing) != null || (energy(made100) != null && amount)) {
      per100 = made100;
      perServing = madeServing;
    } else if (
      p.nutrition_data_per !== "serving" &&
      amount &&
      (((energy(per100) ?? 0) * amount) / 100 > 400 || (ofPack === "g" && amount >= 50 && (energy(per100) ?? 0) >= 300))
    ) {
      // Too much for one serving, or as rich as dry formula and had by the cup, so these are the powder's
      // own figures: go by weight. Kefir, ice cream, or two tablespoons of dressing keep their serving.
      powder = true;
      label = undefined;
      amount = null;
    }
  }

  // Figures typed per serving stay with the serving they were typed for, never with one we worked out.
  const pack = label || powder || (ofPack === "g" && BY_THE_PINCH.test(name)) ? null : portionOfPack(p.quantity, per100);
  if (pack) ({ label, amount } = pack);
  const hasServing = !!label && amount != null && amount > 0;

  // Prefer the label's own serving ("1 can (12 fl oz)"). Many listings give the serving
  // size but only per-100 figures, so scale those to the serving rather than falling
  // back to "100 ml", which is not how anyone drinks a can.
  let basis: "serving" | "scaled" | "100g";
  if (label && !pack && energy(perServing) != null) basis = "serving";
  else if (hasServing && energy(per100) != null) basis = "scaled";
  else if (energy(per100) != null) basis = "100g";
  else if (!label && !powder && energy(perServing) != null) {
    // All it has is figures for a serving it doesn't describe.
    basis = "serving";
    label = "1 serving";
  } else return null;

  const value: Figures = (key) => {
    if (basis === "serving") return perServing(key);
    const x = per100(key);
    return x == null ? null : basis === "scaled" ? (x * amount!) / 100 : x;
  };
  const kcal = energy(value)!;
  // Drop listings whose numbers are impossible (more than pure fat), usually typed per pack.
  const kcal100 = basis === "serving" ? (hasServing ? (kcal / amount!) * 100 : null) : energy(per100);
  if (kcal100 != null && !plausiblePer100(kcal100, hasServing ? amount : null)) return null;

  // Search results give brands as tags ("xx:bagels-forever"); make them readable.
  const rawBrand = text(Array.isArray(p.brands) ? p.brands[0] : typeof p.brands === "string" ? p.brands.split(",")[0] : null);
  const tagged = rawBrand?.match(/^[a-z]{2}:(.+)$/);
  const brand = tagged
    ? tagged[1].includes("-") || tagged[1] === tagged[1].toLowerCase()
      ? tagged[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : tagged[1]
    : rawBrand;
  // The unit belongs to the serving's amount, whatever the pack says: ice cream is sold by the
  // pint but served in grams. Without a serving amount the pack is the better guide.
  const unit: "g" | "ml" = powder ? "g" : (basis === "100g" ? (ofPack ?? ofServing) : (ofServing ?? ofPack)) ?? "g";

  // Open Food Facts keeps every nutrient in grams; cholesterol and sodium read in mg.
  const nutrients: Nutrients = {};
  for (const d of NUTRIENTS) {
    const v = value(d.off);
    if (v != null && v >= 0) nutrients[d.key] = roundNutrient(d.key, d.unit === "mg" ? v * 1000 : v);
  }

  const unlisted = (["protein", "carbs", "fat"] as const).filter(
    (k) => value({ protein: "proteins", carbs: "carbohydrates", fat: "fat" }[k]) == null,
  );

  return {
    ...(unlisted.length ? { unlisted } : {}),
    ...((n(nut.alcohol_100g) ?? n(nut.alcohol) ?? 0) > 0.5 ? { alcohol: true } : {}),
    barcode: p.code ? canonicalBarcode(String(p.code)) : null,
    name,
    brand: brand || null,
    serving_label: basis === "100g" ? `100 ${unit}` : label!,
    serving_amount: basis === "100g" ? 100 : hasServing ? amount : null,
    serving_unit: unit,
    kcal: Math.round(kcal),
    protein: round(value("proteins") ?? 0),
    carbs: round(value("carbohydrates") ?? 0),
    fat: round(value("fat") ?? 0),
    source: "off",
    nutrients,
  };
}

/**
 * Asks Open Food Facts, remembering the answer for a while. An answer that makes no sense, such as an
 * error page sent as if all were well, would be remembered too, so then it is asked afresh.
 */
async function ask<T>(url: string, seconds: number, makesSense: (json: T) => boolean): Promise<T | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const headers = { "User-Agent": UA };
  for (const how of [{ next: { revalidate: seconds } }, { cache: "no-store" as const }]) {
    const res = await fetch(url, { headers, signal, ...how });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Food database returned ${res.status}`);
    const body = await res.text();
    try {
      const json = JSON.parse(body) as T;
      if (json && typeof json === "object" && makesSense(json)) return json;
    } catch {}
  }
  throw new Error("Food database sent an answer that can't be read");
}

export async function lookupBarcode(code: string): Promise<FoodDraft | null> {
  const one = canonicalBarcode(code);
  // A short code is listed under its full form or, now and then, as it is printed.
  for (const form of one.endsWith(code) ? [one] : [one, code]) {
    const json = await ask<{ status?: number; product?: OffProduct }>(
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(form)}.json?fields=${FIELDS}`,
      86400,
      (x) => x.product != null || x.status != null,
    );
    const food = json?.product ? toDraft({ ...json.product, code: one }) : null;
    if (food) return food;
  }
  return null;
}

type Ranked = { draft: FoodDraft; score: number; coverage: number };

/**
 * The database's own order is loose: it matches words in other languages and ranks
 * flavoured variants above the plain food. This orders results so the plain, exact food comes
 * first, then other foods with every word searched for (in the name or brand), then those with
 * at least half of them. The rest are dropped.
 */
export function rankResults(query: string, products: OffProduct[]): FoodDraft[] {
  const q = [...new Set(words(query))];
  if (q.length === 0) return [];
  const seen = new Set<string>();
  const ranked: Ranked[] = [];

  products.forEach((p, index) => {
    let draft: FoodDraft | null = null;
    try {
      draft = toDraft(p);
    } catch {
      // One broken listing is no reason to lose the rest.
    }
    if (!draft) return;
    const key = `${draft.name.toLowerCase()}|${(draft.brand ?? "").toLowerCase()}|${draft.kcal}`;
    if (seen.has(key)) return;
    seen.add(key);

    const name = words(draft.name);
    const brand = words((Array.isArray(p.brands) ? p.brands.join(" ") : String(p.brands ?? "")).slice(0, 200));
    const inName = wordsFound(name, q);
    const either = new Set([...inName, ...wordsFound(brand, q)]);
    const inEither = q.filter((w) => either.has(w));
    const coverage = inEither.length / q.length;
    if (coverage === 0) return;

    let score = 0;
    const nameText = ` ${name.join(" ")} `;
    const phrase = ` ${q.join(" ")} `;
    if (name.join("") === q.join("") || (name.length === q.length && inName.length === q.length)) score += 100; // "Chicken breast"
    if (nameText.includes(phrase)) score += 30;
    if (nameText.startsWith(phrase)) score += 10;
    score += inName.length * 8; // words in the product name count more than in the brand
    // Each extra word is a variant (flavour, cut, coating), so plainer names rank higher.
    score -= name.filter((w) => !q.includes(w)).length * 6;
    // The app is in English; foreign-language listings are rarely what was meant.
    const lang = (p as { lang?: string }).lang;
    if (lang && lang !== "en") score -= 25;
    const countries = (p as { countries_tags?: string[] }).countries_tags ?? [];
    if (countries.includes("en:united-states")) score += 6;
    // A little weight for products people actually scan.
    const scans = Number((p as { unique_scans_n?: number }).unique_scans_n) || 0;
    score += Math.log2(1 + scans) * 2;
    // Prefer listings a beginner can log without guessing: a real serving and macros that add up.
    if (!/^100 (g|ml)$/.test(draft.serving_label)) score += 8;
    const fromMacros = kcalFromMacros(draft);
    if (draft.kcal > 0 && (fromMacros === 0 || Math.abs(draft.kcal - fromMacros) > Math.max(25, draft.kcal * 0.35))) score -= 12;
    // Ties keep the database's order.
    score -= index * 0.01;
    ranked.push({ draft, score, coverage });
  });

  const full = ranked.filter((r) => r.coverage === 1);
  const pool = ranked.filter((r) => r.coverage >= 0.5);
  // Listings of the same food should have similar calories per gram. One far off the
  // rest (a can at 592 kcal, chips at 52 kcal for 32 g) is almost always a typo.
  const density = (d: FoodDraft) => (d.serving_amount && d.serving_amount > 0 ? d.kcal / d.serving_amount : null);
  // A drink with next to no calories is not one of those: the diet version is real. Other foods
  // with nothing at all were more likely left blank.
  const isZero = (d: FoodDraft) => (d.kcal === 0 || (density(d) ?? 1) < 0.05) && kcalFromMacros(d) <= 25 && canBeZero(d);
  const densities = (full.length ? full : pool).map((r) => density(r.draft)).filter((x): x is number => x != null && x > 0).sort((a, b) => a - b);
  if (densities.length >= 4) {
    const median = densities[Math.floor(densities.length / 2)];
    for (const r of pool) {
      const d = density(r.draft);
      if (d != null && !isZero(r.draft) && (d / median > 2.5 || d / median < 0.4)) r.score -= 200;
    }
  }
  return pool
    .sort((a, b) => Number(b.coverage === 1) - Number(a.coverage === 1) || b.score - a.score)
    .slice(0, 30)
    .map((r) => r.draft);
}

export async function searchFoods(q: string): Promise<FoodDraft[]> {
  // Ask for a wide page, then keep and order the relevant ones ourselves.
  const url = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=100&fields=${FIELDS},lang,countries_tags,unique_scans_n`;
  const json = await ask<{ hits?: OffProduct[]; timed_out?: boolean }>(
    url,
    3600,
    (x) => Array.isArray(x.hits) && !(x.timed_out && !x.hits.length),
  );
  return rankResults(q, json?.hits ?? []);
}
