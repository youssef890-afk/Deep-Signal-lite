import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getStoredLanguage, translate } from '@/lib/i18n';

interface RemoteRoomAudio {
  userId: string;
  stream: MediaStream;
}

interface SignalMessage {
  from: string;
  to?: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export function useLiveRoomAudio(roomId: string, userId: string | undefined, isMember: boolean, muted: boolean, memberIds: string[]) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const listenerChannelsRef = useRef<RealtimeChannel[]>([]);
  const peersRef = useRef(new Map<string, RTCPeerConnection>());
  const localStreamRef = useRef<MediaStream | null>(null);
  const politeRef = useRef(new Map<string, boolean>());
  const makingOfferRef = useRef(new Map<string, boolean>());
  const ignoreOfferRef = useRef(new Map<string, boolean>());
  const [remoteAudio, setRemoteAudio] = useState<RemoteRoomAudio[]>([]);
  const [audioStarted, setAudioStarted] = useState(false);
  const [error, setError] = useState('');

  const sendSignal = useCallback((message: SignalMessage) => {
    if (!channelRef.current) return;
    void channelRef.current.send({ type: 'broadcast', event: 'signal', payload: message });
  }, []);

  const stopAudio = useCallback(() => {
    const stream = localStreamRef.current;
    if (stream) {
      for (const peer of peersRef.current.values()) {
        for (const sender of peer.getSenders()) {
          if (sender.track && stream.getTracks().includes(sender.track)) peer.removeTrack(sender);
        }
      }
      stream.getTracks().forEach((track) => track.stop());
    }
    localStreamRef.current = null;
    setAudioStarted(false);
  }, []);

  const getPeer = useCallback((peerId: string) => {
    const existing = peersRef.current.get(peerId);
    if (existing) return existing;

    const peer = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    peersRef.current.set(peerId, peer);
    politeRef.current.set(peerId, Boolean(userId && userId.localeCompare(peerId) > 0));
    makingOfferRef.current.set(peerId, false);
    ignoreOfferRef.current.set(peerId, false);

    for (const track of localStreamRef.current?.getAudioTracks() ?? []) {
      peer.addTrack(track, localStreamRef.current!);
    }

    peer.onicecandidate = (event) => {
      if (event.candidate && userId) sendSignal({ from: userId, to: peerId, candidate: event.candidate.toJSON() });
    };
    peer.ontrack = (event) => {
      const stream = event.streams[0];
      if (!stream) return;
      setRemoteAudio((current) => current.some((item) => item.userId === peerId)
        ? current.map((item) => item.userId === peerId ? { ...item, stream } : item)
        : [...current, { userId: peerId, stream }]);
    };
    peer.onnegotiationneeded = async () => {
      if (!userId || !channelRef.current) return;
      try {
        makingOfferRef.current.set(peerId, true);
        await peer.setLocalDescription();
        if (peer.localDescription) sendSignal({ from: userId, to: peerId, description: peer.localDescription.toJSON() });
      } catch (negotiationError) {
        console.error('Room negotiation failed:', negotiationError);
      } finally {
        makingOfferRef.current.set(peerId, false);
      }
    };
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        peer.close();
        peersRef.current.delete(peerId);
        setRemoteAudio((current) => current.filter((item) => item.userId !== peerId));
      }
    };
    return peer;
  }, [sendSignal, userId]);

  useEffect(() => {
    if (!roomId || !userId || !isMember) return;
    const peers = peersRef.current;
    const polite = politeRef.current;
    const makingOffer = makingOfferRef.current;
    const ignoreOffer = ignoreOfferRef.current;
    let active = true;
    const channels: RealtimeChannel[] = [];
    const ownChannel = supabase.channel(`room-audio:${roomId}:${userId}`, {
      config: { private: true, broadcast: { self: false } },
    });
    channelRef.current = ownChannel;
    channels.push(ownChannel);

    const handleSignal = (remoteUserId: string) => async ({ payload }: { payload: unknown }) => {
      const message = payload as SignalMessage;
      // The per-sender topic is authorized against auth.uid() in RLS. This
      // second check prevents a forged `from` field inside the payload.
      if (!active || message.from !== remoteUserId || (message.to && message.to !== userId)) return;
      const peer = getPeer(remoteUserId);

      try {
        if (message.description) {
          const readyForOffer = !makingOfferRef.current.get(remoteUserId) && (peer.signalingState === 'stable' || peer.signalingState === 'have-local-offer');
          const collision = message.description.type === 'offer' && !readyForOffer;
          const ignoreOffer = !politeRef.current.get(remoteUserId) && collision;
          ignoreOfferRef.current.set(remoteUserId, ignoreOffer);
          if (ignoreOffer) return;

          await peer.setRemoteDescription(message.description);
          if (message.description.type === 'offer') {
            await peer.setLocalDescription();
            if (peer.localDescription) sendSignal({ from: userId, to: remoteUserId, description: peer.localDescription.toJSON() });
          }
        } else if (message.candidate && !ignoreOfferRef.current.get(remoteUserId)) {
          await peer.addIceCandidate(message.candidate);
        }
      } catch (signalError) {
        console.error('Room audio signaling failed:', signalError);
      }
    };

    ownChannel.subscribe((status) => {
      if (status === 'SUBSCRIBED' && active) sendSignal({ from: userId });
    });

    const remoteUserIds = [...new Set(memberIds)].filter((memberId) => memberId !== userId);
    for (const remoteUserId of remoteUserIds) {
      const listener = supabase.channel(`room-audio:${roomId}:${remoteUserId}`, {
        config: { private: true, broadcast: { self: false } },
      });
      listener.on('broadcast', { event: 'signal' }, handleSignal(remoteUserId));
      listener.subscribe((status) => {
        if (status === 'SUBSCRIBED' && active) sendSignal({ from: userId });
      });
      channels.push(listener);
    }
    listenerChannelsRef.current = channels;

    return () => {
      active = false;
      channelRef.current = null;
      listenerChannelsRef.current = [];
      for (const channel of channels) void supabase.removeChannel(channel);
      for (const peer of peers.values()) peer.close();
      peers.clear();
      polite.clear();
      makingOffer.clear();
      ignoreOffer.clear();
      setRemoteAudio([]);
    };
  }, [getPeer, isMember, memberIds, roomId, sendSignal, userId]);

  useEffect(() => {
    for (const track of localStreamRef.current?.getAudioTracks() ?? []) track.enabled = !muted;
  }, [muted]);

  const startAudio = useCallback(async () => {
    if (!isMember || localStreamRef.current) return;
    try {
      setError('');
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError(translate(getStoredLanguage(), 'microphoneSecureContext'));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      localStreamRef.current = stream;
      for (const track of stream.getAudioTracks()) track.enabled = !muted;
      setAudioStarted(true);
      for (const [peerId, peer] of peersRef.current) {
        for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
        if (peer.signalingState === 'stable' && userId) {
          await peer.setLocalDescription();
          if (peer.localDescription) sendSignal({ from: userId, to: peerId, description: peer.localDescription.toJSON() });
        }
      }
    } catch (startError) {
      const errorName = typeof startError === 'object' && startError !== null && 'name' in startError
        ? String(startError.name)
        : '';
      const errorKey = errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError'
        ? 'voicePermissionDenied'
        : errorName === 'NotFoundError' || errorName === 'DevicesNotFoundError'
          ? 'microphoneUnavailable'
          : 'microphoneStartError';
      setError(translate(getStoredLanguage(), errorKey));
    }
  }, [isMember, muted, sendSignal, userId]);

  useEffect(() => {
    if (!isMember) stopAudio();
  }, [isMember, roomId, stopAudio]);

  useEffect(() => () => {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    for (const peer of peersRef.current.values()) peer.close();
    peersRef.current.clear();
    for (const channel of listenerChannelsRef.current) void supabase.removeChannel(channel);
    listenerChannelsRef.current = [];
  }, []);

  return { remoteAudio, audioStarted, error, startAudio, stopAudio };
}
