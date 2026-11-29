BEGIN;

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  existing_policy record;
BEGIN
  FOR existing_policy IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'messages'
      AND cmd IN ('SELECT', 'ALL')
  LOOP
    EXECUTE format(
      'DROP POLICY %I ON %I.%I',
      existing_policy.policyname,
      existing_policy.schemaname,
      existing_policy.tablename
    );
  END LOOP;
END
$$;

CREATE POLICY messages_select_participants
  ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    (
      (SELECT auth.uid()) = sender_id
      OR (SELECT auth.uid()) = receiver_id
    )
    AND NOT public.is_user_blocked(sender_id, receiver_id)
  );

REVOKE SELECT ON public.messages FROM PUBLIC, anon;
GRANT SELECT ON public.messages TO authenticated;

ALTER TABLE public.jokal_ai_daily_usage ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS jokal_ai_daily_usage_select_own
  ON public.jokal_ai_daily_usage;
CREATE POLICY jokal_ai_daily_usage_select_own
  ON public.jokal_ai_daily_usage
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

REVOKE SELECT ON public.jokal_ai_daily_usage FROM PUBLIC, anon;
GRANT SELECT ON public.jokal_ai_daily_usage TO authenticated;

CREATE TABLE IF NOT EXISTS public.user_devices (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  fcm_token text NOT NULL CHECK (length(btrim(fcm_token)) > 0),
  platform text NOT NULL CHECK (platform IN ('android', 'ios')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, fcm_token)
);

ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_devices FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_devices TO authenticated;

DROP POLICY IF EXISTS user_devices_select_own ON public.user_devices;
CREATE POLICY user_devices_select_own
  ON public.user_devices
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS user_devices_insert_own ON public.user_devices;
CREATE POLICY user_devices_insert_own
  ON public.user_devices
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS user_devices_update_own ON public.user_devices;
CREATE POLICY user_devices_update_own
  ON public.user_devices
  FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS user_devices_delete_own ON public.user_devices;
CREATE POLICY user_devices_delete_own
  ON public.user_devices
  FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

COMMIT;
