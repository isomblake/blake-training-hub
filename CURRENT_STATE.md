# Current State

**Last reconciled:** 2026-12-29  
**Repository branch inspected:** `main`  
**Latest inspected main commit:** `3e51a3262c77c0a1f9edd9e6357e66c0859c5046`

## Application and hosting

- Production application: https://blake-training-hub.vercel.app
- Repository: https://github.com/isomblake/blake-training-hub
- Main branch deploys through Vercel.
- Stack and current file layout are described in `SYSTEM_ARCHITECTURE.md`.

## Verified repository features

The current repository contains:
- Workout app source in `src/App.jsx`.
- Separate analytics component and stylesheet.
- Supabase client configuration module.
- Workout session integrity helper and test.
- Runtime bundle check script.
- GitHub Actions CI workflow for integrity test, build, and runtime-bundle verification.
- Service worker and push-notification Edge Function source.
- Health-sync Edge Function source.
- Historical schema, migration, backfill, and cardio-history SQL/JS artifacts.

Presence of source code does not prove that a remote function is deployed or operational. Verify live status before making that claim.

## Latest known merged work

### PR #44 — Add Meso 7 and independent cardio timer
**Status:** Merged to main  
Added Meso 7 programming and independent cardio timer/cardio history work. Cardio setup SQL is in the repository. Verify actual live cardio history behavior before asserting all pieces are fully operational.

### PR #45 — Fix Meso 7 live lateral raise load and collapse completed warm-up
**Status:** Merged to main  
- Meso 7 DB Lateral Raise base load is 12.5 lb.
- Meso 7 live next-set calculations avoid applying the generic weekly increment to the programmed base load.
- Completed pre-lifting warm-up timer collapses to a compact completion row and can be reopened.
- User reviewed preview and said it looked good; initial reported load issue prompted the correction. Confirm live behavior when relevant.

### PR #46 — Replace second Meso 7 hip thrust with cable kickback
**Status:** Merged to main  
- Lower A retains Smith Hip Thrust.
- Lower B replaces Smith Hip Thrust with Cable Glute Kickback, 3 sets, 12–20 reps, target 15, starting 15 lb.
- User reviewed preview and approved.
- App source change only; no database/schema change.

## User-confirmed equipment

Dumbbells: 5, 10, 12.5, 15, 20, 25, and 30 lb.

## Planned / in-progress product direction

These are intentions, not necessarily implemented:
- Nutrition logging and analytics: calories, protein, macros, low-friction food capture, and weight trends.
- Apple Health / HealthKit integration, potentially through a native iPhone companion app.
- Integrated analysis of training, nutrition, cardio/activity, and recovery.
- More intelligent recommendations only after reliable data collection and validation.

## Known caveats and unresolved verification

- Legacy `MASTER_BRIEF.md` and `CLAUDE.md` contain stale descriptions and equipment information. They remain useful historical context but should not override current code or newer user-confirmed facts.
- The actual current live database row counts and production integration status were not re-read as part of this documentation reconstruction.
- No complete automated end-to-end test of every workout flow has been performed for this documentation change.
- The Meso 7 DB Lateral Raise production behavior should be confirmed in a real workout context when the user next trains.
- Preview and production may share Supabase credentials; avoid preview writes.
- Nutrition and HealthKit are not documented as fully implemented.

## Current development priority

Preserve the working Meso 7 workout experience. New work should be isolated, justified, previewed, and tested. Nutrition and HealthKit planning should not destabilize workout logging or existing analytics.
