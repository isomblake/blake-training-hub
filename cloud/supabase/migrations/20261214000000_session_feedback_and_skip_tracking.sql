-- Session-level subjective feedback and explicit exercise adherence.
-- Safe additive change: existing session history remains untouched.
ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS effort_rating text,
  ADD COLUMN IF NOT EXISTS skipped_exercises jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'sessions_effort_rating_check'
      AND conrelid = 'public.sessions'::regclass
  ) THEN
    ALTER TABLE public.sessions
      ADD CONSTRAINT sessions_effort_rating_check
      CHECK (effort_rating IS NULL OR effort_rating IN ('Easy', 'Moderate', 'Hard'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'sessions_skipped_exercises_array_check'
      AND conrelid = 'public.sessions'::regclass
  ) THEN
    ALTER TABLE public.sessions
      ADD CONSTRAINT sessions_skipped_exercises_array_check
      CHECK (jsonb_typeof(skipped_exercises) = 'array');
  END IF;
END $$;

COMMENT ON COLUMN public.sessions.effort_rating IS
  'User-reported overall workout effort: Easy, Moderate, or Hard.';
COMMENT ON COLUMN public.sessions.skipped_exercises IS
  'JSON array of planned exercise names explicitly skipped in this session.';
