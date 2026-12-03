import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { getStoredLanguage, translate } from '@/lib/i18n';
import { publicApiUrl } from '@/lib/publicApiUrl';

type CallStatus = 'idle' | 'incoming' | 'calling' | 'connecting' | 'connected';
type CallType = 'audio' | 'video';

interface CallSignal {
  kind: 'offer' | 'answer' | 'ice' | 'decline' | 'hangup';
  from: string;
  to: string;
  callId?: string;
  callType?: CallType;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface PendingCall {
  call_id: string;
  caller_id: string;
  call_type: CallType;
  offer_description: RTCSessionDescriptionInit;
}

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

async function loadIceServers(): Promise<{ servers: RTCIceServer[]; warning: string }> {
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (sessionError || !accessToken) {
      return { servers: FALLBACK_ICE_SERVERS, warning: 'تعذر التحقق من إعدادات الاتصال؛ قد لا تعمل المكالمة على بعض الشبكات.' };
    }

    const response = await fetch(publicApiUrl('/api/turn-credentials'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({}),
    });
    const payload = await response.json() as {
      iceServers?: unknown;
      code?: unknown;
    };
    if (!response.ok || !Array.isArray(payload.iceServers)) {
      const code = typeof payload.code === 'string' ? payload.code : 'CALL_CREDENTIALS_UNAVAILABLE';
      console.warn('TURN relay credentials are unavailable:', { status: response.status, code });
      return {
        servers: FALLBACK_ICE_SERVERS,
        warning: code === 'TURN_NOT_CONFIGURED'
          ? 'خادم TURN غير مضبوط؛ قد تفشل المكالمة في بعض الشبكات.'
          : 'تعذر إعداد خادم TURN؛ قد تفشل المكالمة في بعض الشبكات.',
      };
    }
    const servers: RTCIceServer[] = payload.iceServers.flatMap((server) => {
      if (!server || typeof server !== 'object' || !('urls' in server)) return [];
      const urls = server.urls;
      const validUrls = typeof urls === 'string'
        ? urls
        : Array.isArray(urls) ? urls.filter((url): url is string => typeof url === 'string') : [];
      if ((typeof validUrls === 'string' && !validUrls.trim()) || (Array.isArray(validUrls) && validUrls.length === 0)) return [];
      const iceServer: RTCIceServer = { urls: validUrls };
      if ('username' in server && typeof server.username === 'string') iceServer.username = server.username;
      if ('credential' in server && typeof server.credential === 'string') iceServer.credential = server.credential;
      return [iceServer];
    });
    if (servers.length === 0) {
      return { servers: FALLBACK_ICE_SERVERS, warning: 'لم يعُد خادم TURN إعدادات صالحة؛ قد تفشل المكالمة في بعض الشبكات.' };
    }
    return { servers, warning: '' };
  } catch (error) {
    console.error('TURN relay credentials could not be loaded:', error instanceof Error ? error.message : 'Unknown error');
    return {
      servers: FALLBACK_ICE_SERVERS,
      warning: 'تعذر الاتصال بخادم TURN؛ قد تفشل المكالمة في بعض الشبكات.',
    };
  }
}

function getCallErrorMessage(error: unknown): string {
  const errorName = typeof error === 'object' && error !== null && 'name' in error
    ? String(error.name)
    : '';

  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || errorName === 'SecurityError') {
    return translate(getStoredLanguage(), 'microphoneSecureContext');
  }
  if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
    return translate(getStoredLanguage(), 'voicePermissionDenied');
  }
  if (errorName === 'NotFoundError' || errorName === 'DevicesNotFoundError') {
    return translate(getStoredLanguage(), 'microphoneUnavailable');
  }
  return translate(getStoredLanguage(), 'videoCallError');
}

export function useDirectCall(userId: string | undefined, peerId: string | undefined) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const incomingOfferRef = useRef<RTCSessionDescriptionInit | null>(null);
  const callIdRef = useRef<string | null>(null);
  const callTimeoutRef = useRef<number | null>(null);
  const callTypeRef = useRef<CallType>('video');
  const [status, setStatus] = useState<CallStatus>('idle');
  const statusRef = useRef(status);
  statusRef.current = status;
  const [callId, setCallId] = useState<string | null>(null);
  const [callType, setCallType] = useState<CallType>('video');
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState('');
  const [turnWarning, setTurnWarning] = useState('');
  const [channelReady, setChannelReady] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);

  const updateCallId = useCallback((nextId: string | null) => {
    callIdRef.current = nextId;
    setCallId(nextId);
  }, []);

  const updateCallType = useCallback((nextType: CallType) => {
    callTypeRef.current = nextType;
    setCallType(nextType);
  }, []);

  const sendSignal = useCallback((signal: CallSignal) => {
    const channel = channelRef.current;
    if (channel) {
      void channel.send({ type: 'broadcast', event: 'call-signal', payload: signal })
        .then((result) => {
          if (result !== 'ok') console.error('Direct call signal was not acknowledged:', result);
        })
        .catch((error: unknown) => {
          console.error('Direct call signal could not be sent:', error instanceof Error ? error.message : 'Unknown error');
        });
    }
  }, []);

  const makePeerConnection = useCallback((stream: MediaStream, iceServers: RTCIceServer[]) => {
    if (!userId || !peerId) throw new Error('المحادثة غير جاهزة للمكالمة');
    const connection = new RTCPeerConnection({ iceServers });
    peerConnectionRef.current = connection;
    for (const track of stream.getTracks()) connection.addTrack(track, stream);
    connection.ontrack = (event) => {
      const [incomingStream] = event.streams;
      if (incomingStream) setRemoteStream(incomingStream);
    };
    connection.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal({
          kind: 'ice',
          from: userId,
          to: peerId,
          ...(callIdRef.current ? { callId: callIdRef.current } : {}),
          candidate: event.candidate.toJSON(),
        });
      }
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'connected') setStatus('connected');
      if (connection.connectionState === 'failed' || connection.connectionState === 'disconnected') {
        setError('انقطع الاتصال. قد تحتاج هذه الشبكة إلى خادم TURN. تحقق من الاتصال وأعد المحاولة.');
        setStatus('connecting');
      }
    };
    return connection;
  }, [peerId, sendSignal, userId]);

  const acquireMedia = useCallback(async (type: CallType) => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new DOMException('Secure context required for camera and microphone access.', 'SecurityError');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: type === 'video' });
    localStreamRef.current = stream;
    setLocalStream(stream);
    setMicrophoneEnabled(true);
    setCameraEnabled(type === 'video');
    return stream;
  }, []);

  const flushCandidates = useCallback(async (connection: RTCPeerConnection) => {
    const candidates = pendingCandidatesRef.current.splice(0);
    for (const candidate of candidates) await connection.addIceCandidate(candidate);
  }, []);

  const releaseCall = useCallback(() => {
    if (callTimeoutRef.current !== null) {
      window.clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    pendingCandidatesRef.current = [];
    incomingOfferRef.current = null;
    updateCallId(null);
    updateCallType('video');
    setLocalStream(null);
    setRemoteStream(null);
    setStatus('idle');
    setMicrophoneEnabled(true);
    setCameraEnabled(true);
  }, [updateCallId, updateCallType]);

  const loadPendingCall = useCallback(async () => {
    if (!peerId || statusRef.current !== 'idle') return;
    const { data, error: pendingError } = await supabase.rpc('get_pending_messenger_call', { p_peer_id: peerId });
    if (pendingError) {
      console.error('Pending Messenger call could not be loaded:', pendingError);
      return;
    }
    const pending = (Array.isArray(data) ? data[0] : null) as PendingCall | null;
    if (!pending?.call_id || !pending.offer_description || statusRef.current !== 'idle') return;
    incomingOfferRef.current = pending.offer_description;
    updateCallId(pending.call_id);
    updateCallType(pending.call_type);
    setError('');
    setStatus('incoming');
  }, [peerId, updateCallId, updateCallType]);

  useEffect(() => {
    if (!userId || !peerId) {
      setChannelReady(false);
      releaseCall();
      return;
    }

    let active = true;
    const channelId = [userId, peerId].sort().join(':');
    const channel = supabase.channel(`direct-call:${channelId}`, {
      config: { private: true, broadcast: { self: false } },
    });
    channel.on('broadcast', { event: 'call-signal' }, async ({ payload }) => {
      const signal = payload as CallSignal;
      if (!active || signal.from !== peerId || signal.to !== userId) return;
      if (callIdRef.current && signal.callId && signal.callId !== callIdRef.current) return;

      try {
        if (signal.kind === 'offer' && signal.callId && statusRef.current === 'idle') {
          const { data: pendingData, error: pendingError } = await supabase.rpc('get_pending_messenger_call', {
            p_peer_id: peerId,
          });
          if (pendingError) {
            console.error('Incoming Messenger call could not be verified:', pendingError);
            return;
          }
          const pending = (Array.isArray(pendingData) ? pendingData[0] : null) as PendingCall | null;
          if (!pending || pending.call_id !== signal.callId || statusRef.current !== 'idle') return;
          incomingOfferRef.current = pending.offer_description;
          updateCallId(pending.call_id);
          updateCallType(pending.call_type);
          setError('');
          setStatus('incoming');
        } else if (signal.kind === 'answer' && signal.description && peerConnectionRef.current) {
          await peerConnectionRef.current.setRemoteDescription(signal.description);
          await flushCandidates(peerConnectionRef.current);
          setStatus('connecting');
        } else if (signal.kind === 'ice' && signal.candidate) {
          const connection = peerConnectionRef.current;
          if (connection?.remoteDescription) await connection.addIceCandidate(signal.candidate);
          else pendingCandidatesRef.current.push(signal.candidate);
        } else if (signal.kind === 'decline' || signal.kind === 'hangup') {
          releaseCall();
          if (signal.kind === 'decline') setError('تم رفض المكالمة.');
        }
      } catch (callError) {
        setError(getCallErrorMessage(callError));
        releaseCall();
      }
    });
    channel.subscribe((channelStatus) => {
      if (active) {
        setChannelReady(channelStatus === 'SUBSCRIBED');
        if (channelStatus === 'SUBSCRIBED') void loadPendingCall();
      }
    });
    channelRef.current = channel;

    return () => {
      active = false;
      setChannelReady(false);
      channelRef.current = null;
      const activeCallId = callIdRef.current;
      const previousStatus = statusRef.current;
      if (activeCallId && previousStatus !== 'idle') {
        void supabase.rpc('set_messenger_call_state', {
          p_call_id: activeCallId,
          p_state: previousStatus === 'incoming' ? 'missed'
            : previousStatus === 'calling' ? 'cancelled'
              : 'ended',
        });
      }
      releaseCall();
      void supabase.removeChannel(channel);
    };
  }, [flushCandidates, loadPendingCall, peerId, releaseCall, updateCallId, updateCallType, userId]);

  const startCall = useCallback(async (type: CallType = 'video') => {
    if (!userId || !peerId || !channelReady || status !== 'idle') return;
    setError('');
    try {
      const { data: newCallId, error: createError } = await supabase.rpc('start_messenger_call', {
        p_recipient_id: peerId,
        p_call_type: type,
      });
      if (createError || typeof newCallId !== 'string') throw createError ?? new Error('Call record could not be created');
      updateCallId(newCallId);
      updateCallType(type);
      const iceConfig = await loadIceServers();
      setTurnWarning(iceConfig.warning);
      const stream = await acquireMedia(type);
      const connection = makePeerConnection(stream, iceConfig.servers);
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      if (!connection.localDescription) throw new Error('Call offer was not created');
      const description = connection.localDescription.toJSON();
      const { error: saveError } = await supabase.rpc('save_messenger_call_offer', {
        p_call_id: newCallId,
        p_offer: description,
      });
      if (saveError) throw saveError;
      sendSignal({
        kind: 'offer',
        from: userId,
        to: peerId,
        callId: newCallId,
        callType: type,
        description,
      });
      setStatus('calling');
      callTimeoutRef.current = window.setTimeout(() => {
        if (statusRef.current !== 'calling' || callIdRef.current !== newCallId) return;
        void supabase.rpc('set_messenger_call_state', { p_call_id: newCallId, p_state: 'missed' })
          .then(({ error: timeoutError }) => {
            if (timeoutError) console.error('Unanswered Messenger call could not be marked missed:', timeoutError);
          });
        sendSignal({ kind: 'hangup', from: userId, to: peerId, callId: newCallId });
        releaseCall();
        setError('لم يتم الرد على المكالمة.');
      }, 45_000);
    } catch (callError) {
      const failedCallId = callIdRef.current;
      if (failedCallId) {
        const { error: stateError } = await supabase.rpc('set_messenger_call_state', {
          p_call_id: failedCallId,
          p_state: 'failed',
        });
        if (stateError) console.error('Failed call state could not be saved:', stateError);
      }
      releaseCall();
      setError(getCallErrorMessage(callError));
    }
  }, [acquireMedia, channelReady, makePeerConnection, peerId, releaseCall, sendSignal, status, updateCallId, updateCallType, userId]);

  const acceptCall = useCallback(async () => {
    const offer = incomingOfferRef.current;
    const currentCallId = callIdRef.current;
    if (!userId || !peerId || !offer || !currentCallId) return;
    setError('');
    try {
      const iceConfig = await loadIceServers();
      setTurnWarning(iceConfig.warning);
      const stream = await acquireMedia(callTypeRef.current);
      const connection = makePeerConnection(stream, iceConfig.servers);
      await connection.setRemoteDescription(offer);
      await flushCandidates(connection);
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      if (!connection.localDescription) throw new Error('Call answer was not created');
      const { error: stateError } = await supabase.rpc('set_messenger_call_state', {
        p_call_id: currentCallId,
        p_state: 'answered',
      });
      if (stateError) throw stateError;
      sendSignal({
        kind: 'answer',
        from: userId,
        to: peerId,
        callId: currentCallId,
        description: connection.localDescription.toJSON(),
      });
      setStatus('connecting');
    } catch (callError) {
      const { error: stateError } = await supabase.rpc('set_messenger_call_state', {
        p_call_id: currentCallId,
        p_state: 'failed',
      });
      if (stateError) console.error('Accepted call failure could not be saved:', stateError);
      releaseCall();
      setError(getCallErrorMessage(callError));
    }
  }, [acquireMedia, flushCandidates, makePeerConnection, peerId, releaseCall, sendSignal, userId]);

  const declineCall = useCallback(() => {
    const currentCallId = callIdRef.current;
    if (userId && peerId) {
      sendSignal({ kind: 'decline', from: userId, to: peerId, ...(currentCallId ? { callId: currentCallId } : {}) });
    }
    if (currentCallId) {
      void supabase.rpc('set_messenger_call_state', { p_call_id: currentCallId, p_state: 'declined' })
        .then(({ error: stateError }) => {
          if (stateError) console.error('Declined call state could not be saved:', stateError);
        });
    }
    releaseCall();
  }, [peerId, releaseCall, sendSignal, userId]);

  const endCall = useCallback(() => {
    const currentCallId = callIdRef.current;
    const previousStatus = statusRef.current;
    if (userId && peerId && previousStatus !== 'idle') {
      sendSignal({ kind: 'hangup', from: userId, to: peerId, ...(currentCallId ? { callId: currentCallId } : {}) });
    }
    if (currentCallId && previousStatus !== 'idle') {
      const nextState = previousStatus === 'calling' ? 'cancelled' : 'ended';
      void supabase.rpc('set_messenger_call_state', { p_call_id: currentCallId, p_state: nextState })
        .then(({ error: stateError }) => {
          if (stateError) console.error('Call end state could not be saved:', stateError);
        });
    }
    releaseCall();
  }, [peerId, releaseCall, sendSignal, userId]);

  const toggleMicrophone = useCallback(() => {
    const enabled = !microphoneEnabled;
    for (const track of localStreamRef.current?.getAudioTracks() ?? []) track.enabled = enabled;
    setMicrophoneEnabled(enabled);
  }, [microphoneEnabled]);

  const toggleCamera = useCallback(() => {
    const enabled = !cameraEnabled;
    for (const track of localStreamRef.current?.getVideoTracks() ?? []) track.enabled = enabled;
    setCameraEnabled(enabled);
  }, [cameraEnabled]);

  return {
    status,
    callId,
    callType,
    channelReady,
    localStream,
    remoteStream,
    error,
    turnWarning,
    microphoneEnabled,
    cameraEnabled,
    startCall,
    acceptCall,
    declineCall,
    endCall,
    toggleMicrophone,
    toggleCamera,
  };
}
