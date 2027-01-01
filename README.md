<p align="center">
  <img src="public/logo.png" alt="" width="88" height="88">
</p>

<h1 align="center">jub</h1>

<p align="center">
  A calorie diary and a workout log in one app, made for your phone.<br>
  <a href="https://jub-zeta.vercel.app">jub-zeta.vercel.app</a>
</p>

<p align="center">
  <img src="docs/screenshots/food.png" alt="The food diary: calories left today, macros, and meals" width="30%">
  <img src="docs/screenshots/workout.png" alt="The workout log: today's exercises with last time's numbers in grey" width="30%">
  <img src="docs/screenshots/history.png" alt="Workout history as a spreadsheet, one column per week" width="30%">
</p>

jub tracks what you eat and what you lift. The food side works like a classic calorie counter. The workout side is built around your own split, and remembers what you did last time so you know what to beat. It's a small project for its owner and a few friends, and it's free to run.

## Features

### Food

- **Find food quickly.** Search a large open food database, scan a barcode, or type in a label. Foods you log are saved, so next time is one tap.
- **Log it how you measured it.** Servings, grams, ounces, cups, tablespoons and more, including fractions like `1 1/2`.
- **Save meals you cook often.** Add the ingredients and how many servings it makes, then log a serving in one tap.
- **See more than calories.** Protein, carbs and fat up front, with fiber, sugars, sodium and others underneath. Anything a label doesn't list says so, and is never shown as zero.
- **Get warned before a mistake.** jub points out missing serving sizes, numbers that don't add up, and amounts that look far too big.
- **Set goals that fit you.** A short setup works out daily targets from your body, activity and aim. You can change any of them.

### Workouts

- **Build your own split.** Any number of days, rest days included, with sets and reps for each exercise.
- **Open the app and train.** The split follows the calendar, so the right day is already there. Training days you miss are marked as skipped.
- **Beat last time.** Your previous numbers sit in grey behind each box, and an arrow shows whether you did better.
- **Log without signal.** Sets are kept on your phone and sent once you're back online.
- **Look back your way.** See history week by week, as a spreadsheet, or by exercise with a chart of your heaviest sets.
- **Bring your old spreadsheet.** Paste the cells or use a screenshot, check what jub read, and import it.

### Everywhere

- Light and dark themes, on phone and desktop.
- Installs to your home screen from the browser.
- Your data is yours: only you can read it, and you can delete your account and everything in it from Settings.

## How it's built

| | |
|---|---|
| App | [Next.js](https://nextjs.org) (App Router), React, TypeScript |
| Styling | [Tailwind CSS](https://tailwindcss.com) |
| Data and sign-in | [Supabase](https://supabase.com) (Postgres, Auth) |
| Fetching and caching | [TanStack Query](https://tanstack.com/query) |
| Food data | [Open Food Facts](https://world.openfoodfacts.org) |
| Barcodes and screenshots | `barcode-detector` and `tesseract.js`, both running in the browser |
| Hosting | [Vercel](https://vercel.com) |

Screens run in the browser and talk to Supabase directly. Row level security in the database makes sure each person can only reach their own rows. The server has one job of its own, `/api/food`, which looks foods up in Open Food Facts and caches the answers. Screenshots are read on your device and never uploaded.

## Run it locally

You need [Node.js](https://nodejs.org) 20.9 or newer and a free [Supabase](https://supabase.com) project.

1. Install the packages:

   ```bash
   npm install
   ```

2. Set up the database by running the files in `supabase/migrations/` in order, in the Supabase SQL editor.

3. Copy `.env.example` to `.env.local` and fill in the two values from your Supabase project's API settings:

   ```bash
   NEXT_PUBLIC_SUPABASE_URL=
   NEXT_PUBLIC_SUPABASE_ANON_KEY=
   ```

4. Start it, then open [localhost:3000](http://localhost:3000):

   ```bash
   npm run dev
   ```

Before committing, check types, lint and the build:

```bash
npx tsc --noEmit -p .
npx eslint src
npx next build
```

## Where things are

```
src/app/          Screens, plus the /api/food route
src/components/   Shared pieces: food search and scanning, meals, the history sheet
src/lib/          The logic: schedule, units, food data, goals, import, unsaved sets
supabase/         Database migrations and email templates
```

Good places to start reading are `src/lib/schedule.ts`, which decides which day of the split falls on which date, and `src/lib/unsaved.ts`, which keeps sets safe until the database has them.

## Credits

Food data comes from [Open Food Facts](https://world.openfoodfacts.org), made by its volunteers and available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).

jub gives estimates to help you keep track. It isn't medical advice.
