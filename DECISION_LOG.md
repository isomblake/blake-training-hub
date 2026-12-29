# Decision Log

This log preserves decisions and rationale that should inform future development. Dates and statuses are included where recoverable. It is not a complete transcript.

## Product and development governance

### Continue custom development; learn from other products without copying blindly
**Date:** 2026-12-29  
**Status:** Accepted  
Blake prefers continuing Blake Training Hub because he enjoys the project and values exact customization. Other apps such as GymHub may be studied for ideas, but features should not be copied without understanding the problem, science, usefulness, and tradeoffs.

### Reliability over feature count
**Date:** 2026-12-29  
**Status:** Accepted  
Do not risk stable functionality merely to implement an appealing idea. Preserve workout logging, progression, mesocycles, history, and analytics. Develop incrementally, preview changes, test likely regressions, preserve reversibility, and obtain explicit approval before production changes.

### GitHub as canonical project knowledge
**Date:** 2026-12-29  
**Status:** Accepted direction  
Use version-controlled repository documentation as the durable record of architecture, decisions, current state, and development history. Project instructions should direct future sessions to consult and maintain these files. Project instructions are additive and must not overwrite existing project guidance.

## Training and programming decisions

### RP-informed mesocycle structure
**Status:** Established project philosophy  
Programming uses mesocycles, weekly progression in proximity to failure, volume landmarks (MEV/MAV/MRV), deloads, and exercise rotation/consolidation. Specific weekly RIR targets, set additions, and exercise choices are mesocycle-specific; do not generalize an old mesocycle's prescription to the current one.

### Equipment increments
**Status:** Current user-confirmed inventory, 2026-12-29  
Dumbbells available: 5, 10, 12.5, 15, 20, 25, and 30 lb. This supersedes the older `CLAUDE.md` list that omitted 12.5 lb. Preserve valid increments in every DB load recommendation.

### Meso 7 DB Lateral Raise base load
**Date:** 2026-12-28  
**Status:** Implemented in PR #45  
Meso 7 programmed base load is 12.5 lb. Live next-set calculations were separately adding a weekly increment, incorrectly showing 15 lb. PR #45 corrected both live next-set calculation paths so Meso 7 base loads are not increased by generic weekly increments. User reported the initial live value still showed 15; the correction was merged and production deployment reported Ready. The user should validate the live workout behavior; do not claim the issue is permanently resolved without that confirmation.

### Meso 7 warm-up timer completion
**Date:** 2026-12-28  
**Status:** Implemented in PR #45  
When the pre-lifting warm-up countdown completes, the timer collapses to a compact completion row with an option to reopen it. The initial preview appeared not to show the timer; the user subsequently reviewed the preview and said it looked good. Production deployment was reported Ready.

### Meso 7 Lower B hip thrust replacement
**Date:** 2026-12-29  
**Status:** Implemented in PR #46; user approved preview and merge  
Keep Smith Hip Thrust on Lower A. Replace the second Smith Hip Thrust on Lower B with Cable Glute Kickback, 3 sets, 12–20 reps, target 15, starting 15 lb, with controlled range and no pelvic rotation. User said preview looked good. PR #46 merged to main. This is a programming change in App.jsx; no database/schema change.

### Knee-related programming caution
**Status:** Ongoing user constraint from project history  
User has had knee discomfort and has preferred conservative exercise selection/range where needed. Do not assume an old diagnosis or current symptom status; check current context before making consequential knee-related programming recommendations. Avoid reintroducing exercises the user previously rejected without discussing the reason.

## Architecture and data decisions

### Historical workout data is important
**Status:** Non-negotiable  
Preserve workout history and database records. A backup previously verified 103 exercises, 196 sessions, and 3,584 sets (December 2026 context). These are historical verification counts, not guaranteed current counts.

### Apple Health as intended weight source
**Date:** December 2026  
**Status:** Planned  
Weight tracking should ultimately integrate with Apple Health via HealthKit rather than rely on manual entry as the primary source. Design should support source attribution, timestamps, deduplication, and a temporary manual fallback only if needed. No claim of completed native integration.

### Nutrition development
**Date:** December 2026  
**Status:** Planned  
Desired direction: low-friction food logging, calories and protein as primary daily measures, macros as secondary, weight trends, and nutrition analytics. AI estimates should communicate uncertainty and not imply precision. Avoid making the tracking experience burdensome or judgmental.

## Rejected or deferred approaches

- Do not blindly reproduce features from GymHub or other apps.
- Do not treat more metrics as inherently better intelligence.
- Do not make automated training changes based solely on one noisy recovery metric.
- Do not introduce broad refactors or schema changes as incidental parts of feature work.
- Do not treat discussed ideas as approved requirements.
