BEGIN;

CREATE OR REPLACE FUNCTION public.enforce_signup_age_metadata()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  birth_date date;
  age_years integer;
  computed_band text;
BEGIN
  BEGIN
    birth_date := (NEW.raw_user_meta_data ->> 'birth_date')::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'A valid birth date is required';
  END;

  IF birth_date IS NULL OR birth_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'A valid birth date is required';
  END IF;

  age_years := date_part('year', age(CURRENT_DATE, birth_date));
  IF age_years < 13 THEN
    RAISE EXCEPTION 'You must be at least 13 years old to create an account';
  END IF;

  computed_band := CASE WHEN age_years < 18 THEN 'minor' ELSE 'adult' END;
  NEW.raw_app_meta_data := COALESCE(NEW.raw_app_meta_data, '{}'::jsonb)
    || jsonb_build_object('age_band', computed_band);
  NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb) - 'birth_date';
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_signup_age_metadata() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.verify_my_age(p_birth_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  age_years integer;
  current_band text;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_birth_date IS NULL OR p_birth_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'A valid birth date is required' USING ERRCODE = '22023';
  END IF;

  SELECT profile.age_band
  INTO current_band
  FROM public.profiles AS profile
  WHERE profile.id = caller_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  age_years := date_part('year', age(CURRENT_DATE, p_birth_date));
  IF age_years < 13 THEN
    UPDATE public.profiles
    SET age_blocked = true
    WHERE id = caller_id;
    RETURN jsonb_build_object(
      'verified', false,
      'age_band', current_band,
      'blocked', true
    );
  END IF;

  IF age_years < 18 OR current_band IS DISTINCT FROM 'adult' THEN
    current_band := 'minor';
  END IF;

  UPDATE public.profiles
  SET age_band = current_band,
      age_blocked = false
  WHERE id = caller_id;

  RETURN jsonb_build_object(
    'verified', true,
    'age_band', current_band,
    'blocked', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_my_age(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_my_age(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_age_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT jsonb_build_object(
    'verified', COALESCE(profile.age_band IN ('minor', 'adult') AND NOT profile.age_blocked, false),
    'age_band', profile.age_band,
    'blocked', COALESCE(profile.age_blocked, false)
  )
  FROM public.profiles AS profile
  WHERE profile.id = auth.uid();
$function$;
REVOKE ALL ON FUNCTION public.get_my_age_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_age_status() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
