CREATE OR REPLACE FUNCTION public.verify_my_age(p_birth_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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

  age_years := date_part('year', age(CURRENT_DATE, p_birth_date));
  IF age_years < 18 THEN
    UPDATE public.profiles
    SET age_blocked = true
    WHERE id = caller_id
    RETURNING age_band INTO current_band;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Profile not found';
    END IF;

    RETURN jsonb_build_object(
      'verified', false,
      'age_band', current_band,
      'blocked', true
    );
  END IF;

  UPDATE public.profiles
  SET age_band = 'adult',
      age_blocked = false
  WHERE id = caller_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  RETURN jsonb_build_object(
    'verified', true,
    'age_band', 'adult',
    'blocked', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_my_age(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_my_age(date) TO authenticated;

NOTIFY pgrst, 'reload schema';
