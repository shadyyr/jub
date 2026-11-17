import type { FoodDraft } from "./types";

// Open Food Facts: a free, open product database. No key, no account, no usage cost.
// Called from our own route handler so we can identify the app as they ask.
const UA = "jub/0.1 (personal food diary)";
const FIELDS = "code,product_name,brands,serving_size,serving_quantity,nutriments";

type OffProduct = {
  code?: string;
  product_name?: string;
  brands?: string | string[];
  serving_size?: string;
  serving_quantity?: number | string;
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
  const grams = n(p.serving_quantity);

  return {
    barcode: p.code ?? null,
    name,
    brand: brand?.trim() || null,
    serving_label: basis === "serving" ? p.serving_size!.trim() : "100 g",
    serving_grams: basis === "serving" ? (grams && grams > 0 ? grams : null) : 100,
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

export async function searchFoods(q: string): Promise<FoodDraft[]> {
  const url = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=25&fields=${FIELDS}`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, next: { revalidate: 3600 } });
  if (!res.ok) throw new Error(`Food database returned ${res.status}`);
  const json = (await res.json()) as { hits?: OffProduct[] };
  return (json.hits ?? []).map(toDraft).filter((d): d is FoodDraft => d !== null);
}
