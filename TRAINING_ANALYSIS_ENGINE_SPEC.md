# Deterministic Training Analysis — Initial Specification

**Status:** Design baseline; not deployed  
**Branch:** `feature/deterministic-analysis-foundation`  
**Scope:** Read-only calculations over existing workout history. No production schema or data changes.

## Goals

Create a reusable calculation layer that establishes reliable, reproducible training evidence before AI interpretation. It must support the existing workout tracker rather than replace it.

The engine should:
- Calculate session, weekly, exercise, and muscle-group trends from persisted records.
- Preserve the distinction between measured values, inferred values, and missing information.
- Produce structured evidence that can be reviewed independently of an AI model.
- Remain read-only. It must never write workouts, sets, routines, mesocycles, progression targets, or user feedback.
- Keep capture neutral and general-purpose. Do not add narrow prompts or coaching instructions to the workout UI.

## Verified source data (2026-12-14)

- `sessions`: 196 total; 171 completed and 25 in progress.
- `sets`: 3,584 logged sets across 92 used exercise IDs.
- `exercises`: 103 exercise records.
- All 171 completed sessions have at least one set and a week number.
- Completed session dates run from 2026-01-17 through 2026-12-13.
- `sessions.mesocycle_id` and `routine_id` are NULL for all historical sessions. Current routine/mesocycle identity is encoded in `sessions.notes` (examples: `Meso 6-W3D4-Lower B`).
- Session-level `sessions.rir` is planned RIR, not observed set RIR.
- Actual set RIR is serialized in `sets.notes` as a token such as `rir:2`; 667 of 3,584 sets currently contain an RIR token. `sets.rpe` is currently NULL for all sets.
- The new `effort_rating`, `feedback_notes`, and `skipped_exercises` fields are present, but no completed session has yet populated effort or feedback. This is expected immediately after deployment; future data will accumulate through normal workouts.
- `health_daily` has 660 historical rows from 2024-07-01 through 2026-04-21. It is not a current readiness feed.
- The dedicated `healthkit_*` tables exist but are empty.
- Exercise `muscle_group` values contain case variants (for example, `quads` and `Quads`). Normalize keys before aggregation.
- The existing dashboard's muscle-volume method uses a rolling 28-day window divided by four and name-based secondary-muscle heuristics. It is descriptive UI logic, not a validated canonical weekly/mesocycle calculation.

## Input contract

Load only the fields required from:
- `sessions`: id, date, status, week_number, rir, duration_minutes, notes, effort_rating, feedback_notes, skipped_exercises.
- `sets`: id, session_id, exercise_id, set_number, reps, weight, rest_seconds, set_duration_seconds, rpe, notes.
- `exercises`: id, name, muscle_group, muscles, equipment, movement_type, cable_ratio.
- `volume_landmarks`: muscle_group, mev_sets, mav_sets, mrv_sets, mrv_recomp, freq_per_week.

Do not infer a missing record from absence. In particular:
- Missing set rows do not prove an exercise or set was skipped.
- An empty RIR value does not mean 0 RIR.
- Planned session RIR is not actual set RIR.
- Easy/Moderate/Hard is subjective session effort, not RPE, RIR, or Apple Watch effort.
- A blank feedback note is not evidence that the workout felt good or bad.

## Metric definitions — first release

### 1. Session and adherence facts

For completed sessions only, report:
- Session count and dates.
- Logged set count and rep count.
- Duration only where present.
- Explicitly persisted skipped exercise names only.
- Session effort and verbatim feedback only where supplied.
- Session metadata parsed from the existing notes convention when present.

Separate completed sessions from in-progress sessions. Do not count an in-progress session as a completed workout.

### 2. Calendar-week aggregation

Use local calendar weeks running Monday through Sunday for cross-mesocycle comparisons. A session belongs to the week containing its `sessions.date`.

For each week, report:
- Completed sessions.
- Logged sets and reps.
- Duration coverage and total duration where present.
- Session effort distribution where available.
- Actual RIR coverage and observed distribution, without filling missing values.
- Explicit skipped-exercise records.

Anchor the comparison to the immediately preceding fully elapsed Monday–Sunday calendar week, even if no training was logged in that week. Compare it with the prior four calendar weeks; do not silently skip a zero-session week and reach farther backward. Keep the current Monday–Sunday week in a separate partial-week object.

### 3. Mesocycle context

Parse existing note keys conservatively:
- Mesocycle label: `Meso N`
- Week: `Wn`
- Day: `Dn`
- Routine: capture the suffix after the day marker as a free-form label; do not hardcode a fixed routine-name list.

Keep parsed values as derived metadata; do not backfill foreign keys or rewrite `sessions.notes`.

Pre-RP sessions without a Meso label remain in a separate historical/calendar context. Do not guess their mesocycle assignment.

Deload classification must come from explicit program metadata, not from a sudden reduction in logged sets or load. If the calculation layer cannot reliably identify a deload, mark it unknown rather than interpreting the lower workload as regression.

### 4. Exercise-level performance

Group primarily by stable `exercise_id`, not display name alone.

For each exercise and session, report:
- Logged sets, reps, and recorded load.
- Best set by reps at a comparable load and best recorded load at a comparable rep range.
- Actual RIR observations and coverage.
- Estimated 1RM only where the exercise/load type and rep range make it reasonably interpretable.

Any Epley estimate must be labeled an estimate and limited to 3–10 rep sets. Compare an exercise primarily against its own history. Do not compare absolute estimated strength across different exercises or equipment types. Keep bodyweight, assisted, banded, and cable exercises out of unsupported cross-exercise comparisons. Preserve raw recorded load separately from any cable-ratio-adjusted value.

### 5. Muscle-group volume

First-release output should be conservative:
- Normalize `muscle_group` values to a canonical lowercase key.
- Count logged sets by the exercise's explicit primary `muscle_group`.
- Report primary logged-set counts and session frequency separately.
- Do not call every logged set a hard set.
- Do not automatically assign secondary-muscle fractional credits using exercise-name guesses.
- Do not compare volume to MEV/MAV/MRV until muscle attribution and the meaning of the stored landmarks are validated.

A later version may add explicit primary/secondary muscle credits as exercise metadata, with transparent attribution rules and tests. That is preferable to an expanding list of name-based regex guesses.

### 6. Data quality and coverage

Every analysis output should include:
- Source date range and last available record date.
- Counts of completed sessions, sets, and exercises included.
- RIR coverage.
- Session-effort and feedback coverage.
- Missing or unclassified exercise/muscle metadata.
- Health-data freshness and coverage.
- Any excluded records and the reason for exclusion.

A metric with insufficient coverage should be omitted or marked low-confidence; do not silently substitute zero.

## Output contract

The deterministic layer should return a versioned JSON-compatible object with:
- `schemaVersion`
- `generatedForDate` (the explicit analysis as-of date)
- `period` (start/end, calendar-week boundaries, complete/partial)
- `sourceCoverage`
- `sessionSummary`
- `weeklyComparison`
- `exercisePerformance`
- `muscleVolume`
- `dataQuality`
- `limitations`

Every value should be traceable to source session/set IDs or a documented aggregation rule. The deterministic layer should not generate coaching recommendations.

## AI evaluator boundary

A later AI layer may interpret this structured evidence and return:
1. Measured findings.
2. Clearly labeled hypotheses.
3. Recommendations with rationale.
4. Confidence and data limitations.
5. What to monitor in the next training period.

The AI layer remains read-only. It must not write to training tables or alter workout programming.

## Implementation sequence

1. Implement pure calculation functions in a separate module, with no Supabase dependency.
2. Add unit tests for week boundaries, completed/in-progress filtering, RIR parsing, mesocycle parsing, case normalization, missing data, and deload handling.
3. Run the engine against a read-only snapshot of production data and compare its outputs with hand-checkable SQL totals.
4. Review the output and definitions before connecting it to the dashboard or weekly review.
5. Keep all work on this feature branch until reviewed. Do not merge or deploy without explicit approval.

## Explicit non-goals

- No production database migrations or writes.
- No changes to workout logging, exercise selection, progression targets, or mesocycle programming.
- No new user-facing prompts or narrow feedback questions.
- No AI-generated readiness score.
- No assumption that historical Health data reflects current recovery.
- No inference that an unlogged exercise was skipped.


## Implementation status — first calculation module

The initial pure calculation module now lives at `src/trainingAnalysis.js`. It has no Supabase dependency and performs no writes.

Implemented:
- Monday–Sunday calendar-week aggregation.
- Completed-session filtering; in-progress sessions are excluded from training totals.
- Parsing of existing Meso/week/day/routine labels without changing source notes.
- Actual set-level RIR parsing from the existing notes token; planned session RIR remains separate.
- Case-normalized primary muscle-group set counts.
- Exercise-level session trends with compact per-session summaries.
- Epley estimates restricted to 3–10 rep sets and explicitly identified free-weight / Smith / landmine equipment; cable, bodyweight, banded and unclassified equipment are excluded.
- Four-calendar-week context plus a separate same-mesocycle comparison when enough metadata exists.
- Exclude completed sessions dated after the requested as-of date and report those exclusions.\n- Data-coverage fields and explicit limitations; no recommendations are generated.

Tests live at `scripts/trainingAnalysis.test.cjs` and run with `npm run test:analysis`. Coverage includes week boundaries (including Sunday), zero-session weeks, partial-week separation, RIR parsing, generalized session metadata, muscle normalization, in-progress exclusion, future-date exclusion, incomplete performance rows, mesocycle comparisons, primary-muscle attribution, equipment restrictions for estimated 1RM, and invalid input. A GitHub Actions workflow is configured for feature-branch pushes and pull requests. The observed workflow run passed all 15 tests.

Full engine execution against a read-only production snapshot (as of 2026-12-14):
- Executed the exact `src/trainingAnalysis.js` branch module against all 196 session rows, 3,584 completed-session set rows, and 103 exercise records.
- Output reconciled to 171 completed sessions, 25 in-progress sessions excluded, 3,584 sets, 40,383 reps, 667 actual-RIR sets, and 92 exercises used.
- No completed set rows were missing reps/load fields; no set referenced an unknown exercise or an exercise without a primary muscle group.
- 129/171 completed sessions (75.4%) have a parseable Meso label; 667/3,584 sets (18.6%) have actual RIR. Effort and feedback coverage are currently zero, as expected before the next completed workout uses the new fields.
- Latest completed week (2026-12-07 through 2026-12-13): 4 sessions, 81 sets, 1,016 reps. Independent SQL aggregation matched the engine's weekly totals and primary-muscle attribution (81 sets).
- Prior four calendar weeks are preserved without skipping sparse weeks: 2026-11-09 (4/88/1,112), 2026-11-16 (1/12/148), 2026-11-23 (4/85/1,087), and 2026-11-30 (4/83/1,100). The one-session Thanksgiving week remains in the comparison by design.
- 951 sets met the current Epley estimate eligibility rules. Estimates remain exercise-history descriptors, not cross-exercise strength comparisons.
- The `volume_landmarks` schema was checked and 13 records are returned as reference-only; the engine does not use them to classify MEV/MAV/MRV.

This is a calculation-layer milestone only. It is not connected to the live app, does not write to Supabase, and has not been merged or deployed. The 15-test automated suite passed. A full browser/app integration test remains outstanding.
