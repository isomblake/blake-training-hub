# Training Methodology and Programming Principles

**Status:** Living reference; mesocycle-specific prescriptions must be checked against their own spec and current code.  
**Reconstructed:** 2026-12-29

## Training history and terminology

### Force USA era
The user's earlier Natural Strength, Starting Strength, and Sculpted Strength programs were all Force USA programs, but they were distinct plans. Preserve their exact names in historical analysis. Do not call them RP mesocycles.

### RP era
The user began applying Renaissance Periodization (RP)-informed mesocycle programming around April 2026. In analytics and documentation, call these RP mesocycles (or RP-inspired programming where precision matters); do not imply affiliation with or official authorship by Renaissance Periodization.

## Core programming framework

The project has generally used:
- Four weekly training days: Upper A, Lower A, Upper B, Lower B.
- Mesocycle blocks with accumulation weeks and a deload.
- Exercise-specific rep ranges and target reps.
- Weekly RIR targets that generally move closer to failure through accumulation, followed by a lower-fatigue deload.
- Volume landmarks: MEV (minimum effective volume), MAV (maximum adaptive volume), and MRV (maximum recoverable volume).
- Progression based on actual performance, not just a calendar increment.
- Equipment-aware load increments and conservative jumps.
- Exercise selection balancing stimulus, recoverability, available equipment, time, comfort, and the user's ability to execute the prescribed effort.
- User review and override rather than opaque automatic program changes.

These are general principles, not a universal prescription. Each mesocycle has its own exact schedule, exercise list, RIR wave, set counts, and progression rules.

## Volume landmarks and interpretation

MEV/MAV/MRV are planning concepts, not exact physiological thresholds. They should be interpreted alongside:
- Performance trends and rep progression.
- Proximity to failure and quality of effort estimates.
- Recovery, soreness, fatigue, and adherence.
- Exercise selection and indirect work.
- Time available for training.
- Whether a muscle is progressing or showing signs of under-recovery.

Do not treat a dashboard color or a single weekly set count as a definitive verdict. Make the definition of a counted set explicit. Indirect work, primary/secondary muscle attribution, and RIR thresholds can materially change displayed volume. Analytics should disclose the counting method and avoid implying more precision than the data supports.

A previous analytics design discussion proposed counting primary muscle work as 1.0 and one secondary muscle as 0.5, and correcting RIR denominator/threshold handling. Treat this as a proposed analytical convention unless verified in current code.

## RIR and effort

RIR means estimated repetitions in reserve. It is subjective and can be over- or under-reported. Use it as one input, not an infallible measurement. Historical Meso 4 auditing discounted some over-reported RIR when selecting starting loads. The user has also discussed calibration sets taken to failure; these must not distort the progression calculation for the other working sets.

Do not compare RIR values across exercises or sessions without considering the exercise, rep range, technique, and context.

## Progression principles learned

- A programmed starting load and a live next-set recommendation are separate parts of the data flow. Check all downstream calculations and saved-set overrides before concluding a routine's base load is wrong.
- Progression should respect the equipment's available increments.
- Do not force a load increase merely because a week number advanced.
- Rep progression can be more appropriate than load progression for exercises with limited stack increments or very small loading windows.
- A load that stays flat is not automatically a stall if reps or execution are improving.
- Calibration/failure sets may need to be excluded from specific auto-reduction calculations.
- Deload prescriptions should be explicit and should not inherit accumulation-week set additions accidentally.
- User-visible recommendations should be explainable and should not silently rewrite the underlying program.

## Time and adherence

The user's available training time is a real programming constraint. Historical Meso 4 work deliberately consolidated exercises and managed rest periods to keep sessions practical. Adherence is not a secondary concern: a theoretically optimal program that cannot be completed consistently is not useful.

Do not add volume, supersets, extra sessions, or complexity without considering the time cost and the user's actual adherence.

## Exercise selection and substitutions

Exercise changes should be based on a clear reason, such as:
- A movement cannot be progressed at the prescribed effort with available equipment.
- The movement causes discomfort or cannot be performed through a tolerable range.
- A different exercise better matches the target muscle or available equipment.
- The current program has redundant stimulus or an unhelpful fatigue/time cost.
- The user explicitly prefers a different movement.

Do not reintroduce an exercise the user has removed or rejected without revisiting the reason. Preserve exercise-specific notes and constraints. For knee-sensitive movements, check current status rather than assuming a past symptom is still present.

## Equipment constraints

User-confirmed dumbbells: 5, 10, 12.5, 15, 20, 25, and 30 lb.

Older project notes state Smith/barbell/carriage increments of 5 lb and cable increments of 2.5 lb, but verify actual app progression logic and cable ratios before using these as universal rules. The user has a home gym and equipment-specific constraints; do not invent an available load or fractional increment.

## Mesocycle-specific historical notes

### Meso 4 — detailed historical spec
The original `MESO4_SPEC.md` is a high-value primary source and should be retained. Key design decisions:
- Four-day Upper A / Lower A / Upper B / Lower B split.
- Five accumulation weeks plus deload; app advanced by completed session rather than strict calendar date.
- Upper days consolidated to one exercise per muscle group per session, with chest/back at the project MEV floor.
- Deltoids and triceps were emphasis muscles, with planned W3 set additions.
- Upper accumulation was reactive rather than automatically scheduled; add volume only if performance/response indicated need.
- Calibration sets were handled separately so a to-failure set did not incorrectly trigger an auto-reduction.
- Chin-ups were replaced by close-grip lat pulldown because band-assisted chin-ups were stuck at low reps near failure and could not express the planned RIR wave.
- Cable rear-delt fly remained by explicit user choice despite limited load progression; it was treated as a rep-progression movement.
- Time cap and adherence were treated as hard constraints.
- The spec documents accepted and rejected independent audit recommendations and is more authoritative for Meso 4 specifics than a generic summary.

### Meso 5 — partial historical record
Conversation history records that the user accepted reintroducing knee-limiting lifts with a persistent Skip/Undo Skip option for every exercise. A prior implementation discussion included Smith Front Squat and Leg Extension on Lower A and Smith Back Squat on Lower B. The status of that historical PR/branch should be checked before asserting it shipped. Do not assume the same exercise selection applies to later mesocycles.

### Meso 6 — partial historical record
Project discussions included emphasis on chest, back, and shoulders, conservative squat depth, avoiding leg extensions at that time, and cardio placement. Exact final Meso 6 prescriptions should be recovered from its source/PR/spec rather than reconstructed from memory.

### Meso 7 — verified recent programming decisions
- Added in PR #44.
- Meso 7 base DB Lateral Raise load: 12.5 lb. PR #45 fixed live next-set calculations that were applying a generic weekly increment to the Meso 7 base load.
- Warm-up timer collapses after completion and can be reopened (PR #45).
- Lower A retains Smith Hip Thrust; Lower B uses Cable Glute Kickback instead of a second hip thrust, 3 sets, 12–20 reps, target 15, starting 15 lb (PR #46).
- Meso 7 schedule and exact weekly RIR prescriptions should be read from current code/spec, not copied from another mesocycle.

## Evidence and uncertainty

This document combines user-confirmed preferences, historical project specs, repository facts, and recovered conversation context. Where the status is partial or uncertain, it is explicitly labeled. Before implementing a training change, verify the current code and the applicable mesocycle's source of truth.
