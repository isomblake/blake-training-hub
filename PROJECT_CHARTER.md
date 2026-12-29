# Blake Training Hub — Project Charter

**Status:** Living project document  
**Last reconstructed:** 2026-12-29  
**Canonical repository:** https://github.com/isomblake/blake-training-hub  
**Production app:** https://blake-training-hub.vercel.app

## Purpose

Blake Training Hub is a personally tailored training platform. Its purpose is to support consistent resistance training, structured hypertrophy programming, reliable workout logging, progression decisions, and eventually integrated nutrition, activity, and recovery analysis.

This is not a feature-collection exercise or an attempt to copy a commercial fitness app. External products may provide useful ideas, but a feature is adopted only after its purpose, evidence, usefulness, and implementation cost are understood.

## Product principles

1. **Reliability before novelty.** Existing workout logging, progression, mesocycles, historical records, and analytics are more important than adding features.
2. **Personal relevance.** Programming and recommendations should reflect Blake's equipment, training history, preferences, constraints, and actual results.
3. **Understand before automating.** Separate data collection, analysis, and recommendations. Explain the basis of meaningful recommendations and allow user override.
4. **Measured development.** Prefer small, isolated, reversible changes. A good idea is not sufficient justification for risk or complexity.
5. **Evidence-aware coaching.** Training and nutrition recommendations should be grounded in relevant evidence, with uncertainty and assumptions made explicit.
6. **Preserve user agency.** Blake approves meaningful program changes and all production releases.
7. **No false certainty.** Mark facts as verified, historical, proposed, rejected, or unverified.

## Non-negotiable development safeguards

- Preserve workout history and existing database records.
- Avoid schema changes unless specifically justified and approved.
- Avoid broad refactors while making feature changes.
- Inspect the current implementation before editing.
- Use a separate branch and preview deployment for meaningful changes.
- Verify the new behavior and likely regression paths.
- Preview environments may share production Supabase credentials. Do not log, start, finish, or otherwise write workout data during preview testing unless a safe isolated test database is confirmed.
- No production merge or deployment without Blake's explicit approval after the change and validation are explained.
- Keep rollback practical and preserve existing backups.
- If a patch anchor or assumption does not match the repository, stop rather than improvise.

## Decision standard

A proposed feature should solve a real problem, improve usability or decision quality, be technically and scientifically understood, and have a proportionate maintenance burden. Prefer not implementing a feature over introducing complexity with unclear value.

## Knowledge governance

The repository's current documentation is the durable source of project knowledge. Update relevant documentation after meaningful work. Preserve decision rationale, rejected alternatives, known limitations, and validation evidence—not just a list of features.

This charter is additive to the existing project instructions and does not supersede more specific safeguards already established by Blake.
