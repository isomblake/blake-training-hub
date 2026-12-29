# Roadmap and Research Backlog

**Last reviewed:** 2026-12-29  
**Rule:** This is a record of directions and candidate work, not authorization to implement. Every item requires a specific problem statement, value assessment, risk review, and user approval before development.

## Guiding sequence

1. Protect and validate the existing workout experience.
2. Improve reliability and observability where there is a demonstrated problem.
3. Add nutrition capabilities in a small, isolated way.
4. Integrate health/activity data only when data ownership, permissions, and deduplication are understood.
5. Add cross-domain analysis only after the underlying data is reliable.

## Candidate workstreams

### A. Workout foundation
- Maintain mesocycle programming and progression accuracy.
- Verify Meso 7 live DB Lateral Raise behavior in actual use.
- Continue to improve regression tests around session persistence and progression calculations.
- Keep user-approved exercise substitutions and equipment constraints documented.

### B. Nutrition
**Status:** Planned / discovery.
- Low-friction food entry by text, label, or photo.
- Daily calorie and protein totals as primary feedback; carbs/fat secondary.
- Transparent estimates, confidence, and portion assumptions.
- Avoid double-counting and preserve dated daily logs.
- Weight trends and eventual nutrition analytics.
- Avoid turning food logging into burdensome data entry or unsolicited coaching.

### C. Apple Health / HealthKit
**Status:** Planned architecture direction; implementation not established as complete.
- Native iPhone companion app discussed as the intended path for HealthKit access.
- Weight should ultimately use Apple Health as primary source where feasible.
- Data model should preserve source, source timestamp, ingestion timestamp, and deduplication identity.
- Manual entry may be a temporary fallback, not silently mixed with HealthKit records.
- Define permissions, sync cadence, edits/deletions, duplicate handling, and user controls before implementation.

### D. Cardio and activity
- Preserve independent cardio session model and history.
- Connect activity data only where it adds decision value.
- Avoid treating exercise calories as an automatic food allowance.
- Validate incline, duration, distance, and average-incline calculations.

### E. Recovery
**Status:** Research candidate, not approved automation.
- Sleep, resting heart rate, HRV, and other signals may provide context.
- Do not use one noisy metric as an automatic reason to change training.
- Establish personal baselines and evaluate trends alongside performance, fatigue, and subjective feedback.
- Distinguish descriptive dashboards from actionable recommendations.

### F. Integrated analytics
**Status:** Longer-term direction.
- Relate training performance, volume, nutrition, body-weight trends, cardio/activity, and recovery.
- Avoid causal claims from correlations or sparse data.
- Show data coverage, missingness, uncertainty, and measurement limitations.
- Prefer a few useful questions and decisions over a large collection of vanity metrics.

## External product research

Commercial apps such as GymHub may be examined to understand workflows and identify problems worth solving. Do not copy feature lists, AI labels, dashboards, or recommendations without evaluating:
- What user problem the feature solves.
- Whether the underlying method is scientifically defensible.
- Whether it improves Blake's own decisions or adherence.
- Data requirements and error modes.
- Integration and maintenance cost.
- Regression and privacy risk.

## Deferred / rejected patterns

- Blind feature copying.
- Adding metrics solely because they are available.
- Automated training changes based on a single HRV/recovery score.
- Overly intrusive food logging, reminders, or judgmental coaching.
- Broad rewrites where an isolated change is sufficient.
- Treating ideas in this roadmap as approved specifications.
