# Feature Inventory and Behavior Notes

**Last reconstructed:** 2026-12-29  
**Purpose:** Preserve expected behavior and regression-sensitive areas. This is not a substitute for reading the current source.

## Evidence labels

- **Verified in repository:** Source/test/artifact exists in the current repository.
- **User requirement:** Requested behavior recorded in project conversations.
- **Historical:** Previously implemented or discussed; current runtime status needs checking.
- **Planned:** Direction or requirement not yet proven implemented.

## Workout logging and session lifecycle

**Verified in repository:** The app has session and set persistence logic, workout session integrity helpers/tests, and Supabase integration.

**Regression-sensitive expectations from project history:**
- Preserve existing workout and set history.
- Maintain correct session identity, date, routine, mesocycle, and week associations.
- Do not create duplicate sessions or duplicate sets during retries/reloads.
- A partial or skipped workout should not silently be treated as a normally completed workout.
- Session state and logged sets must remain consistent through refreshes and navigation.
- Never perform destructive migrations or bulk rewrites as an incidental part of a UI feature.

Inspect the current implementation and integrity tests before changing session creation, completion, editing, deletion, or persistence.

## Exercise and routine programming

Routine definitions have historically been stored in `src/App.jsx`, including mesocycle-specific routine arrays and exercise metadata such as sets, rep range, target reps, rest, starting weight, notes, video URL, and source.

Some schema tables also represent routines and routine exercises. Do not assume the app's runtime source of truth is the relational routine tables without inspecting current data access.

Exercise names and IDs may be referenced by historical sets. Renaming or replacing exercises can affect analytics and history. Prefer preserving stable identifiers and adding a new exercise only when necessary. If a program substitution is required, understand how historical logs and exercise IDs are used.

## Progression and live recommendations

Progression is regression-sensitive because a displayed recommendation may be affected by:
- Routine base weight.
- Mesocycle/week-specific progression rules.
- Equipment/load-step derivation.
- Deload handling.
- Logged-set overrides.
- Previous performance and RIR.
- Current set number and next-exercise calculation path.

A previous Meso 7 bug demonstrated that the routine's base load could be correct while live next-set calculations still added a weekly increment. When a load appears wrong, trace the value from routine configuration through all live recommendation paths and any saved-log override before editing.

Do not change generic progression behavior for older mesocycles to fix a Meso-specific issue. Add narrow conditions only when justified and test at least one unaffected mesocycle path.

## Timers and workout UI

Historical requirements include:
- Rest timer behavior and sound.
- Pre-lifting warm-up timer.
- On warm-up completion, collapse to a compact completion row with an option to reopen (PR #45).
- Warm-up is separate from the post-lifting cardio workflow.
- Timer changes should not accidentally reset the active workout or logged sets.

Test timer start, pause/stop/reset, completion, collapse/reopen, and interaction with navigation where relevant. Verify mobile layout as well as desktop when UI behavior changes.

## Skip/undo-skip behavior

A Meso 5 project discussion accepted a persistent Skip/Undo Skip option for all exercises, with skipped exercises counting toward session completion and history untouched. Verify whether this behavior shipped and how current sessions represent skipped exercises before extending it. Do not assume the historical behavior is active in every mesocycle.

## Cardio tracker

**PR #44:** Added independent cardio timer/cardio history work. The user requirements included:
- Prefer incline treadmill walking, often after lifting.
- Typical target heart rate 125–135 bpm.
- Track duration, distance, and incline.
- Change incline during a session and capture duration at each incline to calculate average incline.
- Save cardio history independently.
- Allow cardio-only sessions without creating a strength workout session.
- When a countdown reaches zero, continue counting up; cooldown can switch to count-up.
- Use five-minute increments to add/remove time (later refined to adjustable one-minute warm-up option; warm-up is before lifting, not before walking).
- Stop a session at any time.
- Analytics should include cardio history/consistency.

These are user requirements and PR scope, not a guarantee that every behavior is currently implemented exactly as specified. Verify the current code and database setup before changing or claiming status.

## Analytics

**Verified in repository:** Separate analytics component and stylesheet exist.

Historical analytics goals include:
- Workout consistency and session history.
- Progression trends and exercise performance.
- Muscle-group volume relative to MEV/MAV/MRV.
- Body weight/body composition trends.
- Cardio history and consistency.
- Eventually nutrition and recovery context.

Prior discussions identified analytical pitfalls:
- RIR denominator/threshold handling must be correct.
- Primary and secondary muscle attribution should be explicit.
- Cable resistance/ratio assumptions can distort comparisons.
- Travel, deload, and planned rest periods should not be misleadingly counted as missed workouts.
- A displayed volume landmark is an estimate/guide, not a diagnosis of under- or overtraining.

Before changing analytics, inspect query logic, date boundaries, mesocycle mapping, set inclusion criteria, and historical data relationships. Keep analytics changes isolated from workout logging and progression where possible.

## Notifications and service worker

Repository artifacts include a browser service worker and push-notification Edge Function source. Presence of source does not prove current subscription flow or deployed function behavior. Verify configuration and runtime status before changing or describing it.

## Body composition and weight

The schema artifact includes a `body_comp` table with weight/body composition and related fields. Historical user preference is for Apple Health to become the primary weight source, with source attribution, timestamps, deduplication, and manual fallback only if needed. Confirm actual table usage and HealthKit implementation before claiming completion.

## Nutrition

**Planned direction:** low-friction daily food logging. User wants calories and protein as primary targets, carbohydrates and fat as secondary context, estimates with confidence/assumptions, no double counting, and minimal commentary. Food photo/voice entry may be useful, but AI estimates must be presented as estimates and corrected when needed. Avoid food shaming, intrusive reminders, rigid rules, and making each meal a coaching lecture.

## Testing and regression checklist

For a change, select tests relevant to the touched areas:

- Session lifecycle: start, log sets, save/complete, reload, history.
- Progression: base load, next-set recommendation, logged-set override, deload, unaffected mesocycle.
- Programming: correct routine/day/week/exercise and equipment increment.
- Timers: normal completion, reset/reopen, no state loss.
- Skip behavior: skip, undo, completion status, history.
- Cardio: independent session, duration, distance, incline, history, analytics.
- Analytics: correct date range, volume counting, deload/travel interpretation.
- Mobile layout: visible controls, scrolling, timer/card behavior.

Do not test by writing to a preview that shares production Supabase. Use source-level tests, safe read-only checks, and visual verification without creating real workout records.
