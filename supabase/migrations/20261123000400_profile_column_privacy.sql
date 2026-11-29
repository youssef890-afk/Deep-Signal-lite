-- Deep-Signal Lite: grant only intentionally public profile fields.
-- Draft only. The matching AuthContext RPC and profile projections must ship
-- together, and this migration must be validated on production-shaped staging.

BEGIN;

DO $preflight$
DECLARE
  missing_columns text;
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.profiles is missing';
  END IF;

  SELECT string_agg(required.column_name, ', ' ORDER BY required.column_name)
  INTO missing_columns
  FROM (VALUES
    ('id'), ('username'), ('full_name'), ('avatar_url'), ('bio'), ('created_at'),
    ('cover_url'), ('display_id'), ('avatar_type'), ('avatar_emoji'), ('avatar_config'),
    ('pending_avatar_url'), ('avatar_generations_used'), ('last_avatar_generated_at'),
    ('onboarding_completed')
  ) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns AS profile_column
    WHERE profile_column.table_schema = 'public'
      AND profile_column.table_name = 'profiles'
      AND profile_column.column_name = required.column_name
  );

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: profile columns require reconciliation: %', missing_columns;
  END IF;
  IF to_regprocedure('public.get_my_profile_private()') IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: private-profile RPC already exists; inspect before replacement';
  END IF;
  IF to_regprocedure('public.handle_new_user()') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: signup profile trigger function is missing';
  END IF;
END;
$preflight$;

-- This trigger function already qualifies its application table references;
-- an empty path removes the remaining object-shadowing risk.
ALTER FUNCTION public.handle_new_user() SET search_path = '';
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

REVOKE SELECT ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
DO $revoke_profile_columns$
DECLARE
  profile_column record;
BEGIN
  FOR profile_column IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%I) ON TABLE public.profiles FROM PUBLIC, anon, authenticated',
      profile_column.column_name
    );
  END LOOP;
END;
$revoke_profile_columns$;

GRANT SELECT (
  id, username, full_name, avatar_url, bio, created_at, cover_url,
  display_id, avatar_type, avatar_emoji, avatar_config
)
ON TABLE public.profiles TO anon, authenticated;

CREATE FUNCTION public.get_my_profile_private()
RETURNS TABLE (
  pending_avatar_url text,
  avatar_generations_used integer,
  last_avatar_generated_at timestamptz,
  onboarding_completed boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT
    profile.pending_avatar_url,
    profile.avatar_generations_used,
    profile.last_avatar_generated_at,
    profile.onboarding_completed
  FROM public.profiles AS profile
  WHERE profile.id = auth.uid()
    AND auth.uid() IS NOT NULL;
$function$;

REVOKE ALL ON FUNCTION public.get_my_profile_private() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profile_private() TO authenticated;

COMMIT;
