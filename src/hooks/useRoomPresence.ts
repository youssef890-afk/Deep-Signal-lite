import { useEffect } from 'react';
import { supabase } from '@/lib/supabase';

export function useHostHeartbeat(enabled: boolean, roomId: string | null) {
  useEffect(() => {
    if (!enabled || !roomId) return;

    const sendHeartbeat = async () => {
      if (!navigator.onLine) return;

      const { error } = await supabase.rpc('host_heartbeat', { p_room_id: roomId });
      if (error) console.error('Host heartbeat failed:', error);
    };

    void sendHeartbeat();
    const interval = window.setInterval(() => void sendHeartbeat(), 15_000);
    const handleOnline = () => void sendHeartbeat();
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', handleOnline);
    };
  }, [enabled, roomId]);
}
