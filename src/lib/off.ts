import type { FoodDraft } from "./types";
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

  const per = (key: string, suffix: "serving" | "100g") => n(nut[`${key}_${suffix}`]);
  const servingKcal = per("energy-kcal", "serving");
  const basis: "serving" | "100g" = servingKcal != null && p.serving_size ? "serving" : "100g";
  const kcal = per("energy-kcal", basis);
  if (kcal == null) return null;

  const brand = Array.isArray(p.brands) ? p.brands[0] : p.brands?.split(",")[0];
  const amount = n(p.serving_quantity);
  // Drinks are labelled in millilitres, and their "per 100 g" figures are per 100 ml.
  const isLiquid = (u?: string) => !!u && /^(ml|cl|dl|l|fl\s*oz)$/i.test(u.trim());
  const unit: "g" | "ml" =
    isLiquid(p.serving_quantity_unit) ||
    isLiquid(p.product_quantity_unit) ||
    measureFromLabel(p.quantity ?? "")?.unit === "ml" ||
    measureFromLabel(p.serving_size ?? "")?.unit === "ml"
      ? "ml"
      : "g";

  return {
    barcode: p.code ?? null,
    name,
    brand: brand?.trim() || null,
    serving_label: basis === "serving" ? p.serving_size!.trim() : `100 ${unit}`,
    serving_amount: basis === "serving" ? (amount && amount > 0 ? amount : null) : 100,
    serving_unit: unit,
    kcal: Math.round(kcal),
    protein: round(per("proteins", basis) ?? 0),
    carbs: round(per("carbohydrates", basis) ?? 0),
    fat: round(per("fat", basis) ?? 0),
    source: "off",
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
    // Ties keep the database's order.
    score -= index * 0.01;
    ranked.push({ draft, score, coverage });
  });

  // Only fall back to partial matches when nothing contains every word.
  const full = ranked.filter((r) => r.coverage === 1);
  const pool = full.length > 0 ? full : ranked.filter((r) => r.coverage >= 0.5);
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
