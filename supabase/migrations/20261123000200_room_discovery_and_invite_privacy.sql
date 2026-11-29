-- Deep-Signal Lite: keep public discovery while protecting room invite codes.
-- Draft only; not applied. The application RPC calls in RoomsPage and
-- RoomDetailPage are intentionally released with this migration as one patch.
-- Re-run all preflight checks against the target environment before applying.

BEGIN;

DO $preflight$
DECLARE
  unexpected_policies text;
BEGIN
  IF to_regclass('public.rooms') IS NULL OR to_regclass('public.room_members') IS NULL
     OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: expected rooms, room_members, and profiles';
  END IF;
  IF to_regprocedure('public.is_room_member(uuid)') IS NULL
     OR to_regprocedure('public.join_room(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: apply and verify room membership hardening first';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name = 'is_public'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: is_public already exists; reconcile before continuing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.rooms
    WHERE invite_code IS NULL
       OR invite_code !~* '^[a-f0-9]{6}([a-f0-9]{6})?$'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: invite codes contain formats outside the supported 6/12 hex characters';
  END IF;
  IF EXISTS (
    SELECT invite_code FROM public.rooms
    GROUP BY invite_code HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Preflight failed: duplicate invite codes exist';
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'rooms'
    AND cmd IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALL')
    AND policyname NOT IN (
      'rooms_select', 'rooms_select_authenticated', 'rooms_read_active',
      'rooms_block_visibility', 'rooms_insert', 'rooms_insert_own',
      'rooms_update', 'rooms_update_own', 'rooms_delete', 'rooms_delete_own',
      'rooms_insert_creator', 'rooms_select_public_discovery',
      'rooms_select_creator_or_member', 'rooms_update_creator'
    );
  IF unexpected_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized rooms policies: %', unexpected_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.triggers
    WHERE event_object_schema = 'public'
      AND event_object_table = 'rooms'
      AND trigger_name NOT IN ('rooms_add_creator_membership')
  ) THEN
    RAISE EXCEPTION 'Preflight failed: unrecognized rooms trigger exists';
  END IF;
  IF to_regprocedure('public.list_public_rooms()') IS NOT NULL
     OR to_regprocedure('public.get_room_details(uuid,text)') IS NOT NULL
     OR to_regprocedure('public.resolve_room_invite(text)') IS NOT NULL
     OR to_regprocedure('public.join_room(uuid,text)') IS NOT NULL
     OR to_regclass('public.room_invite_attempts') IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: one or more room privacy RPCs already exist';
  END IF;
END;
$preflight$;

ALTER TABLE public.rooms
  ADD COLUMN is_public boolean NOT NULL DEFAULT true;

ALTER TABLE public.rooms
  ALTER COLUMN invite_code
  SET DEFAULT upper(substr(md5(gen_random_uuid()::text), 1, 12));

ALTER TABLE public.rooms
  ADD CONSTRAINT rooms_invite_code_format_check
  CHECK (invite_code ~* '^[a-f0-9]{6}([a-f0-9]{6})?$') NOT VALID;
ALTER TABLE public.rooms
  VALIDATE CONSTRAINT rooms_invite_code_format_check;

CREATE UNIQUE INDEX IF NOT EXISTS rooms_invite_code_key
  ON public.rooms (invite_code);

CREATE TABLE public.room_invite_attempts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);
ALTER TABLE public.room_invite_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.room_invite_attempts FROM PUBLIC, anon, authenticated;

-- All private-room entry points share one per-user limiter. The submitted
-- code is deliberately never stored. Callers are SECURITY DEFINER functions
-- owned by the migration role; this helper is not an RPC for clients.
CREATE FUNCTION public.consume_room_invite_attempt()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  attempt_count integer;
BEGIN
  IF caller_id IS NULL THEN RETURN false; END IF;

  INSERT INTO public.room_invite_attempts AS attempt (user_id, window_started_at, attempts)
  VALUES (caller_id, now(), 1)
  ON CONFLICT (user_id) DO UPDATE
  SET window_started_at = CASE
        WHEN attempt.window_started_at <= now() - interval '1 minute' THEN now()
        ELSE attempt.window_started_at
      END,
      attempts = CASE
        WHEN attempt.window_started_at <= now() - interval '1 minute' THEN 1
        ELSE attempt.attempts + 1
      END
  RETURNING attempts INTO attempt_count;

  RETURN attempt_count <= 10;
END;
$function$;
REVOKE ALL ON FUNCTION public.consume_room_invite_attempt() FROM PUBLIC, anon, authenticated, service_role;

DROP POLICY IF EXISTS rooms_select ON public.rooms;
DROP POLICY IF EXISTS rooms_select_authenticated ON public.rooms;
DROP POLICY IF EXISTS rooms_read_active ON public.rooms;
DROP POLICY IF EXISTS rooms_insert ON public.rooms;
DROP POLICY IF EXISTS rooms_insert_own ON public.rooms;
DROP POLICY IF EXISTS rooms_update ON public.rooms;
DROP POLICY IF EXISTS rooms_update_own ON public.rooms;
DROP POLICY IF EXISTS rooms_delete ON public.rooms;

REVOKE ALL ON TABLE public.rooms FROM PUBLIC, anon, authenticated;
DO $column_grants$
DECLARE
  column_record record;
BEGIN
  FOR column_record IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I) ON TABLE public.rooms FROM PUBLIC, anon, authenticated',
      column_record.column_name
    );
  END LOOP;
END;
$column_grants$;
GRANT SELECT (id, name, description, created_by, created_at, is_active, capacity, is_public)
  ON TABLE public.rooms TO anon, authenticated;
GRANT SELECT (id) ON TABLE public.rooms TO authenticated;
GRANT INSERT (name, description, created_by, capacity, is_public)
  ON TABLE public.rooms TO authenticated;
GRANT UPDATE (name, description, is_active)
  ON TABLE public.rooms TO authenticated;

CREATE POLICY rooms_select_public_discovery
ON public.rooms FOR SELECT TO anon, authenticated
USING (is_active AND is_public);

CREATE POLICY rooms_select_creator_or_member
ON public.rooms FOR SELECT TO authenticated
USING (created_by = (SELECT auth.uid()) OR public.is_room_member(id));

CREATE POLICY rooms_insert_creator
ON public.rooms FOR INSERT TO authenticated
WITH CHECK (created_by = (SELECT auth.uid()));

CREATE POLICY rooms_update_creator
ON public.rooms FOR UPDATE TO authenticated
USING (created_by = (SELECT auth.uid()))
WITH CHECK (created_by = (SELECT auth.uid()));

CREATE FUNCTION public.list_public_rooms()
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  created_by uuid,
  created_at timestamptz,
  capacity integer,
  profiles jsonb,
  member_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT room.id, room.name, room.description, room.created_by, room.created_at,
         room.capacity::integer,
         CASE WHEN profile.id IS NULL THEN NULL ELSE
           jsonb_build_object('username', profile.username, 'avatar_url', profile.avatar_url)
         END,
         (SELECT count(*) FROM public.room_members AS member WHERE member.room_id = room.id)
  FROM public.rooms AS room
  LEFT JOIN public.profiles AS profile ON profile.id = room.created_by
  WHERE room.is_active AND room.is_public
  ORDER BY room.created_at DESC
  LIMIT 50;
$function$;

CREATE FUNCTION public.get_room_details(p_room_id uuid, p_invite_code text DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  created_by uuid,
  created_at timestamptz,
  is_active boolean,
  capacity integer,
  invite_code text,
  profiles jsonb,
  member_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  invite_code_allowed boolean := false;
BEGIN
  IF caller_id IS NULL THEN RETURN; END IF;
  IF p_invite_code IS NOT NULL THEN
    invite_code_allowed := public.consume_room_invite_attempt();
  END IF;

  RETURN QUERY
  SELECT room.id, room.name, room.description, room.created_by, room.created_at,
         room.is_active, room.capacity::integer,
         CASE WHEN room.created_by = caller_id THEN room.invite_code ELSE NULL END,
         CASE WHEN profile.id IS NULL THEN NULL ELSE
           jsonb_build_object('username', profile.username, 'avatar_url', profile.avatar_url)
         END,
         (SELECT count(*) FROM public.room_members AS member WHERE member.room_id = room.id)
  FROM public.rooms AS room
  LEFT JOIN public.profiles AS profile ON profile.id = room.created_by
  WHERE room.id = p_room_id
    AND (
      room.created_by = caller_id
      OR public.is_room_member(room.id)
      OR (room.is_active AND room.is_public)
      OR (
        room.is_active
        AND invite_code_allowed
        AND p_invite_code IS NOT NULL
        AND upper(room.invite_code) = upper(trim(p_invite_code))
      )
    );
END;
$function$;

CREATE FUNCTION public.resolve_room_invite(p_code text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  resolved_room_id uuid;
BEGIN
  IF caller_id IS NULL OR NOT public.consume_room_invite_attempt() THEN RETURN NULL; END IF;
  IF p_code IS NULL OR upper(trim(p_code)) !~ '^(?:[A-F0-9]{6}|[A-F0-9]{12})$' THEN RETURN NULL; END IF;

  SELECT room.id INTO resolved_room_id
  FROM public.rooms AS room
  WHERE room.is_active
    AND upper(room.invite_code) = upper(trim(p_code))
  LIMIT 1;
  RETURN resolved_room_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_public_rooms() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_public_rooms() TO authenticated;
REVOKE ALL ON FUNCTION public.get_room_details(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_room_details(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.resolve_room_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_room_invite(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.join_room(p_room_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  room_record record;
  member_count bigint;
  assigned_role text;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT room.id, room.created_by, room.is_active, room.capacity, room.is_public
  INTO room_record
  FROM public.rooms AS room WHERE room.id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Room not found' USING ERRCODE = 'P0002'; END IF;
  IF room_record.is_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Room is inactive' USING ERRCODE = '55000';
  END IF;
  IF NOT room_record.is_public
     AND caller_id <> room_record.created_by
     AND NOT public.is_room_member(p_room_id) THEN
    RAISE EXCEPTION 'Invite code required' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.room_members AS member
    WHERE member.room_id = p_room_id AND member.user_id = caller_id
  ) THEN
    RETURN;
  END IF;
  SELECT count(*) INTO member_count
  FROM public.room_members AS member WHERE member.room_id = p_room_id;
  IF member_count >= room_record.capacity THEN
    RAISE EXCEPTION 'Room is full' USING ERRCODE = '54000';
  END IF;
  assigned_role := CASE WHEN caller_id = room_record.created_by THEN 'owner' ELSE 'member' END;
  INSERT INTO public.room_members (room_id, user_id, role)
  VALUES (p_room_id, caller_id, assigned_role)
  ON CONFLICT (room_id, user_id) DO NOTHING;
END;
$function$;

CREATE FUNCTION public.join_room(p_room_id uuid, p_invite_code text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  room_record record;
  member_count bigint;
  assigned_role text;
  invite_code_allowed boolean := false;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT room.id, room.created_by, room.is_active, room.capacity,
         room.is_public, room.invite_code
  INTO room_record
  FROM public.rooms AS room
  WHERE room.id = p_room_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room not found' USING ERRCODE = 'P0002';
  END IF;
  IF room_record.is_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Room is inactive' USING ERRCODE = '55000';
  END IF;
  IF NOT room_record.is_public
     AND caller_id <> room_record.created_by
     AND NOT public.is_room_member(p_room_id)
     AND p_invite_code IS NOT NULL THEN
    invite_code_allowed := public.consume_room_invite_attempt();
  END IF;
  IF NOT room_record.is_public
     AND caller_id <> room_record.created_by
     AND NOT public.is_room_member(p_room_id)
     AND (
       NOT invite_code_allowed
       OR p_invite_code IS NULL
       OR upper(trim(p_invite_code)) !~ '^(?:[A-F0-9]{6}|[A-F0-9]{12})$'
       OR upper(trim(p_invite_code)) <> upper(room_record.invite_code)
     ) THEN
    RAISE EXCEPTION 'Valid invite code required' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.room_members AS member
    WHERE member.room_id = p_room_id AND member.user_id = caller_id
  ) THEN
    RETURN;
  END IF;

  SELECT count(*) INTO member_count
  FROM public.room_members AS member
  WHERE member.room_id = p_room_id;
  IF member_count >= room_record.capacity THEN
    RAISE EXCEPTION 'Room is full' USING ERRCODE = '54000';
  END IF;

  assigned_role := CASE WHEN caller_id = room_record.created_by THEN 'owner' ELSE 'member' END;
  INSERT INTO public.room_members (room_id, user_id, role)
  VALUES (p_room_id, caller_id, assigned_role)
  ON CONFLICT (room_id, user_id) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION public.join_room(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_room(uuid, text) TO authenticated;

COMMIT;
