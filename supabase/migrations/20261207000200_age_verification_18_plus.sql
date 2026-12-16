CREATE OR REPLACE FUNCTION public.enforce_signup_age_metadata()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  birth_date date;
  age_years integer;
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
  IF age_years < 18 THEN
    RAISE EXCEPTION 'You must be at least 18 years old to create an account';
  END IF;

  NEW.raw_app_meta_data := COALESCE(NEW.raw_app_meta_data, '{}'::jsonb)
    || jsonb_build_object('age_band', 'adult');
  NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb) - 'birth_date';
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_my_age_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT jsonb_build_object(
    'verified', COALESCE(profile.age_band = 'adult' AND NOT profile.age_blocked, false),
    'age_band', profile.age_band,
    'blocked', COALESCE(profile.age_blocked OR profile.age_band = 'minor', false)
  )
  FROM public.profiles AS profile
  WHERE profile.id = auth.uid();
$function$;
REVOKE ALL ON FUNCTION public.get_my_age_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_age_status() TO authenticated;

UPDATE public.profiles
SET age_blocked = true
WHERE age_band = 'minor';

NOTIFY pgrst, 'reload schema';
