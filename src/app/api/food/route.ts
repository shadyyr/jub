import { refuse } from "@/lib/api-guard";
import { lookupBarcode, searchFoods } from "@/lib/off";

// GET /api/food?barcode=0123456789012  -> { food: FoodDraft | null }
// GET /api/food?q=greek yogurt         -> { foods: FoodDraft[] }
// For signed-in users only, with their access token as "Authorization: Bearer ...".
export async function GET(request: Request) {
  const refused = await refuse(request);
  if (refused) return refused;
  const { searchParams } = new URL(request.url);
  const barcode = searchParams.get("barcode")?.trim();
  const q = searchParams.get("q")?.trim();

  try {
    if (barcode) {
      if (!/^\d{6,14}$/.test(barcode)) {
        return Response.json({ error: "A barcode is 6 to 14 digits." }, { status: 400 });
      }
      return Response.json({ food: await lookupBarcode(barcode) });
    }
    if (q) {
      if (q.length > 80) return Response.json({ error: "Search is too long." }, { status: 400 });
      return Response.json({ foods: await searchFoods(q) });
    }
    return Response.json({ error: "Pass barcode or q." }, { status: 400 });
  } catch {
    return Response.json(
      { error: "The food database is not responding. Try again, or add the food by hand." },
      { status: 502 },
    );
  }
}
