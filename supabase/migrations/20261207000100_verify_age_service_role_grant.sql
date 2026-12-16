ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS age_band text,
  ADD COLUMN IF NOT EXISTS age_blocked boolean NOT NULL DEFAULT false;

GRANT UPDATE (age_band, age_blocked)
ON public.profiles TO service_role;
