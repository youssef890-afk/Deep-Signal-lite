-- Deep-Signal Lite: transaction-safe room membership authorization.
-- Draft only. Re-run the production read-only preflight and stage this migration
-- against a production-shaped staging project before applying anywhere.
-- This migration intentionally aborts if policies/role data differ from the
-- known production and local variants listed below. Apply only after a fresh
-- schema/policy preflight and production-shaped staging run.

BEGIN;

DO $preflight$
DECLARE
  unexpected_policies text;
BEGIN
  IF to_regclass('public.rooms') IS NULL OR to_regclass('public.room_members') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: expected public.rooms and public.room_members';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name = 'capacity' AND data_type IN ('integer', 'smallint')
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name = 'is_active' AND data_type = 'boolean'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'room_members'
      AND column_name = 'role' AND data_type = 'text'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: room capacity/activity/role columns differ';
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'room_members'
    AND cmd IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALL')
    AND policyname NOT IN (
      'room_members_select', 'room_members_select_all', 'room_members_read_active',
      'room_members_block_visibility', 'room_members_insert', 'room_members_insert_self',
      'room_members_insert_own', 'room_members_block_join', 'room_members_delete_own',
      'room_members_delete', 'room_members_delete_own_or_host',
      'room_members_creator_kick', 'room_members_update_own',
      'room_members_select_authorized'
    );

  IF unexpected_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized room_members policies: %', unexpected_policies;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.room_members
    WHERE role IS NULL OR role NOT IN ('owner', 'member')
  ) THEN
    RAISE EXCEPTION 'Preflight failed: room_members contains role values outside owner/member';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.rooms
    WHERE capacity IS NULL OR capacity NOT BETWEEN 2 AND 12
  ) THEN
    RAISE EXCEPTION 'Preflight failed: rooms contains capacities outside the application choices';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.triggers
    WHERE event_object_schema = 'public'
      AND event_object_table IN ('rooms', 'room_members')
      AND trigger_name NOT IN (
        'room_members_enforce_capacity', 'rooms_add_creator_membership',
        'rooms_add_host'
      )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: unrecognized room membership trigger exists';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS function_row
    WHERE function_row.oid = to_regprocedure('public.is_room_member(uuid)')
      AND (
        function_row.prorettype <> 'boolean'::regtype
        OR function_row.proargnames IS DISTINCT FROM ARRAY['target_room_id']::text[]
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS function_row
    WHERE function_row.oid = to_regprocedure('public.join_room(uuid)')
      AND (
        function_row.prorettype <> 'void'::regtype
        OR function_row.proargnames IS DISTINCT FROM ARRAY['p_room_id']::text[]
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS function_row
    WHERE function_row.oid = to_regprocedure('public.leave_room(uuid)')
      AND (
        function_row.prorettype <> 'boolean'::regtype
        OR function_row.proargnames IS DISTINCT FROM ARRAY['p_room_id']::text[]
      )
  ) OR EXISTS (
    SELECT 1
    FROM pg_proc AS function_row
    WHERE function_row.oid = to_regprocedure('public.remove_room_member(uuid,uuid)')
      AND (
        function_row.prorettype <> 'boolean'::regtype
        OR function_row.proargnames IS DISTINCT FROM ARRAY['p_room_id', 'p_user_id']::text[]
      )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: an existing room authorization function has an incompatible signature';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.room_members'::regclass
      AND conname = 'room_members_role_values_check'
      AND pg_get_constraintdef(oid)
        <> 'CHECK ((role = ANY (ARRAY[''owner''::text, ''member''::text])))'
  ) OR EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.rooms'::regclass
      AND conname = 'rooms_capacity_allowed_check'
      AND pg_get_constraintdef(oid)
        <> 'CHECK (((capacity >= 2) AND (capacity <= 12)))'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: existing room constraints differ from the expected definitions';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.room_members'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (room_id, user_id)'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: room_members must enforce unique (room_id, user_id) membership';
  END IF;
END;
$preflight$;

DO $ensure_room_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.room_members'::regclass
      AND conname = 'room_members_role_values_check'
  ) THEN
    ALTER TABLE public.room_members
      ADD CONSTRAINT room_members_role_values_check
      CHECK (role IN ('owner', 'member')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.rooms'::regclass
      AND conname = 'rooms_capacity_allowed_check'
  ) THEN
    ALTER TABLE public.rooms
      ADD CONSTRAINT rooms_capacity_allowed_check
      CHECK (capacity BETWEEN 2 AND 12) NOT VALID;
  END IF;
END;
$ensure_room_constraints$;

ALTER TABLE public.room_members
  VALIDATE CONSTRAINT room_members_role_values_check;
ALTER TABLE public.rooms
  VALIDATE CONSTRAINT rooms_capacity_allowed_check;

DROP TRIGGER IF EXISTS room_members_enforce_capacity ON public.room_members;
DROP TRIGGER IF EXISTS rooms_add_host ON public.rooms;
DROP FUNCTION IF EXISTS public.add_room_host();

DROP POLICY IF EXISTS room_members_select ON public.room_members;
DROP POLICY IF EXISTS room_members_select_all ON public.room_members;
DROP POLICY IF EXISTS room_members_read_active ON public.room_members;
DROP POLICY IF EXISTS room_members_insert ON public.room_members;
DROP POLICY IF EXISTS room_members_insert_self ON public.room_members;
DROP POLICY IF EXISTS room_members_insert_own ON public.room_members;
DROP POLICY IF EXISTS room_members_delete ON public.room_members;
DROP POLICY IF EXISTS room_members_delete_own_or_host ON public.room_members;
DROP POLICY IF EXISTS room_members_delete_own ON public.room_members;
DROP POLICY IF EXISTS room_members_creator_kick ON public.room_members;
DROP POLICY IF EXISTS room_members_update_own ON public.room_members;
DROP POLICY IF EXISTS room_members_select_authorized ON public.room_members;

ALTER TABLE public.room_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.room_members FROM PUBLIC, anon, authenticated;
DO $column_grants$
DECLARE
  column_record record;
BEGIN
  FOR column_record IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'room_members'
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I) ON TABLE public.room_members FROM PUBLIC, anon, authenticated',
      column_record.column_name
    );
  END LOOP;
END;
$column_grants$;
GRANT SELECT ON TABLE public.room_members TO authenticated;

CREATE OR REPLACE FUNCTION public.is_room_member(target_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.rooms AS room
      WHERE room.id = target_room_id AND room.created_by = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.room_members AS member
      WHERE member.room_id = target_room_id AND member.user_id = auth.uid()
    )
  );
$function$;

REVOKE ALL ON FUNCTION public.is_room_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_room_member(uuid) TO authenticated;

CREATE POLICY room_members_select_authorized
ON public.room_members
FOR SELECT TO authenticated
USING (user_id = (SELECT auth.uid()) OR public.is_room_member(room_id));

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

  -- Serializing joins on the room row makes capacity checks safe under
  -- concurrent requests. Client-side counts are only presentation hints.
  SELECT room.id, room.created_by, room.is_active, room.capacity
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

REVOKE ALL ON FUNCTION public.join_room(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_room(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.leave_room(p_room_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.room_members
  WHERE room_id = p_room_id AND user_id = caller_id;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.leave_room(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_room(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.remove_room_member(p_room_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  room_creator uuid;
BEGIN
  IF caller_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT room.created_by INTO room_creator
  FROM public.rooms AS room
  WHERE room.id = p_room_id;

  IF NOT FOUND OR room_creator <> caller_id OR p_user_id = room_creator THEN
    RAISE EXCEPTION 'Room creator authorization required' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.room_members
  WHERE room_id = p_room_id AND user_id = p_user_id;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.remove_room_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_room_member(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.add_room_creator_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  INSERT INTO public.room_members (room_id, user_id, role)
  VALUES (NEW.id, NEW.created_by, 'owner')
  ON CONFLICT (room_id, user_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.add_room_creator_membership() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS rooms_add_creator_membership ON public.rooms;
CREATE TRIGGER rooms_add_creator_membership
AFTER INSERT ON public.rooms
FOR EACH ROW EXECUTE FUNCTION public.add_room_creator_membership();

COMMIT;
