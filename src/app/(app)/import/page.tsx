"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check } from "lucide-react";
import { useMemo, useState } from "react";
import { Button, ErrorNote, Field, LinkButton, inputClass } from "@/components/ui";
import { addDays, ymd } from "@/lib/format";
import { likelyLastWeek, planImport, runImport } from "@/lib/run-import";
import { analyze, parseCell, parsePasted, parseTarget, type Grid } from "@/lib/sheet-import";

type Source = "paste" | "screenshot";

export default function ImportPage() {
  const [source, setSource] = useState<Source>("paste");
  const [grid, setGrid] = useState<Grid | null>(null);
  const [done, setDone] = useState<{ sessions: number; sets: number } | null>(null);

  return (
    <>
      <header className="mb-5 flex min-h-11 items-center gap-1">
        <LinkButton href="/settings" variant="quiet" size="icon" aria-label="Back to settings" className="-ml-2.5">
          <ArrowLeft size={20} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-bold">Import workouts</h1>
      </header>

      {done ? (
        <div className="rounded-lg bg-surface p-5">
          <p className="flex items-center gap-2 text-lg font-bold">
            <Check size={20} aria-hidden /> Imported
          </p>
          <p className="num mt-1 text-ink-2">
            {done.sessions} sessions and {done.sets} logged sets are now in your history.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <LinkButton href="/workout" variant="primary">
              Go to workout
            </LinkButton>
            <LinkButton href="/history">See history</LinkButton>
          </div>
        </div>
      ) : grid ? (
        <Review
          grid={grid}
          setGrid={setGrid}
          fromScreenshot={source === "screenshot"}
          onStartOver={() => setGrid(null)}
          onDone={setDone}
        />
      ) : (
        <>
          <p className="mb-5 text-ink-2">
            Bring in a lifting spreadsheet: days down the side, one column per week, cells like{" "}
            <span className="num font-semibold text-ink">35 x 12</span>. You check everything before it is saved.
          </p>
          <Field label="Import from" className="mb-5">
            <select className={inputClass} value={source} onChange={(e) => setSource(e.target.value as Source)}>
              <option value="paste">Cells pasted from a spreadsheet</option>
              <option value="screenshot">A screenshot of the spreadsheet</option>
            </select>
          </Field>
          {source === "paste" ? <PasteSource onGrid={setGrid} /> : <ScreenshotSource onGrid={setGrid} />}
        </>
      )}
    </>
  );
}

function PasteSource({ onGrid }: { onGrid: (g: Grid) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const g = parsePasted(text);
        if (analyze(g, 45).days.length === 0) {
          setError("No exercises found. Copy the whole table, including the exercise names and the week headings.");
        } else {
          onGrid(g);
        }
      }}
    >
      <Field
        label="Paste the cells here"
        hint="In Google Sheets or Excel, select the table from the top-left cell to the last week, copy, then paste."
      >
        <textarea
          className={`${inputClass} num h-48 py-3 font-mono text-sm whitespace-pre`}
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
      </Field>
      <div className="mt-3">
        <ErrorNote error={error} />
      </div>
      <Button type="submit" variant="primary" className="mt-4 w-full" disabled={text.trim() === ""}>
        Read the cells
      </Button>
    </form>
  );
}

function ScreenshotSource({ onGrid }: { onGrid: (g: Grid) => void }) {
  const [progress, setProgress] = useState<number | null>(null);
  const read = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0);
      const { readScreenshot } = await import("@/lib/ocr");
      return readScreenshot(file, setProgress);
    },
    onSuccess: onGrid,
    onSettled: () => setProgress(null),
  });

  return (
    <div>
      <p className="mb-4 rounded-md bg-surface-2 px-3.5 py-3 text-sm">
        Reading a picture is less exact than pasting. Expect a few wrong digits and missing decimal points, which you
        fix on the next screen. Include the row with the week headings, and use the sharpest screenshot you can.
      </p>
      <label className={`flex h-32 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-line-strong text-center transition-colors duration-150 hover:bg-surface-2 has-focus-visible:outline-2 has-focus-visible:outline-accent ${read.isPending ? "pointer-events-none opacity-60" : ""}`}>
        <input
          type="file"
          accept="image/*"
          className="sr-only"
          disabled={read.isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) read.mutate(file);
            e.target.value = "";
          }}
        />
        <span className="font-semibold">{read.isPending ? "Reading the screenshot…" : "Choose a screenshot"}</span>
        <span className="mt-1 text-sm text-ink-2">
          {read.isPending ? `${Math.round((progress ?? 0) * 100)}%` : "It is read on this device and not uploaded."}
        </span>
      </label>
      {read.isPending ? (
        <div role="progressbar" aria-label="Reading the screenshot" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((progress ?? 0) * 100)} className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div className="h-full rounded-full bg-ink transition-[width] duration-200" style={{ width: `${(progress ?? 0) * 100}%` }} />
        </div>
      ) : null}
      <div className="mt-3">
        <ErrorNote error={read.error} />
      </div>
    </div>
  );
}

const gridInput =
  "num h-9 w-full rounded-sm border bg-transparent px-2 text-sm focus:border-ink focus:bg-surface-2 focus:outline-none";

function Review({
  grid,
  setGrid,
  fromScreenshot,
  onStartOver,
  onDone,
}: {
  grid: Grid;
  setGrid: (g: Grid) => void;
  fromScreenshot: boolean;
  onStartOver: () => void;
  onDone: (r: { sessions: number; sets: number }) => void;
}) {
  const qc = useQueryClient();
  const [plate, setPlate] = useState("45");
  const plateLb = Number(plate) > 0 ? Number(plate) : 45;
  const a = useMemo(() => analyze(grid, plateLb), [grid, plateLb]);
  const [weeks, setWeeks] = useState(() => likelyLastWeek(grid, 45));
  // Default start: far enough back that the last day of the last imported week is today.
  const [startDate, setStartDate] = useState(() =>
    addDays(ymd(), -7 * (likelyLastWeek(grid, 45) - 1) - Math.max(0, analyze(grid, 45).days.length - 1)),
  );
  const [name, setName] = useState("Imported split");
  const [makeActive, setMakeActive] = useState(true);
  const plan = useMemo(() => planImport(grid, { startDate, plateLb, weeks }), [grid, startDate, plateLb, weeks]);

  const exerciseRows = new Set(a.days.flatMap((d) => d.exercises.map((e) => e.row)));
  const dayRows = new Set(a.days.map((d) => d.row));
  const bad = new Set(a.unreadable.map(([r, c]) => `${r}:${c}`));
  const firstWeek = a.weekCols[0] ?? 2;
  const targetCol = Math.max(1, firstWeek - 1);
  const exercises = a.days.reduce((n, d) => n + d.exercises.length, 0);

  const edit = (r: number, c: number, value: string) => setGrid(grid.map((row, i) => (i === r ? row.map((cell, j) => (j === c ? value : cell)) : row)));

  const save = useMutation({
    mutationFn: () => runImport(grid, { startDate, plateLb, weeks, routineName: name.trim() || "Imported split", makeActive }),
    onSuccess: (result) => {
      qc.invalidateQueries();
      onDone(result);
    },
  });

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(startDate);

  return (
    <>
      <p className="num text-ink-2">
        Found <b className="text-ink">{a.days.length} days</b>, <b className="text-ink">{exercises} exercises</b> and{" "}
        <b className="text-ink">{a.weekCols.length} weeks</b>.
        {a.unreadable.length ? (
          <>
            {" "}
            <b className="text-bad">
              {a.unreadable.length} {a.unreadable.length === 1 ? "cell" : "cells"} could not be read
            </b>{" "}
            and {a.unreadable.length === 1 ? "is" : "are"} outlined in red. Fix or clear {a.unreadable.length === 1 ? "it" : "them"}; anything left unreadable is skipped.
          </>
        ) : null}
      </p>
      {fromScreenshot ? (
        <p className="mt-2 text-sm text-ink-2">
          Check the numbers against your sheet before importing. Decimal points are the most common miss: 27.5 can come
          through as 275.
        </p>
      ) : null}

      <div className="-mx-4 mt-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <table className="border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 min-w-44 bg-bg py-2 pr-2 text-left font-semibold text-ink-2">Exercise</th>
              <th className="min-w-28 px-1 py-2 text-left font-semibold text-ink-2">Sets × reps</th>
              {a.weekCols.map((c, i) => (
                <th key={c} className="num min-w-24 px-1 py-2 text-left font-semibold text-ink-2">
                  Week {i + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, r) => {
              const isExercise = exerciseRows.has(r);
              const isDay = dayRows.has(r);
              if (!isExercise && !isDay) return null;
              if (isDay) {
                return (
                  <tr key={r}>
                    <td className="sticky left-0 z-10 bg-bg pt-4 pr-2 pb-1">
                      <input
                        aria-label="Day name"
                        className={`${gridInput} border-transparent text-base font-bold`}
                        value={row[0]}
                        onChange={(e) => edit(r, 0, e.target.value)}
                      />
                    </td>
                    <td colSpan={a.weekCols.length + 1} />
                  </tr>
                );
              }
              const targetBad = (row[targetCol] ?? "").trim() !== "" && !parseTarget(row[targetCol]);
              return (
                <tr key={r}>
                  <td className="sticky left-0 z-10 bg-bg py-0.5 pr-2">
                    <input aria-label="Exercise name" className={`${gridInput} border-transparent font-medium`} value={row[0]} onChange={(e) => edit(r, 0, e.target.value)} />
                  </td>
                  <td className="px-1 py-0.5">
                    <input
                      aria-label={`${row[0]} target`}
                      aria-invalid={targetBad}
                      className={`${gridInput} ${targetBad ? "border-bad" : "border-line"}`}
                      value={row[targetCol] ?? ""}
                      onChange={(e) => edit(r, targetCol, e.target.value)}
                    />
                  </td>
                  {a.weekCols.map((c, i) => {
                    const unreadable = bad.has(`${r}:${c}`);
                    const kind = parseCell(row[c] ?? "", plateLb).kind;
                    return (
                      <td key={c} className="px-1 py-0.5">
                        <input
                          aria-label={`${row[0]}, week ${i + 1}`}
                          aria-invalid={unreadable}
                          className={`${gridInput} ${unreadable ? "border-bad text-bad" : kind === "injury" ? "border-line text-warn" : "border-line"}`}
                          value={row[c] ?? ""}
                          onChange={(e) => edit(r, c, e.target.value)}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-7 grid gap-4 sm:grid-cols-2">
        <Field label="Name for this split">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Date of the first day of week 1" hint="Each day in the split lands on the next date, and each week seven days later.">
          <input className={`${inputClass} num`} type="date" max={ymd()} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        {a.weekCols.length > 1 ? (
          <Field label="Weeks to import" hint="Leave out weeks that only hold numbers carried forward, not sessions you did.">
            <select className={inputClass} value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {a.weekCols.map((_, i) => (
                <option key={i} value={i + 1}>
                  {i === 0 ? "Week 1 only" : `Weeks 1 to ${i + 1}`}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {a.usesPlates ? (
          <Field label="Pounds that one “p” stands for" hint="1p x 8 is logged as this weight. 1p + 25 adds 25 to it.">
            <input className={`${inputClass} num`} inputMode="decimal" value={plate} onChange={(e) => setPlate(e.target.value.replace(/[^\d.]/g, ""))} />
          </Field>
        ) : null}
        <label className="flex min-h-12 items-center gap-3 self-end rounded-md bg-surface-2 px-3.5">
          <input type="checkbox" className="size-4 accent-(--ink)" checked={makeActive} onChange={(e) => setMakeActive(e.target.checked)} />
          <span className="font-semibold">Use this as my current split</span>
        </label>
      </div>

      <p className="num mt-5 text-ink-2">
        This will add <b className="text-ink">{plan.sessions.length} sessions</b> with{" "}
        <b className="text-ink">{plan.sessions.reduce((n, s) => n + s.sets, 0)} logged sets</b>
        {plan.sessions.length ? (
          <>
            , from {plan.sessions[0].date} to {plan.sessions[plan.sessions.length - 1].date}
          </>
        ) : null}
        .{plan.futureSkipped
          ? ` ${plan.futureSkipped} ${plan.futureSkipped === 1 ? "session falls" : "sessions fall"} after today with that start date and ${plan.futureSkipped === 1 ? "is" : "are"} left out.`
          : ""}
      </p>

      <div className="mt-3">
        <ErrorNote error={save.error} />
      </div>
      <div className="mt-4 flex gap-2">
        <Button onClick={onStartOver} disabled={save.isPending}>
          Start over
        </Button>
        <Button variant="primary" className="flex-1" disabled={save.isPending || !validDate || exercises === 0} onClick={() => save.mutate()}>
          {save.isPending ? "Importing…" : "Import"}
        </Button>
      </div>
    </>
  );
}
