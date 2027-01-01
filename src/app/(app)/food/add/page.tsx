"use client";

import { ArrowLeft } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Confirm, NewFoodForm, ScanTab, SearchTab } from "@/components/food-pickers";
import { MealBuilder, MealsTab, mealMissing } from "@/components/meals";
import { LinkButton, Segmented, SkeletonRows } from "@/components/ui";
import { dayLabel } from "@/lib/format";
import { useToday } from "@/lib/hooks";
import { supabase } from "@/lib/supabase";
import { MEALS, type FoodDraft, type SavedMeal } from "@/lib/types";

type Tab = "search" | "scan" | "meals" | "new";

export default function AddFoodPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={5} />}>
      <AddFood />
    </Suspense>
  );
}

function AddFood() {
  const params = useSearchParams();
  const today = useToday();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date")! : today;
  const initialMeal = MEALS.find((m) => m.id === params.get("meal"))?.id ?? "snack";
  const back = date === today ? "/food" : `/food?date=${date}`;

  const [tab, setTab] = useState<Tab>("search");
  const [picked, setPicked] = useState<FoodDraft | null>(null);
  // Counts foods picked, so each gets its own confirm step with nothing carried over.
  const [pick, setPick] = useState(0);
  const [newFoodId, setNewFoodId] = useState<string>();
  const choose = (f: FoodDraft, id?: string) => {
    setPicked(f);
    setNewFoodId(id);
    setPick((n) => n + 1);
  };
  const [prefillBarcode, setPrefillBarcode] = useState<string | null>(null);
  // Starts the search and the New food form afresh once what was picked from them is logged.
  const [round, setRound] = useState(0);
  // A saved meal being logged, and the meal being built or edited ("new" for a fresh one).
  const [pickedMeal, setPickedMeal] = useState<SavedMeal | null>(null);
  const [building, setBuilding] = useState<SavedMeal | "new" | null>(null);

  return (
    <>
      <header className="mb-5 flex min-h-12 items-center gap-3">
        <LinkButton href={back} size="icon-sm" aria-label="Back to diary">
          <ArrowLeft size={18} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-bold">{building ? (building === "new" ? "New meal" : "Edit meal") : "Add food"}</h1>
        <span className="ml-auto text-sm text-ink-2">{dayLabel(date)}</span>
      </header>

      {building ? (
        <MealBuilder meal={building === "new" ? null : building} onDone={() => setBuilding(null)} />
      ) : picked ? (
        <Confirm
          key={pick}
          food={picked}
          newFoodId={newFoodId}
          date={date}
          initialMeal={initialMeal}
          back={back}
          saveFood={!pickedMeal}
          onLogged={
            pickedMeal
              ? async () => supabase.from("meals").update({ last_used_at: new Date().toISOString() }).eq("id", pickedMeal.id)
              : undefined
          }
          missing={pickedMeal ? mealMissing(pickedMeal) : undefined}
          onDone={() => {
            setRound((n) => n + 1);
            setPrefillBarcode(null);
          }}
          onCancel={() => {
            setPicked(null);
            setPickedMeal(null);
          }}
        />
      ) : null}

      {building ? null : (
        <>
          {picked ? null : (
            <Segmented
              label="How to add"
              value={tab}
              onChange={(next) => {
                // A barcode belongs to the food it was scanned for, not whatever is added next.
                if (next !== tab) setPrefillBarcode(null);
                setTab(next);
              }}
              options={[
                { value: "search", label: "Search" },
                { value: "scan", label: "Scan" },
                { value: "meals", label: "Meals" },
                { value: "new", label: "New food" },
              ]}
            />
          )}
          {/* Kept, out of sight, while a food is being confirmed, so Back returns to what was typed.
              The scanner is not: it holds the camera. */}
          <div key={`${tab}-${round}`} hidden={!!picked} className="anim-in mt-5">
            {tab === "search" ? <SearchTab onPick={choose} /> : null}
            {tab === "scan" && !picked ? (
              <ScanTab
                onPick={choose}
                onUnknown={(code) => {
                  setPrefillBarcode(code);
                  setTab("new");
                }}
              />
            ) : null}
            {tab === "meals" ? (
              <MealsTab
                onLog={(meal, draft) => {
                  setPickedMeal(meal);
                  choose(draft);
                }}
                onBuild={setBuilding}
              />
            ) : null}
            {tab === "new" ? <NewFoodForm barcode={prefillBarcode} onDropBarcode={() => setPrefillBarcode(null)} onCreate={choose} /> : null}
          </div>
        </>
      )}
    </>
  );
}

