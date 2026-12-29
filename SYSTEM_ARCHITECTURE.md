# System Architecture

**Last inspected:** 2026-12-29  
**Repository:** https://github.com/isomblake/blake-training-hub

## Verified current stack

- Front end: React 18, Create React App / react-scripts 5.
- Hosting: Vercel; production is deployed from GitHub `main`.
- Data: Supabase Postgres accessed with `@supabase/supabase-js`.
- Main workout implementation: `src/App.jsx`.
- Analytics implementation: `src/AnalyticsDashboard.jsx` and `src/AnalyticsDashboard.css`.
- Entry point: `src/index.js`.
- Browser service worker: `public/sw.js`.
- Supabase Edge Functions in repository: `send-push` and `sync-health`.
- CI workflow: `.github/workflows/workout-hub-ci.yml`; pull requests to main and pushes to main/fix branches run integrity tests, production build, and runtime-bundle verification.
- Relevant tests/helpers: `scripts/workoutSessionIntegrity.test.cjs`, `src/workoutSessionIntegrity.js`, `scripts/check-runtime-bundle.cjs`.

## Architecture notes

The early `MASTER_BRIEF.md` describes a much earlier single-file PWA. That description is historical, not a complete description of the current repository. The app has since grown: analytics has separate component and stylesheet files, health sync and database migration artifacts exist, and a test/CI workflow is present.

Do not assume the historical architecture description is still current. Inspect the actual source and package configuration before making architectural claims or changes.

## Data model

The repository includes `supabase-schema.sql` with core entities including:
- `exercises`: exercise metadata, equipment, muscle group, cable ratio, and video references.
- `mesocycles`: training blocks.
- `routines` and `routine_exercises`: template-oriented schema structures.
- `sessions`: dated workout records, mesocycle/week references, status, notes, and duration.
- `sets`: individual set records linked to sessions and exercises.
- `body_comp`: body weight/body-composition and related measurements.
- `muscle_volume`: weekly muscle-volume records.
- `volume_landmarks`: reference MEV/MAV/MRV values.

The schema file is a source artifact, not proof that every listed table is currently populated or actively used. Some routines have historically been hardcoded in `src/App.jsx`. Verify current runtime use and live database state before making claims about population, row counts, RLS, or dependencies.

Additional repository artifacts include cardio history setup SQL, health-daily setup/backfill files, session feedback/skip-tracking migration, and Edge Function source. Treat SQL and migrations as potentially consequential; never execute them merely to inspect or document them.

## Training implementation

Current workout programming and progression logic are primarily in `src/App.jsx`. The code includes mesocycle configuration, routine definitions, load/rep targets, deload handling, session management, set logging, progression calculations, timers, and warm-up behavior. Exact details change; inspect the current `main` version before editing.

Analytics is implemented separately. Inspect its data queries and assumptions before extending it.

## Integrations and planned direction

- Apple Health / HealthKit is a strategic direction for weight, activity, and recovery data. A native iPhone companion is a planned approach discussed in project conversations; do not describe it as complete without code and end-to-end verification.
- Health sync Edge Function source exists in the repository. Its deployed status, supported data types, and production behavior must be verified before being described as operational.
- Nutrition tracking is a planned development area. Desired capabilities include food logging, calorie/protein and macro tracking, weight trends, and nutrition analytics. Do not assume AI photo recognition or nutrition ingestion already exists.
- Cardio history work was included in PR #44; the setup SQL is present in the repository. Confirm current runtime behavior and live database state before claiming end-to-end status.

## Equipment and load increments

A legacy `CLAUDE.md` states dumbbells available at 5, 10, 15, 20, 25, and 30 lb and says DB exercises use 5-lb increments. Later project context explicitly confirms an available 12.5-lb dumbbell option as well. Therefore the legacy inventory is outdated and must not be treated as authoritative. Current known dumbbell options: 5, 10, 12.5, 15, 20, 25, and 30 lb.

The legacy file also describes Smith/barbell/carriage increments of 5 lb and cable increments of 2.5 lb. Preserve the current code's load-step logic and verify all derivation sites before changing it. Never invent an equipment increment.

## Development and validation

- Make minimal, targeted edits.
- Run `npm run test:integrity`, `npm run test:runtime-bundle`, and `npm run build` where the available environment permits.
- CI currently runs these checks. Verify the actual workflow result for the specific PR; do not infer success from the existence of a workflow.
- Build success does not replace visual/functional preview verification.
- Preview testing must avoid production database writes when preview shares production credentials.
- Production release requires explicit approval.
