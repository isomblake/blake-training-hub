# Training AI Evaluator — Design and Implementation Contract

**Status:** Model-agnostic evaluator foundation; not connected to an AI provider or app UI.  
**Branch:** `feature/deterministic-analysis-foundation`  
**Depends on:** `src/trainingAnalysis.js` deterministic analysis output.

## Purpose

Interpret validated training evidence without changing the source data or the user's training program. The evaluator is a distinct layer: deterministic code calculates facts; the model explains patterns, identifies plausible hypotheses, and proposes considerations for the user to review.

## Current implementation

`src/trainingEvaluator.js` provides:

- A versioned, model-agnostic system instruction set.
- A compact evidence package built from the deterministic analysis object.
- The latest completed week, all four immediately preceding calendar weeks, and the current partial week as separate context.
- Recent session-level effort, actual RIR coverage, explicit skips, and freeform feedback where available.
- Recent per-exercise performance history, keyed by stable exercise ID.
- Primary-muscle logged-set comparisons and explicit data-quality limitations.
- An evidence-reference catalog that constrains the model to cite known weeks, sessions, and exercises.
- A structured output contract for findings, hypotheses, recommendations, confidence, monitoring points, limitations, and safety notes.
- Output validation that rejects unsupported evidence references, invalid categories/confidence/trend values, malformed sections, and recommendations that do not require user approval.

The module has no Supabase dependency, no provider SDK, no network calls, and no write capability.

## Evaluation principles

1. **Evidence first.** The model interprets deterministic calculations; it does not recalculate or invent metrics.
2. **Calendar context.** Keep sparse and zero-session weeks in the comparison. Do not silently skip them.
3. **Comparable performance.** Compare an exercise with its own history. Do not compare loads or estimated 1RM across different exercises, variations, or equipment.
4. **No false volume precision.** Logged sets are not automatically hard sets. Only the explicit primary muscle group is counted. Stored landmarks remain reference-only until their meaning and application are validated.
5. **Effort fields remain distinct.** Planned RIR, actual set RIR, and Easy/Moderate/Hard session effort are separate measurements.
6. **Unknown stays unknown.** Missing feedback, missing ratings, stale health data, and unlogged exercises are not interpreted as positive, negative, or skipped.
7. **Hypotheses are labeled.** Include plausible alternative explanations and confidence.
8. **Recommendations require the user's approval.** No changes to exercises, loads, sets, routines, or mesocycles are made automatically.
9. **Safety boundary.** The evaluator must not diagnose medical conditions or recommend training through pain.
10. **General-purpose UX.** No narrow, leading, or one-off prompts are introduced into workout logging. The evaluator consumes ordinary training data and optional general feedback.

## Output contract

The evaluator returns a JSON object containing:

- `schemaVersion`
- `overallAssessment`: concise summary, broad trend, confidence
- `keyFindings`: observed facts, interpretations, evidence references, confidence
- `hypotheses`: plausible explanations, alternatives, evidence references, confidence
- `recommendations`: user-reviewable actions, rationale, timeframe, confidence, and `requiresUserApproval: true`
- `watchNext`: useful measures to observe
- `dataLimitations`
- `safetyNotes`

All evidence references must exist in the deterministic input's evidence catalog. A validator enforces this for findings, hypotheses, recommendations, and monitoring items.

## Secure execution boundary — not implemented yet

The current PWA has no authenticated user session, and its Supabase tables have historically permissive single-user policies. Calling an AI provider directly from the browser would expose a provider API key. Adding a publicly callable server-side endpoint without access control could also expose training data and incur unbounded model costs.

Therefore, this PR intentionally does **not** call an AI provider or add a public endpoint. Before live model execution, establish a server-side trust boundary:

1. Decide how the single-user app will authenticate requests (or establish another strong, private authorization mechanism).
2. Store the provider API key only as a server-side secret.
3. Enforce request authorization, rate limits, payload limits, and timeouts on the server.
4. Fetch source data server-side using least-privilege access; never accept arbitrary SQL or client-supplied authority.
5. Keep provider responses read-only and validate them before display.
6. Do not persist AI output into training tables until a separate retention and approval design is reviewed.

This security work must be completed before the evaluator is exposed through the production app. No credentials, provider account, paid service, or deployment are assumed by this implementation.

## Tests

`scripts/trainingEvaluator.test.cjs` covers compact evidence construction, preservation of sparse calendar weeks, neutral handling of missing data, required user approval, evidence-reference validation, and malformed model outputs. The combined `npm run test:analysis` command runs both deterministic engine and evaluator contract tests.

## Release boundary

Development-branch code only. No production UI, database, environment variables, provider credentials, or deployment changes. The user can continue using the existing production workout app unchanged.

## Read-only production evidence dry run

On 2026-12-14, the deterministic analysis output from the production snapshot was passed through `buildTrainingEvaluationRequest` without calling a model provider. The evidence package contained the latest completed week, all four prior calendar weeks (including the sparse one-session week), 17 recent completed sessions, 21 exercises with recent performance history, and 44 valid evidence references. The serialized evidence package was approximately 48 KB. No recent session feedback notes were present in the source data. This confirms evidence packaging works against the real data shape; it does not validate an AI-generated interpretation.
