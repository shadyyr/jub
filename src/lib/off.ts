import type { FoodDraft } from "./types";
import { kcalFromMacros, plausiblePer100 } from "./food-checks";
import { NUTRIENTS, roundNutrient, type Nutrients } from "./nutrients";
import { measureFromLabel } from "./units";

// Open Food Facts: a free, open product database. No key, no account, no usage cost.
// Called from our own route handler so we can identify the app as they ask.
const UA = "jub/0.1 (personal food diary)";
const FIELDS =
  "code,product_name,brands,quantity,serving_size,serving_quantity,serving_quantity_unit,product_quantity_unit,nutriments";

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
  nutriments?: Record<string, number | string | undefined>;
};

function n(v: unknown): number | null {
  const x = typeof v === "string" ? Number(v) : v;
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

const round = (x: number) => Math.round(x * 10) / 10;

export function toDraft(p: OffProduct): FoodDraft | null {
  const name = p.product_name?.trim();
  const nut = p.nutriments ?? {};
  if (!name) return null;

  const per100 = (key: string) => n(nut[`${key}_100g`]);
  const perServing = (key: string) => n(nut[`${key}_serving`]);
  // With no serving listed, a multipack ("4 x 12 fl oz") tells us one unit's size.
  const pack = !p.serving_size ? p.quantity?.match(/^\s*\d+\s*[x×]\s*(.+)$/i) : null;
  const packMeasure = pack ? measureFromLabel(pack[1]) : null;
  // A single small package (a 355 ml can, a 45 g bar) is usually eaten whole.
  const whole = !p.serving_size && !pack ? measureFromLabel(p.quantity ?? "") : null;
  const smallPack = whole && whole.amount <= (whole.unit === "ml" ? 600 : 60) ? whole : null;
  const label =
    p.serving_size?.trim() ||
    (packMeasure ? pack![1].trim() : smallPack ? `whole pack (${p.quantity!.trim()})` : undefined);
  const amount = n(p.serving_quantity) ?? packMeasure?.amount ?? smallPack?.amount ?? null;
  const hasServing = !!label && amount != null && amount > 0;

  // Prefer the label's own serving ("1 can (12 fl oz)"). Many listings give the serving
  // size but only per-100 figures, so scale those to the serving rather than falling
  // back to "100 ml", which is not how anyone drinks a can.
  let basis: "serving" | "scaled" | "100g";
  if (label && perServing("energy-kcal") != null) basis = "serving";
  else if (hasServing && per100("energy-kcal") != null) basis = "scaled";
  else basis = "100g";

  const value = (key: string): number | null => {
    if (basis === "serving") return perServing(key);
    const x = per100(key);
    return x == null ? null : basis === "scaled" ? (x * amount!) / 100 : x;
  };
  const kcal = value("energy-kcal");
  if (kcal == null) return null;
  // Drop listings whose numbers are impossible (more than pure fat), usually typed per pack.
  const kcal100 = basis === "serving" ? (hasServing ? (kcal / amount!) * 100 : null) : per100("energy-kcal");
  if (kcal100 != null && !plausiblePer100(kcal100)) return null;

  // Search results give brands as tags ("xx:bagels-forever"); make them readable.
  const rawBrand = (Array.isArray(p.brands) ? p.brands[0] : p.brands?.split(",")[0])?.trim();
  const tagged = rawBrand?.match(/^[a-z]{2}:(.+)$/);
  const brand = tagged
    ? tagged[1].includes("-") || tagged[1] === tagged[1].toLowerCase()
      ? tagged[1].replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : tagged[1]
    : rawBrand;
  // Drinks are labelled in millilitres, and their "per 100 g" figures are per 100 ml.
  const kind = (u?: string): "g" | "ml" | null =>
    !u ? null : /^(ml|cl|dl|l|fl\s*oz)$/i.test(u.trim()) ? "ml" : /^(mg|g|kg|oz|lb)$/i.test(u.trim()) ? "g" : null;
  const inServing = measureFromLabel(p.serving_size ?? "");
  const exact = !!inServing && amount != null && Math.abs(inServing.amount - amount) <= amount * 0.02;
  const ofServing = (exact ? inServing.unit : null) ?? kind(p.serving_quantity_unit) ?? inServing?.unit ?? null;
  const ofPack = measureFromLabel(p.quantity ?? "")?.unit ?? kind(p.product_quantity_unit);
  // The unit belongs to the serving's amount, whatever the pack says: ice cream is sold by the
  // pint but served in grams. Without a serving amount the pack is the better guide.
  const unit: "g" | "ml" = (basis === "100g" ? (ofPack ?? ofServing) : (ofServing ?? ofPack)) ?? "g";

  // Open Food Facts keeps every nutrient in grams; cholesterol and sodium read in mg.
  const nutrients: Nutrients = {};
  for (const d of NUTRIENTS) {
    const v = value(d.off);
    if (v != null && v >= 0) nutrients[d.key] = roundNutrient(d.key, d.unit === "mg" ? v * 1000 : v);
  }

  return {
    barcode: p.code ?? null,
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

export async function lookupBarcode(code: string): Promise<FoodDraft | null> {
  const res = await fetch(
    `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`,
    { headers: { "User-Agent": UA }, next: { revalidate: 86400 } },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Food database returned ${res.status}`);
  const json = (await res.json()) as { status?: number; product?: OffProduct };
  if (!json.product) return null;
  return toDraft({ ...json.product, code });
}

/** Lowercase, no accents or punctuation, simple plurals folded ("breasts" -> "breast"). */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

type Ranked = { draft: FoodDraft; score: number; coverage: number };

/**
 * The database's own order is loose: it matches words in other languages and ranks
 * flavoured variants above the plain food. This keeps results that contain every word
 * searched for (in the name or brand) and orders them so the plain, exact food comes first.
 */
export function rankResults(query: string, products: OffProduct[]): FoodDraft[] {
  const q = [...new Set(words(query))];
  if (q.length === 0) return [];
  const seen = new Set<string>();
  const ranked: Ranked[] = [];

  products.forEach((p, index) => {
    const draft = toDraft(p);
    if (!draft) return;
    const key = `${draft.name.toLowerCase()}|${(draft.brand ?? "").toLowerCase()}|${draft.kcal}`;
    if (seen.has(key)) return;
    seen.add(key);

    const name = words(draft.name);
    const brand = words(Array.isArray(p.brands) ? p.brands.join(" ") : (p.brands ?? ""));
    const inName = q.filter((w) => name.includes(w));
    const inEither = q.filter((w) => name.includes(w) || brand.includes(w));
    const coverage = inEither.length / q.length;
    if (coverage === 0) return;

    let score = 0;
    const nameText = ` ${name.join(" ")} `;
    const phrase = ` ${q.join(" ")} `;
    if (name.length === q.length && inName.length === q.length) score += 100; // "Chicken breast"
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

  // Only fall back to partial matches when nothing contains every word.
  const full = ranked.filter((r) => r.coverage === 1);
  const pool = full.length > 0 ? full : ranked.filter((r) => r.coverage >= 0.5);
  // Listings of the same food should have similar calories per gram. One far off the
  // rest (a can at 592 kcal, chips at 52 kcal for 32 g) is almost always a typo.
  const density = (d: FoodDraft) => (d.serving_amount && d.serving_amount > 0 ? d.kcal / d.serving_amount : null);
  const densities = pool.map((r) => density(r.draft)).filter((x): x is number => x != null && x > 0).sort((a, b) => a - b);
  if (densities.length >= 4) {
    const median = densities[Math.floor(densities.length / 2)];
    for (const r of pool) {
      const d = density(r.draft);
      if (d != null && median > 0 && (d / median > 2.5 || d / median < 0.4)) r.score -= 200;
    }
  }
  return pool
    .sort((a, b) => b.score - a.score)
    .slice(0, 30)
    .map((r) => r.draft);
}

export async function searchFoods(q: string): Promise<FoodDraft[]> {
  // Ask for a wide page, then keep and order the relevant ones ourselves.
  const url = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=100&fields=${FIELDS},lang,countries_tags,unique_scans_n`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, next: { revalidate: 3600 } });
  if (!res.ok) throw new Error(`Food database returned ${res.status}`);
  const json = (await res.json()) as { hits?: OffProduct[] };
  return rankResults(q, json.hits ?? []);
}
