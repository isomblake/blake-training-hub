# AI review authentication — isolated implementation

## Safety invariant

The existing workout tracker must remain usable without authentication. AI-review authentication must not gate app startup, workout logging, set logging, routine access, or existing analytics.

## Implemented client boundary

`src/aiReviewAuth.js` creates a separate Supabase client with its own storage key:
`blake-training-ai-review-auth-v1`.

It does not modify or replace `src/supabaseClient.js`. AI sign-in and AI sign-out therefore operate on a separate local session. Magic-link requests set `shouldCreateUser: false`, so the client cannot create new accounts.

## Not yet enabled

This is a development-branch foundation only. No production UI is wired to it, no production Auth settings are changed, no Edge Function is deployed, no provider key is configured, and no production database or RLS policy is changed.

Before enabling the feature:
1. Provision the one intended Supabase Auth user through a controlled administrative path.
2. Configure the exact production and preview redirect URLs.
3. Implement a server-side AI endpoint that verifies the JWT and independently allowlists the intended user.
4. Keep the provider API key server-side only.
5. Use bounded, fixed read-only queries; validate request size, output schema, rate limits, and timeouts.
6. Test the separate sign-in and sign-out session alongside normal unauthenticated workout logging.
7. Do not merge or deploy without explicit user approval.

## Rollback

Because the auth client is isolated and not yet mounted into the app, removing this module and its documentation reverts the development-only work without affecting production.
