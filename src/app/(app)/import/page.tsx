"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, EllipsisVertical } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/providers";
import { Button, ErrorNote, Field, LinkButton, NotLoaded, inputClass } from "@/components/ui";
import { monthDay, num, numberChars, repRange, shortDate, typedNumber } from "@/lib/format";
import { useToday } from "@/lib/hooks";
import { chooseImport, unsettled, openSheet, saveImport, startImports, updateImport, useImport, type ImportJob } from "@/lib/import-job";
import { fetchExisting } from "@/lib/import-writes";
import { dateSpan, defaultStart, isDate, likelyLastWeek, planImport, type LeftOut } from "@/lib/run-import";
import { analyze, loggedSets, parseCell, parsePasted, parseTarget, readSheet, WEEK_COL, weekdayOf, type Role, type Sheet, type Target, type Unit } from "@/lib/sheet-import";

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export default function ImportPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const userId = user?.id;
  const job = useImport(userId);
  useEffect(() => {
    if (userId) startImports(userId, qc);
  }, [userId, qc]);
  const { done, sheet, source } = job;

  return (
    <>
      <header className="mb-5 flex min-h-12 items-center gap-3">
        <LinkButton href="/settings" size="icon-sm" aria-label="Back to settings">
          <ArrowLeft size={18} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-bold">Import workouts</h1>
      </header>

      {job.leftover && job.phase !== "failed" ? (
        <p role="status" className="mb-5 rounded-md bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
          An earlier import was cut off. What it had saved is being sorted out.
        </p>
      ) : null}

      {done ? (
        <div className="rounded-lg bg-surface p-5">
          <p className="flex items-center gap-2 text-lg font-bold">
            <Check size={20} aria-hidden /> Imported
          </p>
          <p className="num mt-1 text-ink-2">
            {done.workouts
              ? `${many(done.workouts, "workout")} with ${many(done.sets, "set")} ${done.workouts === 1 ? "is" : "are"} now in your history.`
              : "The split is saved. No past workouts were added."}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <LinkButton href="/workout" variant="primary">
              Go to workout
            </LinkButton>
            <LinkButton href="/history">See history</LinkButton>
            <Button variant="quiet" onClick={() => updateImport({ phase: "editing", done: null })}>
              Import another
            </Button>
          </div>
        </div>
      ) : sheet ? (
        <Review sheet={sheet} job={job} />
      ) : (
        <>
          <p className="mb-5 text-ink-2">
            Bring in a lifting spreadsheet: days down the side, one column per week, cells like{" "}
            <span className="num font-semibold text-ink">35 x 12</span>. You check everything before it is saved.
          </p>
          <Field label="Import from" className="mb-5">
            <select className={inputClass} value={source} onChange={(e) => updateImport({ source: e.target.value as ImportJob["source"] })}>
              <option value="paste">Cells pasted from a spreadsheet</option>
              <option value="screenshot">A screenshot of the spreadsheet</option>
            </select>
          </Field>
          {source === "paste" ? <PasteSource text={job.text} /> : <ScreenshotSource />}
        </>
      )}
    </>
  );
}

const hasExercises = (sheet: Sheet) => analyze(sheet, 45).days.some((d) => d.exercises.length > 0);

function PasteSource({ text }: { text: string }) {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const sheet = readSheet(parsePasted(text));
        if (hasExercises(sheet)) openSheet(user?.id, sheet, likelyLastWeek(sheet, 45));
        else setError("No exercises found. Copy the whole table, including the exercise names and the week headings.");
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
            updateImport({ text: e.target.value });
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

function ScreenshotSource() {
  const { user } = useAuth();
  const userId = user?.id;
  const [progress, setProgress] = useState<number | null>(null);
  const read = useMutation({
    mutationFn: async (file: File) => {
      setProgress(0);
      const { readScreenshot } = await import("@/lib/ocr");
      const sheet = readSheet(await readScreenshot(file, setProgress));
      if (!hasExercises(sheet)) throw new Error("No exercises were found in that image. Try a sharper screenshot, or paste the cells instead.");
      return sheet;
    },
    // The same picture would only fail the same way again, slowly.
    retry: false,
    networkMode: "always",
    onSuccess: (sheet) => openSheet(userId, sheet, likelyLastWeek(sheet, 45)),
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
  "num h-9 w-full rounded-sm border bg-transparent px-2 text-sm placeholder:text-ink-3 focus:border-ink focus:bg-surface-2 focus:outline-none";

const ROLES: { value: Role; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "exercise", label: "Exercise" },
  { value: "more", label: "More sets of the exercise above" },
  { value: "rest", label: "Rest day" },
  { value: "ignored", label: "Leave out" },
];

/** Changes what a row was read as. The phone's own picker opens over a small button. */
function RoleMenu({ role, name, onChange }: { role: Role; name: string; onChange: (r: Role) => void }) {
  return (
    <span className="relative grid size-9 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-surface-2 hover:text-ink has-focus-visible:outline-2 has-focus-visible:outline-accent">
      <EllipsisVertical size={16} aria-hidden />
      <select
        aria-label={`What ${name || "this row"} is`}
        className="absolute inset-0 w-full cursor-pointer text-[1rem] opacity-0"
        value={role}
        onChange={(e) => onChange(e.target.value as Role)}
      >
        {ROLES.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

const targetText = (t: Target) => `${t.sets} × ${repRange(t.repMin, t.repMax, t.toFailure)}`;
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const WHY_SHORT: Record<LeftOut, string> = { future: "after today", taken: "already logged", clash: "same date" };

function whyLeftOut(why: LeftOut, n: number): string {
  const days = `${many(n, "workout")} ${n === 1 ? "is" : "are"} left out because`;
  if (why === "taken") return `${days} you already have a workout logged on ${n === 1 ? "that date" : "those dates"}`;
  if (why === "future") return `${days} ${n === 1 ? "its date is" : "their dates are"} after today`;
  return `${days} another workout in this sheet lands on the same date`;
}

/** A date with its weekday, and the year when it is not this one. */
const fullDate = (date: string, today: string) => `${shortDate(date)}${date.slice(0, 4) === today.slice(0, 4) ? "" : `, ${date.slice(0, 4)}`}`;

/** Lists a few dates in full and counts the rest. */
function dateList(dates: string[]): string {
  const shown = [...dates].sort().slice(0, 6).map(monthDay).join(", ");
  return dates.length > 6 ? `${shown} and ${dates.length - 6} more` : shown;
}

function Review({ sheet, job }: { sheet: Sheet; job: ImportJob }) {
  const today = useToday();
  const { name, weeks, plate } = job.choices;
  const plateOk = typedNumber(plate) > 0;
  const plateLb = plateOk ? typedNumber(plate) : 45;
  // Follows the weeks chosen until a date is picked.
  const startDate = job.choices.startDate ?? defaultStart(sheet, plateLb, weeks, today);

  // With no year in the headings, sets filled in far ahead look just like a sheet from last year.
  const first = sheet.weeks[0]?.date;
  const nextYear = sheet.yearGuessed && first ? `${Number(first.slice(0, 4)) + 1}${first.slice(4)}` : null;
  const otherYear = nextYear && isDate(nextYear) && nextYear <= today && startDate !== nextYear ? nextYear : null;
  const span = useMemo(() => dateSpan(sheet, { startDate, plateLb, weeks, today }), [sheet, startDate, plateLb, weeks, today]);
  const logged = useQuery({
    queryKey: ["history", "import", span?.from, span?.to],
    enabled: !!span,
    staleTime: 0,
    queryFn: async () => {
      const rows = await fetchExisting(span!.from, span!.to);
      // What a try that was cut off saved is being sorted out, so it is not a logged workout.
      const left = unsettled();
      return rows.filter((w) => !left.includes(w.id));
    },
  });
  const existing = logged.data;
  const plan = useMemo(
    () => planImport(sheet, { startDate, plateLb, weeks, today, existing: existing ?? [] }),
    [sheet, startDate, plateLb, weeks, today, existing],
  );
  const checked = !span || existing !== undefined;
  const a = plan.analysis;

  const edit = (r: number, c: number, value: string) =>
    updateImport({ sheet: { ...sheet, cells: sheet.cells.map((row, i) => (i === r ? row.map((cell, j) => (j === c ? value : cell)) : row)) } });
  const setRole = (r: number, role: Role) => updateImport({ sheet: { ...sheet, roles: sheet.roles.map((x, i) => (i === r ? role : x)) } });

  const running = job.phase === "running";

  const training = a.days.filter((d) => !d.rest);
  const restDays = a.days.length - training.length;
  const exercises = training.reduce((n, d) => n + d.exercises.length, 0);
  const orphans = new Set(a.orphans);
  const firstRow = new Map(a.days.flatMap((d) => d.exercises.map((e) => [e.rows[0], e] as const)));
  const exerciseOf = new Map(a.days.flatMap((d) => d.exercises.flatMap((e) => e.rows.map((r) => [r, e] as const))));
  const dayIndex = new Map(a.days.map((d, i) => [d.row, i]));
  const leftOut = new Map(plan.leftOut.map((x) => [`${x.week}:${x.day}`, x.why]));
  // Cells in weeks that are not being imported don't need fixing.
  const inUse = (key: string) => Number(key.split(":")[1]) < WEEK_COL + weeks;
  const badCount = [...a.unreadable].filter(inUse).length;
  const weekName = (w: number) => upperFirst(sheet.weeks[w].label);
  const dated = !!sheet.weeks[0]?.date;
  const skippedWeeks = sheet.weeks.slice(weeks);
  const skippedEmpty = skippedWeeks.every((_, i) => sheet.cells.every((row, r) => !exerciseOf.has(r) || row[WEEK_COL + weeks + i].trim() === ""));
  const replaced = plan.replaces.length;
  // With every workout left out, all an import could add is an empty copy of the split.
  const nothingNew = checked && plan.sessions.length === 0 && plan.leftOut.length > 0;
  const isProgram = sheet.cells.every((row, r) => !exerciseOf.has(r) || row.slice(WEEK_COL).every((c) => c.trim() === ""));
  // A log with no days in it is not a split to train from, and would count every other day as missed.
  const makeActive = job.choices.makeActive ?? (training.length > 1 && (plan.sessions.length > 0 || isProgram));
  // One real set, to say in words how the two numbers in a cell were taken. The one with the most
  // reps, as that is where taking them the wrong way round looks wrong.
  const example = training
    .flatMap((d) => d.exercises)
    .flatMap((ex) => sheet.weeks.slice(0, weeks).map((_, w) => ({ ex, w, set: loggedSets(sheet, ex, w, plateLb).sets.filter((s) => s.weight > 0).sort((a, b) => b.reps - a.reps)[0] })))
    .filter((x) => x.set)
    .sort((a, b) => b.set!.reps - a.set!.reps)[0];
  const looksLikePlan = [...a.unreadable].filter(inUse).some((key) => {
    const [r, c] = key.split(":").map(Number);
    return c >= WEEK_COL && !!parseTarget(sheet.cells[r][c]);
  });

  const someKg = sheet.cells.some((row, r) => exerciseOf.has(r) && (/\(\s*kgs?\s*\)/i.test(row[0]) || row.slice(WEEK_COL).some((c) => /\d\s*kg/i.test(c))));

  const problems = [
    a.unnamed.length ? `${a.unnamed.length === 1 ? "A row needs" : `${a.unnamed.length} rows need`} a name. ${a.unnamed.length === 1 ? "It is" : "They are"} outlined in red above.` : null,
    a.orphans.length
      ? `${a.orphans.length === 1 ? "A row marked in red has" : `${a.orphans.length} rows marked in red have`} nothing above to belong to. Use the ⋮ menu to make a row above a day, or leave ${a.orphans.length === 1 ? "it" : "them"} out.`
      : null,
    exercises === 0 ? "There are no exercises to import." : null,
    sheet.weeks.length && !isDate(startDate) ? "Choose a start date." : null,
    a.usesPlates && !plateOk ? "Enter how many pounds one “p” stands for." : null,
    nothingNew
      ? plan.leftOut.every((x) => x.why === "taken")
        ? "Every workout in this sheet is already in your log, so there is nothing to import."
        : "None of the workouts in this sheet would be added, for the reasons above, so there is nothing to import."
      : null,
  ].filter((p) => p != null);

  return (
    <fieldset disabled={running} className="min-w-0">
      <p className="num text-ink-2">
        Found <b className="text-ink">{many(training.length, "day")}</b>
        {training.length ? ` (${training.map((d) => d.name || "no name").join(", ")})` : ""}
        {restDays ? (
          <>
            , <b className="text-ink">{many(restDays, "rest day")}</b>
          </>
        ) : null}
        , <b className="text-ink">{many(exercises, "exercise")}</b> and <b className="text-ink">{many(sheet.weeks.length, dated ? "date" : "week")}</b>.
        {badCount ? (
          <>
            {" "}
            <b className="text-bad">{many(badCount, "cell")} could not be read</b> and {badCount === 1 ? "is" : "are"} outlined in red. Write sets like {sheet.repsFirst ? "12 x 35" : "35 x 12"}. Sets left
            in red are skipped.
            {looksLikePlan ? ` Something like 3 x 10 could be a weight or a plan for 3 sets, so it is red too. If it is a weight, write ${sheet.repsFirst ? `10 x 3 ${sheet.unit}` : `3 ${sheet.unit} x 10`}.` : ""}
          </>
        ) : null}
      </p>
      <p className="mt-2 text-sm text-ink-2">
        If a row was read as the wrong thing, change it with the ⋮ beside it. Grey rows are left out.
        {sheet.droppedCols.length ? ` Columns not brought in: ${sheet.droppedCols.join(", ")}.` : ""}
      </p>
      {sheet.unsure ? <p className="mt-2 rounded-md bg-surface-2 px-3.5 py-3 text-sm">{sheet.unsure}</p> : null}
      {job.source === "screenshot" ? (
        <p className="mt-2 text-sm text-ink-2">
          Check the numbers against your sheet before importing. Decimal points are the most common miss: 27.5 can come
          through as 275.
        </p>
      ) : null}

      <Field
        label="These weights are in"
        hint={
          sheet.unit === "kg"
            ? "Saved in pounds, to the nearest half: 60 kg becomes 132.5 lb. A weight with its own unit keeps it."
            : "Saved in pounds. A weight written with kg is converted, to the nearest half pound."
        }
        className="mt-4 max-w-sm"
      >
        <select className={inputClass} value={sheet.unit} onChange={(e) => updateImport({ sheet: { ...sheet, unit: e.target.value as Unit } })}>
          <option value="lb">Pounds (lb)</option>
          <option value="kg">Kilograms (kg)</option>
        </select>
      </Field>

      <Field label="Sets are written" className="mt-4 max-w-sm">
        <select
          className={inputClass}
          value={sheet.repsFirst ? "reps" : "weight"}
          onChange={(e) => updateImport({ sheet: { ...sheet, repsFirst: e.target.value === "reps" } })}
        >
          <option value="weight">Weight × reps, like 135 x 8</option>
          <option value="reps">Reps × weight, like 8 x 135</option>
        </select>
      </Field>
      {example ? (
        <p className="num mt-3 rounded-md bg-surface-2 px-3.5 py-3 text-sm">
          So {example.ex.name} in {weekName(example.w)} is{" "}
          <b>
            {num(example.set!.weight)} lb for {example.set!.reps} {example.set!.reps === 1 ? "rep" : "reps"}
          </b>
          . If that is the wrong way round, change it above.
        </p>
      ) : null}

      {sheet.unit === "kg" ? (
        <p className="mt-3 text-sm">
          <b>Read as kilograms</b>
          {sheet.unitSaid ? ", as your sheet says" : ""}. What is saved, in pounds, is under each number.
        </p>
      ) : someKg ? (
        <p className="mt-3 rounded-md bg-surface-2 px-3.5 py-3 text-sm">
          <b>Parts of this sheet mention kg.</b> Weights with no unit of their own are read as pounds. If they are kilograms, choose that above.
        </p>
      ) : null}

      <div className="-mx-4 mt-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <table className="border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 min-w-44 bg-bg py-2 pr-2 text-left font-semibold text-ink-2">Exercise</th>
              <th className="min-w-28 px-1 py-2 text-left align-bottom font-semibold text-ink-2">Sets × reps</th>
              {sheet.weeks.map((_, w) => (
                <th key={w} className={`num min-w-28 px-1 py-2 text-left align-bottom font-semibold ${w < weeks ? "text-ink-2" : "text-ink-3"}`}>
                  {weekName(w)}
                  {w < weeks ? null : <span className="block text-xs font-normal">left out</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.cells.map((row, r) => {
              const role = sheet.roles[r];
              if (role === "heading") return null;
              const menu = <RoleMenu role={role} name={row[0]} onChange={(x) => setRole(r, x)} />;
              if (role === "ignored") {
                return (
                  <tr key={r} className="text-ink-3">
                    <td className="sticky left-0 z-10 bg-bg py-0.5 pr-2">
                      <div className="flex items-center">
                        {menu}
                        <span className="max-w-40 truncate px-2">{row[0] || "No name"}</span>
                      </div>
                    </td>
                    {row.slice(1).map((cell, c) => (
                      <td key={c} className="num max-w-28 truncate px-3">
                        {cell}
                      </td>
                    ))}
                  </tr>
                );
              }
              const noName = role !== "more" && row[0].trim() === "";
              const nameInput = (label: string, style: string) => (
                <input
                  aria-label={label}
                  aria-invalid={noName || orphans.has(r)}
                  placeholder="Needs a name"
                  className={`${gridInput} ${noName || orphans.has(r) ? "border-bad" : "border-transparent"} ${style}`}
                  value={row[0]}
                  onChange={(e) => edit(r, 0, e.target.value)}
                />
              );
              if (role === "day" || role === "rest") {
                const day = dayIndex.get(r)!;
                return (
                  <tr key={r}>
                    <td className="sticky left-0 z-10 bg-bg pt-4 pr-2 pb-1">
                      <div className="flex items-center">
                        {menu}
                        {nameInput("Day name", "text-base font-bold")}
                      </div>
                    </td>
                    <td className="px-3 pt-4 pb-1 text-ink-3">{role === "rest" ? "Rest day" : ""}</td>
                    {sheet.weeks.map((_, w) => {
                      const date = plan.dates[w][day];
                      const why = leftOut.get(`${w}:${day}`);
                      return (
                        <td key={w} className={`num px-3 pt-4 pb-1 whitespace-nowrap ${w < weeks && !why ? "text-ink-2" : "text-ink-3"}`}>
                          {date ? monthDay(date) : ""}
                          {why ? <span className="block text-xs">{WHY_SHORT[why]}</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              }
              const own = exerciseOf.get(r);
              const label = own?.name || row[0] || "Unnamed exercise";
              const target = parseTarget(row[1]);
              const targetBad = a.unreadable.has(`${r}:1`);
              // Say what will be saved wherever that is not simply what the box says.
              const first = firstRow.get(r);
              const saved = first && row[1].trim() !== "" && (!target || targetText(target) !== targetText(first.target)) ? targetText(first.target) : null;
              return (
                <tr key={r}>
                  <td className="sticky left-0 z-10 bg-bg py-0.5 pr-2 align-top">
                    <div className="flex items-center">
                      {menu}
                      {role === "more" ? (
                        <span className={`px-2 ${orphans.has(r) ? "text-bad" : "text-ink-3"}`}>more sets</span>
                      ) : (
                        nameInput("Exercise name", "font-medium")
                      )}
                    </div>
                  </td>
                  <td className="px-1 py-0.5 align-top">
                    <input
                      aria-label={`${label} target`}
                      aria-invalid={targetBad}
                      placeholder={first ? targetText(first.target) : ""}
                      className={`${gridInput} ${targetBad ? "border-bad text-bad" : "border-line"}`}
                      value={row[1]}
                      onChange={(e) => edit(r, 1, e.target.value)}
                    />
                    {saved ? <span className="num block px-2 pt-0.5 text-xs text-ink-3">saved as {saved}</span> : null}
                  </td>
                  {sheet.weeks.map((_, w) => {
                    const cell = row[WEEK_COL + w];
                    const unreadable = a.unreadable.has(`${r}:${WEEK_COL + w}`);
                    const read = parseCell(cell, plateLb, sheet.unit, target ?? own?.target, sheet.repsFirst);
                    const injury = read.kind === "injury";
                    // A weight turned into pounds is shown where it was typed.
                    const converted = !unreadable && read.kind === "sets" && (/kg/i.test(cell) || (sheet.unit === "kg" && /\d/.test(cell)));
                    return (
                      <td key={w} className={`px-1 py-0.5 align-top ${w < weeks ? "" : "opacity-50"}`}>
                        <input
                          aria-label={`${label}, ${weekName(w)}`}
                          aria-invalid={unreadable}
                          className={`${gridInput} ${unreadable ? "border-bad text-bad" : injury ? "border-line text-warn" : "border-line"}`}
                          // A cell holding several sets needs more room than a single one.
                          size={Math.min(40, Math.max(10, cell.length))}
                          value={cell}
                          onChange={(e) => edit(r, WEEK_COL + w, e.target.value)}
                        />
                        {converted ? <span className="num block px-2 pt-0.5 text-xs text-ink-3">{read.sets.map((s) => num(s.weight)).join(", ")} lb</span> : null}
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
          <input className={inputClass} maxLength={200} value={name} onChange={(e) => chooseImport({ name: e.target.value })} />
        </Field>
        {sheet.weeks.length ? (
          <Field
            label={dated ? `Date for the ${sheet.weeks[0].label} column` : `Date of the first day of ${weekName(0)}`}
            hint={
              dated
                ? `Read from your headings${sheet.yearGuessed ? ", which give no year, so check that it is right" : ""}. Changing it moves every date by the same amount.`
                : training.some((d) => weekdayOf(d.name) != null)
                  ? "Days named after a weekday land on that weekday. Every date is shown in the table."
                  : `Each day in the split lands on the next date, and each week ${Math.max(7, a.days.length)} days later. Every date is shown in the table.`
            }
          >
            <input className={`${inputClass} num`} type="date" max={today} value={startDate} onChange={(e) => chooseImport({ startDate: e.target.value })} />
          </Field>
        ) : null}
        {otherYear ? (
          <p className="rounded-md bg-surface-2 px-3.5 py-3 text-sm sm:col-span-2">
            Your headings give no year, and some have sets further ahead than today, so this was read as {startDate.slice(0, 4)}. If these are your
            latest workouts, with later weeks filled in ahead of time, it should be {otherYear.slice(0, 4)}.{" "}
            <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={() => chooseImport({ startDate: otherYear })}>
              Use {otherYear.slice(0, 4)}
            </button>
          </p>
        ) : null}
        {sheet.weeks.length > 1 ? (
          <div>
            <Field label="Weeks to import">
              <select className={inputClass} value={weeks} onChange={(e) => chooseImport({ weeks: Number(e.target.value) })}>
                {sheet.weeks.map((_, i) => (
                  <option key={i} value={i + 1}>
                    {i === 0 ? `${weekName(0)} only` : `${weekName(0)} to ${weekName(i)}`}
                  </option>
                ))}
              </select>
            </Field>
            {skippedWeeks.length ? (
              <p className="num mt-1.5 text-sm text-ink-2">
                {skippedWeeks.length === 1 ? `${weekName(weeks)} is` : `${weekName(weeks)} to ${weekName(sheet.weeks.length - 1)} are`} left out
                {skippedEmpty
                  ? ", with nothing filled in."
                  : weeks === likelyLastWeek(sheet, plateLb)
                    ? ` because ${skippedWeeks.length === 1 ? "it has" : "they have"} less than half as many exercises filled in as your fullest week. If you did train then, choose it here.`
                    : "."}
              </p>
            ) : null}
          </div>
        ) : null}
        {a.usesPlates ? (
          <Field label="Pounds that one “p” stands for" hint="1p x 8 is logged as this weight. 1p + 25 adds 25 to it.">
            <input className={`${inputClass} num`} inputMode="decimal" value={plate} onChange={(e) => chooseImport({ plate: numberChars(e.target.value) })} />
          </Field>
        ) : null}
        {nothingNew ? null : (
          <label className="flex min-h-12 items-center gap-3 self-end rounded-md bg-surface-2 px-3.5">
            <input type="checkbox" className="size-4 accent-(--ink)" checked={makeActive} onChange={(e) => chooseImport({ makeActive: e.target.checked })} />
            <span className="font-semibold">Use this as my current split</span>
          </label>
        )}
      </div>

      <div className="num mt-5 space-y-2 text-ink-2">
        {checked ? (
          <>
            {plan.sessions.length ? (
              <p>
                This will add the split and <b className="text-ink">{many(plan.sessions.length, "workout")}</b> with <b className="text-ink">{many(plan.setCount, "set")}</b>, from{" "}
                {fullDate(plan.sessions[0].date, today)} to {fullDate(plan.sessions[plan.sessions.length - 1].date, today)}.
              </p>
            ) : nothingNew || (sheet.weeks.length && !isDate(startDate)) ? null : (
              <p>This will add the split only, with no past workouts.</p>
            )}
            {(["taken", "future", "clash"] as const).map((why) => {
              const dates = plan.leftOut.filter((x) => x.why === why).map((x) => x.date);
              return dates.length ? (
                <p key={why}>
                  {whyLeftOut(why, dates.length)}: {dateList(dates)}.
                </p>
              ) : null;
            })}
            {replaced ? <p>{many(replaced, "day")} with nothing logged will be replaced by the workout in your sheet.</p> : null}
          </>
        ) : (
          <NotLoaded queries={[logged]} rows={1} />
        )}
      </div>

      {problems.length ? (
        <ul className="mt-3 space-y-1 rounded-md bg-bad-soft px-3.5 py-3 text-sm text-bad">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3">
        <ErrorNote error={job.error} />
      </div>
      <div className="mt-4 flex gap-2">
        <Button onClick={() => updateImport({ sheet: null, phase: "editing", error: null })} disabled={running}>
          Start over
        </Button>
        <Button
          variant="primary"
          className="flex-1"
          disabled={running || !checked || problems.length > 0}
          onClick={() => saveImport(sheet, { startDate, plateLb, weeks, today, routineName: name.trim() || "Imported split", makeActive }, plan)}
        >
          {running ? "Importing…" : "Import"}
        </Button>
      </div>
    </fieldset>
  );
}
