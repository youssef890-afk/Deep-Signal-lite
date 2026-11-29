BEGIN;

DROP POLICY IF EXISTS deep_signal_online_presence_select ON realtime.messages;
CREATE POLICY deep_signal_online_presence_select
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (realtime.topic() = 'online-users');

DROP POLICY IF EXISTS deep_signal_online_presence_insert ON realtime.messages;
CREATE POLICY deep_signal_online_presence_insert
  ON realtime.messages
  FOR INSERT
  TO authenticated
  WITH CHECK (realtime.topic() = 'online-users');

COMMIT;
