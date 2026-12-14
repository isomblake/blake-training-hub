# Training Intelligence Architecture & Audit

**Status:** Initial read-only audit — 2026-12-13  
**Repository:** `isomblake/blake-training-hub`  
**Production app:** https://blake-training-hub.vercel.app  
**Supabase project:** `bahpdsjlshwphqjdxusi` (Blake's RP)  
**Audit branch:** `audit/training-intelligence-architecture`

## 1. Purpose and guardrails

Evolve the existing Workout Hub into a reliable training intelligence platform. Do not rebuild the tracker.

Non-negotiable constraints:

- Preserve all existing workout history and current workout workflows.
- Audit before coding; prefer small, reversible changes.
- Do not modify production data or programming as part of analysis.
- Test changes before deployment and explain production impact before release.
- The evaluator is read-only: it may analyze and recommend, but must not edit workouts, sets, routines, mesocycles, or progression targets.
- Any future approved programming write must be explicitly approved and auditable.
- Preserve the user's subjective notes verbatim. No automatic rewriting or interpretation in the stored source note.

## 2. Current architecture (verified)

### Application

- React 18 application created with Create React App / `react-scripts` 5.
- Main workout UI is in `src/App.jsx`; analytics is separated into `src/AnalyticsDashboard.jsx`.
- Supabase client is imported from `src/supabaseClient`.
- Hosted on Vercel and connected to GitHub's `main` branch.
- Current user-facing workflow includes routine/week selection, exercise cards, Start Session, Finish Session, a session review, Back to Edit, and Confirm & Save.
- Workout logging and session operations are implemented in the main app's database helper.
- Browser/PWA behavior includes service-worker registration and push notification support.
- The master brief describes the app as a single-user PWA. Confirm the actual auth/client configuration before making access-control changes.

### Data model — live database snapshot

The following row counts were observed during this audit:

| Table | Rows | Current role / observation |
|---|---:|---|
| `sessions` | 196 | 171 completed; 25 in progress |
| `sets` | 3,584 | Individual logged sets |
| `exercises` | 103 | Exercise library |
| `mesocycles` | 7 | Meso metadata |
| `routines` | 0 | Table exists, currently unused |
| `routine_exercises` | 0 | Table exists, currently unused |
| `volume_landmarks` | 13 | MEV/MAV/MRV reference values |
| `muscle_volume` | 0 | Table exists; current analytics should be checked for derived calculations |
| `health_daily` | 660 | Historical daily Apple Health/Shortcut data |
| `healthkit_daily` | 0 | Newer HealthKit-specific table, empty |
| `healthkit_workouts` | 0 | Newer HealthKit workout table, empty |
| `healthkit_body_samples` | 0 | Newer HealthKit body sample table, empty |
| `healthkit_sync_devices` | 0 | Newer HealthKit sync-device table, empty |
| `body_comp` | not counted in this snapshot | Existing legacy table; inspect before any reuse |
| `push_subscriptions` | not counted in this snapshot | PWA push support |

### Session identity and relationships

- All 196 sessions currently have `routine_id IS NULL` and `mesocycle_id IS NULL`.
- `routines` and `routine_exercises` are empty.
- The current app identifies a session by its date, week number, and a routine key stored in `sessions.notes` (for example, a Meso/week/day/routine label).
- The main app queries candidate sessions by week number and a matching routine label in `sessions.notes`.
- The session `notes` field is therefore already operational metadata. Do not repurpose it for free-text subjective feedback.
- The database contains `sessions.feedback_notes TEXT`, added by a December 13 migration. It is the intended existing field to investigate/reuse for verbatim session notes.
- Do not backfill routine or mesocycle foreign keys until the historical routine-key patterns and mesocycle date ranges have been reconciled and reviewed.

### Set-level performance data

- `sets` stores session ID, exercise ID, set number, reps, weight, rest, set duration, numeric `rpe`, and notes.
- The current logger serializes band and actual RIR into `sets.notes` as tokens such as `band:<value>|rir:<value>`.
- Session-level planned RIR is stored in `sessions.rir` as text.
- Do not assume `sets.rpe` is populated or that the existing RIR token is equivalent to Apple effort.
- The app's set upsert identifies a set by session, exercise and set number. Preserve this behavior unless a separate integrity review proves a change is needed.

### Workout state and workflow

- `getOrCreateSession` creates `in_progress` sessions and uses the session notes routine key to find/reuse sessions.
- `finishSession` changes status to `completed` and writes duration.
- The finish flow displays a review, allows returning to edit, then confirms and saves.
- The exercise UI includes a skipped-exercise toggle. Its persistence semantics and how skipped items appear in history/analytics still need explicit verification.
- Current session completion logic updates the date to the actual completion date when needed.
- The app also writes the next routine index to localStorage. Do not assume localStorage is absent or unused; test PWA persistence behavior before changing that state flow.

## 3. Health data status

### Existing historical source

- `health_daily` contains 660 daily rows from 2024-07-01 through 2026-04-21.
- Steps are populated on all 660 days.
- HRV SDNN is populated on 466 days.
- Resting heart rate is populated on 456 days.
- Existing columns include steps, active energy, exercise minutes, walking heart rate, resting heart rate, HRV SDNN, flights climbed, weight, body-fat percentage, stand minutes, VO2 max, source and creation timestamp.
- The existing `sync-health` Edge Function accepts a JSON `readings` array of weight/body-fat readings, converts pounds to kilograms and upserts by date. It is not a full Apple Watch workout/HealthKit ingestion pipeline.
- Its implementation uses the Supabase service-role key and currently has wildcard CORS. Review endpoint authentication and request validation before extending it.

### Newer HealthKit schema

The database has dedicated HealthKit tables with user ownership and soft-delete/update metadata:

- `healthkit_daily`: daily steps, active/basal energy, exercise minutes, distance, walking/resting HR, HRV SDNN, VO2 max, flights, stand hours, weight and body-fat percentage; includes timezone and reconciliation timestamps.
- `healthkit_workouts`: HealthKit UUID, activity type, start/end, duration, energy, distance, indoor flag, source and device metadata.
- `healthkit_body_samples`: HealthKit UUID, sample type, value/unit, measurement time and source metadata.
- `healthkit_sync_devices`: device identity, app version, sync status, last attempts/success/reconciliation, errors and records-synced count.

All four HealthKit tables were empty at audit time. No native Swift/SwiftUI companion app was identified in the workout repository. Treat HealthKit as planned infrastructure, not a working integration.

Integration principles:
- Use HealthKit authorization only for the metrics actually required.
- Support historical backfill and incremental sync, including deletions/reconciliation where supported.
- Preserve HealthKit UUIDs and source/device metadata for idempotency and provenance.
- Store timestamps with timezone awareness; daily aggregates must retain the local calendar date and timezone used to calculate them.
- Classify Apple workouts (strength training, walking, etc.) and do not count walking as resistance training.
- Match Apple strength workouts to app sessions by time overlap/duration as a candidate link, not by silently merging or double-counting.
- Keep Apple workout effort separate from the app's Easy/Moderate/Hard subjective rating.

## 4. Access control and database findings

The live policy inspection found permissive `public` policies with `USING (true)` and `WITH CHECK (true)` on core tables including sessions, sets, exercises, mesocycles, routines, routine_exercises, health_daily and push_subscriptions. The push_subscriptions table has duplicate permissive policies.

The newer HealthKit tables instead have authenticated-user policies constrained by `auth.uid() = user_id`.

Supabase's security advisor returned no lints during this audit, but the explicit policy inspection still shows broad access. Treat this as a security design issue requiring investigation, not as proof that data has been exposed. Do not tighten policies until the app's auth model, anon-key usage, edge functions, PWA push flow and production behavior are understood. Plan a safe, testable access-control change separately.

The performance advisor also reported:
- Four foreign keys without covering indexes (routine_exercises.exercise_id, routine_exercises.routine_id, routines.mesocycle_id, sessions.routine_id).
- RLS auth-function evaluation warnings on the four HealthKit tables.
- Several unused indexes and duplicate permissive policies on push_subscriptions.

These are findings to prioritize only when the related tables and access paths are actively used. Do not perform index/policy cleanup as part of the initial feature work.

## 5. Subjective feedback design

Use the existing `sessions.feedback_notes` column for session notes after confirming migration details and UI data flow.

Add one constrained session-level effort value:
- `easy`
- `moderate`
- `hard`

Design requirements:
- Keep effort separate from planned/actual RIR and Apple Watch effort.
- Preserve raw typed or dictated text exactly as captured.
- Dictation should use iOS keyboard dictation / native speech-to-text behavior where available; no server-side rewriting.
- Keep Start Session, Finish Session, review, Back to Edit and Confirm & Save behavior intact.
- Notes/effort should save only to the current session and survive navigating back to edit or reopening an in-progress session.
- No new table is justified unless later requirements demonstrate that the existing session row cannot safely support the feature.

## 6. Garage temperature source

The user's device is described as a Govee Home temperature monitor, but the exact model is not yet confirmed.

Before selecting an integration:
1. Obtain the exact model number from the device label or Govee Home device details.
2. Determine whether the model supports cloud API, LAN API, Bluetooth-only access, or CSV/data export.
3. Confirm historical retention and export granularity.
4. Prefer a simple periodic CSV import if automatic retrieval adds disproportionate complexity.
5. Store source, measurement timestamp, timezone, temperature unit and sensor identity.
6. Associate temperature with a workout's actual start/end interval; avoid using a daily average as if it were the workout-time temperature.

Do not purchase additional hardware until compatibility is established.

## 7. Evaluator architecture

Build a read-only evaluator in two layers.

### Layer A — deterministic evidence

Produce reproducible calculations and provenance:
- Completed training sessions and adherence.
- Exercise-level sets, reps, load, rep performance and estimated progression.
- Actual RIR observations (parsed from existing set notes) and planned RIR (session-level).
- Weekly muscle volume, with explicit rules for primary/secondary muscle credit and skipped/partial work.
- Exercise/session omissions and incomplete workouts.
- Subjective Easy/Moderate/Hard and verbatim notes.
- Apple Health daily trends and classified workouts, once sync is operational.
- Walking/activity trends, explicitly accounting for the user's recent reduction in walking.
- Garage temperature at workout time, once available.
- Data coverage, missingness, confidence and source timestamps.

Compare the most recently completed training week with the preceding 3–4 comparable weeks. Respect mesocycle/week context and deload weeks; avoid treating a planned deload as regression.

### Layer B — AI interpretation

The model receives structured measurements plus definitions and limitations. It returns:
1. Measurable findings.
2. Interpretations (clearly labeled as hypotheses, not facts).
3. Recommendations with rationale.
4. Confidence and missing-data caveats.
5. What to monitor next week.

The evaluator must never write to training tables or alter programming. Keep a separate record of evaluation inputs/outputs and versioning when implementation begins, so conclusions can be reproduced.

## 8. Recommended implementation sequence

1. **Complete this audit and validate the unresolved items:** auth/access model, session metadata conventions, skipped-item persistence, migration history, analytics calculations and current production build baseline.
2. **Feedback feature:** use `feedback_notes`; add constrained Easy/Moderate/Hard; preserve verbatim notes and the current session review flow.
3. **HealthKit companion:** native iOS SwiftUI app, HealthKit permissions, historical import, incremental sync, reconciliation and workout classification.
4. **Govee:** model identification, API/export feasibility, then minimal ingestion.
5. **Read-only evaluator:** deterministic metrics first, AI interpretation second, versioned outputs and confidence.
6. **Weekly review:** improve the existing Sunday 7 PM automation to consume evaluator output and evidence rather than generating a generic recap.

## 9. Immediate open questions / next audit actions

- Inspect `src/supabaseClient`, Vercel environment variable names (never expose values), and all Supabase Edge Function auth paths to document the actual auth model.
- Inspect the complete migration history for `feedback_notes` and HealthKit table creation.
- Trace skipped-exercise and skipped-set state from UI to persistence and analytics.
- Inspect the complete analytics calculations for volume attribution, RIR extraction, progression and mesocycle comparisons.
- Validate whether `sessions.notes` has stable, parseable routine/mesocycle keys across all historical sessions before proposing any backfill.
- Confirm the Govee model number with the user.

## 10. Audit scope and change log

This document records a read-only inspection of GitHub source, Supabase schema/data counts/policies/advisors, and Vercel project/deployment metadata on 2026-12-13.

**No application code, production database rows, schema, workout programming or Vercel production configuration were changed by this audit.** The only planned repository change is this documentation file on the isolated audit branch.


## 11. Additional implementation findings (continued audit)

### Authentication is currently absent from the PWA client

- `src/supabaseClient.js` constructs the Supabase client from `REACT_APP_SUPABASE_URL` and `REACT_APP_SUPABASE_ANON_KEY`.
- No Supabase Auth session handling was found in the inspected client initialization or main app flow.
- The anon key is intended to be public in a browser app; it is not a secret. The risk is the combination of a public client and permissive `public` RLS policies that allow unrestricted reads/writes.
- The current data is therefore not protected by per-user authorization at the database policy layer. Treat the project as a single-user application with publicly reachable data until an authenticated access design is implemented.
- Do not put a service-role key in the browser. Any future authenticated design must be tested against the PWA's normal read/write, push and analytics paths before production rollout.

### Skipped exercises are not part of the durable training record

- The current exercise skip state is stored in browser `localStorage` under `training-hub-skipped-exercises`.
- The skip map is not written to a session/set table in Supabase.
- This means the server-side training history cannot reliably distinguish an intentionally skipped exercise from an exercise that was never part of that workout, and the skip record may not be available across devices or a fresh browser context.
- Individual unlogged sets are not durable records either; a missing set row alone cannot establish whether the set was skipped, not attempted, or simply not logged.
- This is a material blocker for accurate adherence and volume interpretation. Design a small, reversible way to persist explicit exercise/set completion state with the session only after reviewing the exact current UX and migration impact. Do not infer skips from absence of set rows.

### Current analytics calculations and limitations

- Analytics loads completed sessions and their sets, plus volume landmarks, `body_comp`, and `health_daily`.
- It reconstructs training eras from dates rather than explicit session metadata: before 2026-04-06 is labeled Force USA Era; from that date onward is labeled RP Era.
- Estimated 1RM uses the Epley formula `effectiveLoad × (1 + reps / 30)`, only for sets in the 3–10 rep range. Cable loads are divided by the exercise's cable ratio.
- Volume attribution uses exercise-name heuristics plus the exercise's muscle-group field: one primary muscle receives 1.0 set credit and at most one secondary muscle receives 0.5.
- The displayed muscle volume is a rolling 28-day total divided by four, compared with stored MEV/MAV/MRV landmarks. It is not a true mesocycle-week analysis and does not currently account for skipped work, deload context, or the session's planned week.
- RIR coverage is computed at the exercise-instance level using the last observed set RIR for each exercise/session. It should not be described as complete set-level RIR coverage.
- These analytics are useful descriptive tools, but they should not be reused blindly as the evaluator's final metric definitions. The evaluator should implement explicit, tested calculations with known limitations and week/mesocycle context.

### Revised first feature dependency

Before building the AI evaluator, persist explicit workout adherence states. Otherwise, the evaluator will mistake missing log entries for a training decision and may misstate completed volume.

A practical sequence is:
1. Complete the session feedback UI using the existing `feedback_notes` field and a constrained effort value.
2. In the same small feature family, define and persist intentional skipped-exercise and skipped-set states without changing how existing set logging works.
3. Add regression tests for Start Session → log sets → skip/partially complete → Finish Session → review → Back to Edit → Confirm & Save, including reload/reopen behavior.
4. Only then define evaluator adherence and volume calculations.
