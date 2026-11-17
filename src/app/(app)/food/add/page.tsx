"use client";

import { ArrowLeft } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Confirm, NewFoodForm, ScanTab, SearchTab } from "@/components/food-pickers";
import { MealBuilder, MealsTab } from "@/components/meals";
import { LinkButton, Segmented, SkeletonRows } from "@/components/ui";
import { dayLabel, ymd } from "@/lib/format";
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
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date")! : ymd();
  const initialMeal = MEALS.find((m) => m.id === params.get("meal"))?.id ?? "snack";
  const back = date === ymd() ? "/food" : `/food?date=${date}`;

  const [tab, setTab] = useState<Tab>("search");
  const [picked, setPicked] = useState<FoodDraft | null>(null);
  const [prefillBarcode, setPrefillBarcode] = useState<string | null>(null);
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
          food={picked}
          date={date}
          initialMeal={initialMeal}
          back={back}
          saveFood={!pickedMeal}
          onLogged={
            pickedMeal
              ? async () => supabase.from("meals").update({ last_used_at: new Date().toISOString() }).eq("id", pickedMeal.id)
              : undefined
          }
          onCancel={() => {
            setPicked(null);
            setPickedMeal(null);
          }}
        />
      ) : (
        <>
          <Segmented
            label="How to add"
            value={tab}
            onChange={setTab}
            options={[
              { value: "search", label: "Search" },
              { value: "scan", label: "Scan" },
              { value: "meals", label: "Meals" },
              { value: "new", label: "New food" },
            ]}
          />
          <div key={tab} className="anim-in mt-5">
            {tab === "search" ? <SearchTab onPick={setPicked} /> : null}
            {tab === "scan" ? (
              <ScanTab
                onPick={setPicked}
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
                  setPicked(draft);
                }}
                onBuild={setBuilding}
              />
            ) : null}
            {tab === "new" ? <NewFoodForm barcode={prefillBarcode} onCreate={setPicked} /> : null}
          </div>
        </>
      )}
    </>
  );
}

