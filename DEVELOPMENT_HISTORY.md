# Development History

This is a milestone-level history reconstructed from repository artifacts, commits, prior project conversations, and available project memory. It is not a complete commit-by-commit changelog. Consult GitHub commit history and PRs for exact diffs.

## Origin and foundation — April 2026 onward

The repository was created in April 2026 for a personal workout-tracking PWA. Early architecture and product rationale are preserved in the original `MASTER_BRIEF.md`, which should be treated as historical documentation where it conflicts with current code.

Early work established:
- React front end and Supabase persistence.
- Exercise library and per-set workout logging.
- Rest timer, sound behavior, and session flow.
- Automatic progression and mesocycle-based programming.
- Historical ForceUSA workout data migration.
- Workout history, editing, and session advancement.

The original master brief records a migration of 42 ForceUSA sessions and 971 sets. Later project history reports 3,323 sets and 158 completed workouts across ForceUSA and RP mesocycles through November 2026. These are historical snapshots, not current database counts.

## RP mesocycle development — 2026

The project evolved through successive RP-informed mesocycles, with programming adjusted using logged performance, volume landmarks, available equipment, adherence/time constraints, and user feedback.

- Meso 0: historical foundational block; migration and history preservation were important.
- Meso 1 onward: four-day Upper A / Lower A / Upper B / Lower B structure and progressive training blocks.
- Meso 4: detailed spec preserved in `MESO4_SPEC.md`; decisions included volume-floor auditing, targeted exercise rotation, calibration handling, and time-cap tradeoffs. The spec remains a useful historical example, not a current program specification.
- Meso 5 and Meso 6: subsequent programming and progression decisions are present in conversation history and repository commits. Meso 6 discussions included improving chest/back/shoulders, conservative squat depth, not reintroducing leg extensions at that time, and cardio placement. Verify the current routine before relying on these historical constraints.
- Meso 7: added through PR #44 in December 2026. Follow-up PRs #45 and #46 corrected live load behavior/warm-up presentation and replaced the second weekly hip thrust with a cable kickback.

## Analytics, body composition, and health data — 2026

The repository includes analytics implementation and setup/backfill artifacts for body composition and health-daily data. The project has discussed connecting Apple Health data and building a native companion app to read HealthKit and sync to Supabase. Do not infer that all planned integrations are complete from the presence of scripts or Edge Function source.

## Cardio — December 2026

PR #44 added an independent cardio timer and cardio history-related work. User requirements included:
- Incline treadmill walking, usually after lifting.
- Heart-rate target approximately 125–135 bpm.
- Track duration, distance, incline, and history.
- Allow incline adjustment during a session and derive average incline.
- Support cardio-only sessions without creating a strength workout session.
- Countdown reaches zero then counts upward; cooldown can switch to count-up.
- Analytics should show cardio consistency/history.
- Preserve existing workout behavior.

These are requirements from the development conversation. Verify each item against current source before describing its exact implementation status.

## Recent PRs — December 2026

- **PR #44:** Add Meso 7 and independent cardio timer. Merged to main.
- **PR #45:** Fix Meso 7 live DB Lateral Raise load and collapse completed warm-up timer. Merged to main.
- **PR #46:** Replace Lower B Meso 7 Smith Hip Thrust with Cable Glute Kickback. Merged to main.

The repository's GitHub Actions workflow currently runs workout-session integrity tests, a production build, and runtime-bundle verification on relevant PRs and pushes. Check each PR's actual checks rather than assuming they passed.

## Ongoing lesson

The most important recurring lesson is that the app's progression, session state, and data persistence can interact in ways not obvious from the routine definition alone. A displayed target can be altered downstream by live next-set logic or logged-set overrides. Inspect the complete data flow before changing a programmed load. Verify the actual user-visible behavior in preview, while avoiding database writes to a shared production backend.
