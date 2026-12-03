import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { useMessages } from '@/context/MessagesContext';
import { useDirectCall } from '@/hooks/useDirectCall';
import AnimatedAvatar from '@/components/AnimatedAvatar';
import Handle from '@/components/Handle';
import { Send, ArrowLeft, Loader2, MessageCircle, Mic, AudioLines, Video, VideoOff, MicOff, PhoneOff, PhoneCall, Search, X, PhoneIncoming, Star, UserRoundPlus } from 'lucide-react';
import { formatTime } from '@/utils/format';
import type { Profile, Message } from '@/types';
import { useModalScrollLock } from '@/hooks/useModalLayer';
import { getStoredDirection, getStoredLanguage, translate, type TranslationKey } from '@/lib/i18n';
import { readBooleanPreference } from '@/lib/localPreferences';
import { mergeMessages } from '@/lib/messageOrdering';

const MESSAGE_PAGE_SIZE = 50;
const CONVERSATION_PAGE_SIZE = 50;
const MAX_VOICE_NOTE_DURATION_MS = 120_000;

interface ConversationRpcRow {
  partner_id: string;
  partner_username: string;
  partner_full_name: string | null;
  partner_avatar_url: string | null;
  partner_created_at: string;
  last_message_id: string;
  last_message_sender_id: string;
  last_message_receiver_id: string;
  last_message_content: string;
  last_message_created_at: string;
  last_message_read_at: string | null;
  last_message_type: 'text' | 'audio';
  last_message_audio_url: string | null;
  last_message_audio_duration_ms: number | null;
  unread_count: number | string;
}

function conversationFromRow(row: ConversationRpcRow) {
  return {
    otherUser: {
      id: row.partner_id,
      username: row.partner_username,
      full_name: row.partner_full_name,
      avatar_url: row.partner_avatar_url,
      bio: null,
      created_at: row.partner_created_at,
    } satisfies Profile,
    lastMessage: {
      id: row.last_message_id,
      sender_id: row.last_message_sender_id,
      receiver_id: row.last_message_receiver_id,
      content: row.last_message_content,
      created_at: row.last_message_created_at,
      read_at: row.last_message_read_at,
      message_type: row.last_message_type,
      audio_url: row.last_message_audio_url,
      audio_duration_ms: row.last_message_audio_duration_ms,
    } satisfies Message,
    unreadCount: Number(row.unread_count) || 0,
  };
}

function voiceErrorKey(error: unknown): TranslationKey {
  const errorName = typeof error === 'object' && error !== null && 'name' in error
    ? String(error.name)
    : '';

  if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') return 'voicePermissionDenied';
  if (errorName === 'NotFoundError' || errorName === 'DevicesNotFoundError') return 'microphoneUnavailable';
  if (errorName === 'NotReadableError' || errorName === 'TrackStartError') return 'microphoneBusy';
  if (errorName === 'SecurityError' && !window.isSecureContext) return 'microphoneSecureContext';
  return 'voiceUploadError';
}

export default function ChatPage() {
  const { user, profile: myProfile } = useAuth();
  const { refreshUnread } = useMessages();
  const { userId: activeUserId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const messengerState = location.state as { messengerReturnTo?: unknown } | null;
  const messengerReturnTo = typeof messengerState?.messengerReturnTo === 'string'
    && messengerState.messengerReturnTo.startsWith('/')
    && !messengerState.messengerReturnTo.startsWith('//')
    && !messengerState.messengerReturnTo.startsWith('/chat')
    && !messengerState.messengerReturnTo.startsWith('/messenger')
    ? messengerState.messengerReturnTo
    : '/feed';
  const [conversations, setConversations] = useState<{ otherUser: Profile; lastMessage: Message | null; unreadCount: number }[]>([]);
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const [olderConversationsLoading, setOlderConversationsLoading] = useState(false);
  const [activeUser, setActiveUser] = useState<Profile | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [messageError, setMessageError] = useState('');
  const [conversationError, setConversationError] = useState('');
  const [loading, setLoading] = useState(true);
  const [messageLoading, setMessageLoading] = useState(false);
  const [olderMessagesLoading, setOlderMessagesLoading] = useState(false);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioFilter, setAudioFilter] = useState<'natural' | 'warm' | 'bright'>('natural');
  const [voiceError, setVoiceError] = useState<TranslationKey | null>(null);
  const [conversationSearch, setConversationSearch] = useState('');
  const [inboxFilter, setInboxFilter] = useState<'all' | 'favorites' | 'unread' | 'blocked'>('all');
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [blockedPeople, setBlockedPeople] = useState<Profile[]>([]);
  const [inboxMetadataError, setInboxMetadataError] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messageRequestRef = useRef(0);
  const conversationRequestRef = useRef(0);
  const activeThreadKey = user && activeUserId ? `${user.id}:${activeUserId}` : '';
  const activeThreadRef = useRef(activeThreadKey);
  activeThreadRef.current = activeThreadKey;
  const lastVisibleMessageIdRef = useRef<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const microphoneRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingStartedAtRef = useRef(0);
  const directCall = useDirectCall(user?.id, activeUserId);
  const t = (key: TranslationKey) => translate(getStoredLanguage(), key);

  const markMessagesRead = useCallback(async (messageIds: string[]) => {
    if (!user || messageIds.length === 0) return;
    const sendReceipt = readBooleanPreference('readReceipts');
    const { error } = await supabase.rpc('mark_messenger_messages_read', {
      p_message_ids: messageIds,
      p_send_receipt: sendReceipt,
    });
    if (error) {
      console.error('Messages could not be marked as read:', error);
      return;
    }
    if (sendReceipt) {
      const readAt = new Date().toISOString();
      setMessages((previous) => previous.map((message) =>
        messageIds.includes(message.id) ? { ...message, read_at: readAt } : message
      ));
    }
    await refreshUnread();
  }, [refreshUnread, user]);

  const filteredConversations = conversations.filter(({ otherUser, unreadCount }) => {
    const matchesSearch = `${otherUser.username} ${otherUser.full_name ?? ''}`
      .toLocaleLowerCase()
      .includes(conversationSearch.trim().toLocaleLowerCase());
    if (!matchesSearch) return false;
    if (inboxFilter === 'favorites') return favoriteIds.has(otherUser.id);
    if (inboxFilter === 'unread') return unreadCount > 0;
    return inboxFilter === 'all';
  });
  const filteredBlockedPeople = blockedPeople.filter((person) =>
    `${person.username} ${person.full_name ?? ''}`.toLocaleLowerCase().includes(conversationSearch.trim().toLocaleLowerCase())
  );

  const refreshInboxMetadata = useCallback(async () => {
    if (!user) {
      setFavoriteIds(new Set());
      setBlockedPeople([]);
      return;
    }
    const [favoritesResult, blockedResult] = await Promise.all([
      supabase.from('messenger_favorites').select('partner_id').eq('owner_id', user.id),
      supabase.from('user_blocks')
        .select('blocked_id, blocked_username, blocked_full_name, blocked_avatar_url')
        .eq('blocker_id', user.id),
    ]);
    const errors = [favoritesResult.error, blockedResult.error].filter(Boolean);
    if (errors.length) {
      console.error('Messenger inbox filters could not be loaded:', errors);
      setInboxMetadataError('تعذر تحميل المفضلة أو قائمة الحظر. تحقق من تحديث قاعدة البيانات.');
    } else {
      setInboxMetadataError('');
    }
    if (!favoritesResult.error) {
      setFavoriteIds(new Set((favoritesResult.data ?? []).map((row) => row.partner_id)));
    }
    if (!blockedResult.error) {
      setBlockedPeople((blockedResult.data ?? []).map((row) => ({
        id: row.blocked_id,
        username: row.blocked_username,
        full_name: row.blocked_full_name,
        avatar_url: row.blocked_avatar_url,
        bio: null,
        created_at: '',
      })));
    }
  }, [user]);

  useEffect(() => {
    void refreshInboxMetadata();
  }, [refreshInboxMetadata]);

  const toggleFavorite = async (partnerId: string) => {
    if (!user) return;
    const isFavorite = favoriteIds.has(partnerId);
    const { error } = isFavorite
      ? await supabase.from('messenger_favorites').delete().eq('owner_id', user.id).eq('partner_id', partnerId)
      : await supabase.from('messenger_favorites').insert({ owner_id: user.id, partner_id: partnerId });
    if (error) {
      console.error('Messenger favorite could not be updated:', error);
      setInboxMetadataError('تعذر تحديث المفضلة. تحقق من الاتصال ثم أعد المحاولة.');
      return;
    }
    setFavoriteIds((previous) => {
      const next = new Set(previous);
      if (isFavorite) next.delete(partnerId);
      else next.add(partnerId);
      return next;
    });
  };

  const unblockUser = async (blockedId: string) => {
    if (!user) return;
    const { error } = await supabase.from('user_blocks')
      .delete()
      .eq('blocker_id', user.id)
      .eq('blocked_id', blockedId);
    if (error) {
      console.error('Blocked Messenger contact could not be unblocked:', error);
      setInboxMetadataError('تعذر إلغاء الحظر. حاول مرة أخرى.');
      return;
    }
    setBlockedPeople((previous) => previous.filter((person) => person.id !== blockedId));
  };

  const loadConversationPage = useCallback(async (
    cursor?: { createdAt: string; id: string },
    append = false,
  ) => {
    if (!user) return;
    const requestId = ++conversationRequestRef.current;
    if (append) setOlderConversationsLoading(true);
    else if (!cursor) setLoading(true);
    setConversationError('');

    try {
      const { data, error } = await supabase.rpc('list_my_conversations', {
        p_limit: CONVERSATION_PAGE_SIZE,
        ...(cursor && {
          p_before_created_at: cursor.createdAt,
          p_before_id: cursor.id,
        }),
      });
      if (requestId !== conversationRequestRef.current) return;
      if (error || !data) throw error ?? new Error('Conversation list could not be loaded');

      const rows = data as ConversationRpcRow[];
      const nextPage = rows.map(conversationFromRow);
      setConversations((previous) => {
        const merged = new Map(previous.map((conversation) => [conversation.otherUser.id, conversation]));
        for (const conversation of nextPage) merged.set(conversation.otherUser.id, conversation);
        return [...merged.values()].sort((first, second) =>
          Date.parse(second.lastMessage?.created_at ?? '') - Date.parse(first.lastMessage?.created_at ?? '')
        );
      });
      setHasMoreConversations(rows.length === CONVERSATION_PAGE_SIZE);
    } catch (error) {
      if (requestId !== conversationRequestRef.current) return;
      console.error('Conversation list could not be loaded:', error);
      setConversationError(translate(getStoredLanguage(), 'conversationLoadError'));
    } finally {
      if (requestId === conversationRequestRef.current) {
        if (append) setOlderConversationsLoading(false);
        if (!cursor) setLoading(false);
      }
    }
  }, [user]);

  const refreshConversationHead = useCallback(async () => {
    if (!user) return;
    const { data, error } = await supabase.rpc('list_my_conversations', {
      p_limit: CONVERSATION_PAGE_SIZE,
    });
    if (error || !data) {
      console.error('Conversation list refresh failed:', error);
      return;
    }
    const head = (data as ConversationRpcRow[]).map(conversationFromRow);
    setConversations((previous) => {
      const merged = new Map(previous.map((conversation) => [conversation.otherUser.id, conversation]));
      for (const conversation of head) merged.set(conversation.otherUser.id, conversation);
      return [...merged.values()].sort((first, second) =>
        Date.parse(second.lastMessage?.created_at ?? '') - Date.parse(first.lastMessage?.created_at ?? '')
      );
    });
    setHasMoreConversations((data as ConversationRpcRow[]).length === CONVERSATION_PAGE_SIZE);
  }, [user]);

  useEffect(() => {
    if (!user) {
      setConversations([]);
      setHasMoreConversations(false);
      setLoading(false);
      return;
    }
    setConversations([]);
    setHasMoreConversations(false);
    void loadConversationPage();
    return () => { conversationRequestRef.current += 1; };
  }, [loadConversationPage, user]);

  // Load active user profile when param changes
  useEffect(() => {
    if (!activeUserId) {
      setActiveUser(null);
      return;
    }
    supabase
      .from('profiles')
      .select('id, username, full_name, avatar_url, bio, created_at, cover_url, display_id')
      .eq('id', activeUserId)
      .maybeSingle()
      .then(({ data }) => setActiveUser(data as Profile | null));
  }, [activeUserId]);

  // Load messages for active conversation
  const loadMessages = useCallback(async () => {
    if (!user || !activeUserId) return;
    const requestId = ++messageRequestRef.current;
    const threadKey = `${user.id}:${activeUserId}`;
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .or(`and(sender_id.eq.${user.id},receiver_id.eq.${activeUserId}),and(sender_id.eq.${activeUserId},receiver_id.eq.${user.id})`)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(MESSAGE_PAGE_SIZE);

    if (requestId !== messageRequestRef.current || activeThreadRef.current !== threadKey) return;

    if (error || !data) {
      console.error('Conversation messages could not be loaded:', error);
      setMessageError(t('messageLoadError'));
      return;
    }

    setMessageError('');
    const newestPage = mergeMessages([...(data as Message[])].reverse());
    setMessages((previous) => mergeMessages(previous, newestPage));
    setHasOlderMessages(data.length === MESSAGE_PAGE_SIZE);

    const unread = newestPage.filter(
      (message) => message.receiver_id === user.id && !message.read_at
    );
    if (unread.length && document.visibilityState === 'visible') {
      await markMessagesRead(unread.map((message) => message.id));
    }
  }, [user, activeUserId, markMessagesRead]);

  useEffect(() => {
    if (!user || !activeUserId) {
      setMessages([]);
      setHasOlderMessages(false);
      setMessageLoading(false);
      return;
    }
    setMessages([]);
    setHasOlderMessages(false);
    setMessageError('');
    setMessageLoading(true);
    void loadMessages().finally(() => {
      if (activeThreadRef.current === `${user.id}:${activeUserId}`) setMessageLoading(false);
    });
    return () => { messageRequestRef.current += 1; };
  }, [loadMessages, user, activeUserId]);

  const loadOlderMessages = async () => {
    if (!user || !activeUserId || olderMessagesLoading || !hasOlderMessages || messages.length === 0) return;
    const oldest = messages[0];
    const threadKey = `${user.id}:${activeUserId}`;
    setOlderMessagesLoading(true);
    try {
      const { data, error } = await supabase
        .from('messages')
        .select('*')
        .or(`and(sender_id.eq.${user.id},receiver_id.eq.${activeUserId}),and(sender_id.eq.${activeUserId},receiver_id.eq.${user.id})`)
        .or(`created_at.lt.${oldest.created_at},and(created_at.eq.${oldest.created_at},id.lt.${oldest.id})`)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MESSAGE_PAGE_SIZE);
      if (activeThreadRef.current !== threadKey) return;
      if (error || !data) throw error ?? new Error('Message history could not be loaded');
      const olderPage = mergeMessages([...(data as Message[])].reverse());
      setMessages((previous) => mergeMessages(olderPage, previous));
      setHasOlderMessages(data.length === MESSAGE_PAGE_SIZE);
    } catch (error) {
      console.error('Older conversation messages could not be loaded:', error);
      setMessageError(t('messageLoadError'));
    } finally {
      if (activeThreadRef.current === threadKey) setOlderMessagesLoading(false);
    }
  };

  // Realtime subscription
  useEffect(() => {
    if (!user || !activeUserId) return;

    const channel = supabase
      .channel(`chat-${user.id}-${activeUserId}-${Date.now()}`, { config: { private: true } })
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
        },
        (payload) => {
          const newMsg = payload.new as Message;
          const isRelevant =
            (newMsg.sender_id === user.id && newMsg.receiver_id === activeUserId) ||
            (newMsg.sender_id === activeUserId && newMsg.receiver_id === user.id);
          if (!isRelevant) return;

          setMessages((prev) => mergeMessages(prev, [newMsg]));

          if (newMsg.receiver_id === user.id && document.visibilityState === 'visible') {
            void markMessagesRead([newMsg.id]);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, activeUserId, markMessagesRead]);

  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`chat-${user.id}-${user.id}-${Date.now()}`, { config: { private: true } })
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `receiver_id=eq.${user.id}`,
        },
        () => { void refreshConversationHead(); }
      )
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [user, refreshConversationHead]);

  // Auto-scroll
  useEffect(() => {
    const lastMessage = messages[messages.length - 1];
    if (lastMessage && lastMessage.id !== lastVisibleMessageIdRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
    lastVisibleMessageIdRef.current = lastMessage?.id ?? null;
  }, [messages]);

  useEffect(() => {
    if (!isRecording) return;
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - recordingStartedAtRef.current;
      setRecordingSeconds(Math.floor(elapsed / 1000));
      if (elapsed >= MAX_VOICE_NOTE_DURATION_MS && recorderRef.current?.state === 'recording') {
        recorderRef.current.stop();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => () => {
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    microphoneRef.current?.getTracks().forEach((track) => track.stop());
    void audioContextRef.current?.close();
  }, []);

  const sendVoiceNote = async (blob: Blob, durationMs: number) => {
    if (!user || !activeUserId || !blob.size) return;
    if (durationMs < 1_000 || durationMs > MAX_VOICE_NOTE_DURATION_MS || blob.size > 5 * 1024 * 1024) {
      throw new Error('Voice note is outside the supported duration or size limits.');
    }
    const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    const path = `${user.id}/${activeUserId}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage.from('voice-notes').upload(path, blob, {
      contentType: blob.type.split(';')[0] || 'audio/webm',
      cacheControl: '3600',
      upsert: false,
    });
    if (uploadError) throw uploadError;

    const { data, error } = await supabase.from('messages').insert({
      sender_id: user.id,
      receiver_id: activeUserId,
      content: '',
      message_type: 'audio',
      audio_url: path,
      audio_duration_ms: durationMs,
    }).select().single();
    if (error) {
      await supabase.storage.from('voice-notes').remove([path]);
      throw error;
    }
    setMessages((previous) => mergeMessages(previous, [data as Message]));
    void refreshConversationHead();
    void refreshUnread();
  };

  const startVoiceRecording = async () => {
    if (!user || !activeUserId || isRecording || sending) return;
    setVoiceError(null);
    if (!window.isSecureContext && window.location.hostname !== 'localhost') {
      setVoiceError('microphoneSecureContext');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceError('microphoneUnavailable');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setVoiceError('microphoneUnavailable');
      return;
    }
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      microphoneRef.current = microphone;
      let recordingStream = microphone;

      if (audioFilter !== 'natural') {
        const context = new AudioContext();
        audioContextRef.current = context;
        const source = context.createMediaStreamSource(microphone);
        const filter = context.createBiquadFilter();
        filter.type = audioFilter === 'warm' ? 'lowshelf' : 'highshelf';
        filter.frequency.value = audioFilter === 'warm' ? 240 : 2600;
        filter.gain.value = audioFilter === 'warm' ? 5 : 3;
        const destination = context.createMediaStreamDestination();
        source.connect(filter);
        filter.connect(destination);
        recordingStream = destination.stream;
      }

      const supportedMimeType = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ].find((mimeType) => MediaRecorder.isTypeSupported(mimeType));
      const recorder = supportedMimeType
        ? new MediaRecorder(recordingStream, { mimeType: supportedMimeType })
        : new MediaRecorder(recordingStream);
      recorderRef.current = recorder;
      audioChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const duration = Date.now() - recordingStartedAtRef.current;
        const voiceBlob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setIsRecording(false);
        microphoneRef.current?.getTracks().forEach((track) => track.stop());
        microphoneRef.current = null;
        void audioContextRef.current?.close();
        audioContextRef.current = null;
        setSending(true);
        void sendVoiceNote(voiceBlob, duration)
          .catch((error: unknown) => {
            console.error('Voice note send failed:', error);
            setVoiceError(voiceErrorKey(error));
          })
          .finally(() => setSending(false));
      };
      recordingStartedAtRef.current = Date.now();
      setRecordingSeconds(0);
      recorder.start(250);
      setIsRecording(true);
    } catch (error) {
      microphoneRef.current?.getTracks().forEach((track) => track.stop());
      setVoiceError(voiceErrorKey(error));
    }
  };

  const stopVoiceRecording = () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  const handleSend = async () => {
    if (!newMessage.trim() || !user || !activeUserId) return;
    setSending(true);
    setMessageError('');
    const content = newMessage.trim();
    setNewMessage('');

    try {
      const { data, error } = await supabase
        .from('messages')
        .insert({ sender_id: user.id, receiver_id: activeUserId, content })
        .select()
        .single();
      if (error || !data) throw error ?? new Error('Message was not saved');
      setMessages((prev) => mergeMessages(prev, [data as Message]));
      void refreshConversationHead();
    } catch {
      setNewMessage(content);
      setMessageError('تعذر إرسال الرسالة. تحقق من الاتصال وحاول مرة أخرى.');
    } finally {
      setSending(false);
    }
  };

  const displayName = (p: Profile) => p.full_name || p.username;

  return (
    <div className="ds-chat-shell ds-page-shell mt-3 overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-lg)] sm:mt-4">
      <div className="flex h-full min-w-0">
        <aside className={`flex w-full shrink-0 flex-col border-l border-white/[0.08] bg-[var(--surface)] md:w-[260px] xl:w-[286px] ${activeUserId ? 'hidden md:flex' : 'flex'}`}>
          <header className="border-b border-white/[0.08] px-4 pb-4 pt-5">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="font-mono text-[9px] font-semibold text-[var(--accent)]">{t('directMessages')}</p>
                <h1 className="mt-1 text-xl font-bold tracking-tight">المحادثات</h1>
              </div>
              <button
                type="button"
                onClick={() => navigate('/search', { state: { messengerReturnTo } })}
                aria-label="إضافة مستخدم"
                title="إضافة مستخدم"
                className="grid h-9 w-9 place-items-center rounded-lg border border-white/10 bg-white/[0.035] text-[var(--accent)] transition hover:bg-[var(--accent)]/10"
              >
                <UserRoundPlus className="h-[18px] w-[18px]" />
              </button>
            </div>
            <label className="relative block">
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/35" />
              <input
                type="search"
                value={conversationSearch}
                onChange={(event) => setConversationSearch(event.target.value)}
                placeholder="قلب على محادثة"
                className="h-11 w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-black/20 ps-9 pe-3 text-sm text-white outline-none placeholder:text-white/35 transition focus:border-[var(--accent)]/45 focus:ring-2 focus:ring-[var(--accent)]/15"
              />
            </label>
            <div className="mt-3 grid grid-cols-4 gap-1" role="group" aria-label="تصفية المحادثات">
              {([
                ['all', 'All'],
                ['favorites', 'Favorites'],
                ['unread', 'Unread'],
                ['blocked', 'Blocked'],
              ] as const).map(([filter, label]) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={inboxFilter === filter}
                  onClick={() => setInboxFilter(filter)}
                  className={`min-h-8 rounded-lg px-1 text-[9px] font-semibold transition sm:text-[10px] ${
                    inboxFilter === filter
                      ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                      : 'text-white/45 hover:bg-white/[0.05] hover:text-white/80'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>

          <div className="flex items-center justify-between px-4 pb-2 pt-4">
            <h2 className="text-[10px] font-bold text-white/40">{inboxFilter === 'blocked' ? 'الحسابات المحظورة' : 'آخر المحادثات'}</h2>
            <span className="font-mono text-[9px] text-white/25">{(inboxFilter === 'blocked' ? filteredBlockedPeople.length : filteredConversations.length).toString().padStart(2, '0')}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {inboxMetadataError && <p role="alert" className="mx-2 mb-2 rounded-lg border border-[var(--error)]/20 bg-[var(--error)]/[0.05] px-3 py-2 text-[10px] leading-5 text-[var(--error)]">{inboxMetadataError}</p>}
            {inboxFilter === 'blocked' ? (
              filteredBlockedPeople.length === 0 ? (
                <div className="px-4 py-10 text-center">
                  <p className="text-xs leading-5 text-white/45">{conversationSearch ? 'لا توجد حسابات محظورة مطابقة.' : 'لا توجد حسابات محظورة.'}</p>
                  <button type="button" onClick={() => navigate('/settings')} className="mt-3 border-b border-[var(--accent)]/60 pb-1 text-xs font-semibold text-[var(--accent)]">إدارة الخصوصية</button>
                </div>
              ) : filteredBlockedPeople.map((person) => (
                <div key={person.id} className="mb-1 flex min-h-[64px] items-center gap-3 rounded-xl px-3 py-2">
                  <AnimatedAvatar src={person.avatar_url} name={displayName(person)} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold text-white/80">{displayName(person)}</span>
                    <span className="block truncate text-[10px] text-white/40">@{person.username}</span>
                  </span>
                  <button type="button" onClick={() => void unblockUser(person.id)} className="rounded-lg border border-white/10 px-2 py-1.5 text-[10px] text-white/65 transition hover:border-[var(--accent)]/35 hover:text-[var(--accent)]">إلغاء الحظر</button>
                </div>
              ))
            ) : loading ? (
              <div className="flex items-center justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" /></div>
            ) : conversationError ? (
              <p role="alert" className="px-4 py-10 text-center text-xs leading-6 text-[var(--error)]">{conversationError}</p>
            ) : filteredConversations.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <MessageCircle className="mx-auto mb-3 h-7 w-7 text-white/20" />
                <p className="text-xs leading-5 text-white/45">
                  {conversationSearch
                    ? 'ما لقينا حتى محادثة بهاد الاسم.'
                    : inboxFilter === 'favorites'
                      ? 'ما عندك حتى محادثة مفضلة.'
                      : inboxFilter === 'unread'
                        ? 'ما عندك حتى رسالة غير مقروءة.'
                        : 'مازال ما عندك محادثات. قلب على شخص وبدا أول حديث.'}
                </p>
                {inboxFilter === 'all' && <button type="button" onClick={() => navigate('/search', { state: { messengerReturnTo } })} className="mt-4 border-b border-[var(--accent)]/60 pb-1 text-xs font-semibold text-[var(--accent)]">البحث عن أشخاص</button>}
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const isActive = activeUserId === conv.otherUser.id;
                const isFavorite = favoriteIds.has(conv.otherUser.id);
                return (
                  <div
                    key={conv.otherUser.id}
                    className={`mb-1 flex min-h-[68px] items-center rounded-xl border-r-2 transition ${
                      isActive ? 'border-[var(--accent)] bg-[var(--accent)]/[0.07]' : 'border-transparent hover:bg-white/[0.035]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => navigate(`/chat/${conv.otherUser.id}`, { state: { messengerReturnTo } })}
                      className="flex min-w-0 flex-1 items-center gap-3 px-3 py-3 text-right"
                    >
                      <span className="relative shrink-0"><AnimatedAvatar src={conv.otherUser.avatar_url} name={displayName(conv.otherUser)} size="md" /><span className="absolute bottom-0 start-0 h-2.5 w-2.5 rounded-full border-2 border-[var(--surface)] bg-[var(--success)]" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className={`truncate text-xs font-semibold ${isActive ? 'text-white' : 'text-white/80'}`}>{displayName(conv.otherUser)}</span>
                          {conv.lastMessage && <time className="shrink-0 text-[9px] text-white/35">{formatTime(conv.lastMessage.created_at)}</time>}
                        </span>
                        <span className="mt-1 block truncate text-[10px] text-white/40">
                          {conv.lastMessage?.sender_id === user?.id ? 'أنت: ' : ''}
                          {conv.lastMessage?.message_type === 'audio' ? 'رسالة صوتية' : conv.lastMessage?.content || 'ابدأ محادثة'}
                        </span>
                      </span>
                      {conv.unreadCount > 0 && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-[var(--accent-foreground)]">{conv.unreadCount}</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleFavorite(conv.otherUser.id)}
                      aria-label={isFavorite ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
                      aria-pressed={isFavorite}
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-amber-300/70 transition hover:bg-white/[0.06] hover:text-amber-300"
                    >
                      <Star className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} />
                    </button>
                  </div>
                );
              })
            )}
            {hasMoreConversations && (
              <button
                type="button"
                disabled={olderConversationsLoading}
                onClick={() => {
                  const lastConversation = conversations[conversations.length - 1];
                  const lastMessage = lastConversation?.lastMessage;
                  if (lastMessage) {
                    void loadConversationPage({ createdAt: lastMessage.created_at, id: lastMessage.id }, true);
                  }
                }}
                className="mx-auto mt-2 flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/10 px-4 text-[11px] text-white/60 transition hover:bg-white/[0.05] disabled:opacity-50"
              >
                {olderConversationsLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                تحميل محادثات أقدم
              </button>
            )}
          </div>
          <footer className="border-t border-white/[0.08] px-4 py-3 text-[9px] text-white/30">
            <span className="font-mono">{t('privateConversation')}</span><span className="float-end text-[var(--success)]">● متصل</span>
          </footer>
        </aside>

        <section className={`min-w-0 flex-1 flex-col bg-[var(--bg)] ${activeUserId ? 'flex' : 'hidden md:flex'}`}>
          {activeUser ? (
            <>
              <header className="flex min-h-[68px] items-center gap-3 border-b border-white/[0.08] px-3 sm:px-5">
                <button type="button" onClick={() => navigate('/chat')} aria-label="العودة للمحادثات" className="grid h-9 w-9 shrink-0 place-items-center rounded-[var(--radius-control)] text-white/55 transition hover:bg-white/[0.06] hover:text-white md:hidden"><ArrowLeft className="h-5 w-5" /></button>
                <button type="button" onClick={() => navigate(`/profile/${activeUser.id}`)} className="shrink-0"><AnimatedAvatar src={activeUser.avatar_url} name={displayName(activeUser)} size="sm" /></button>
                <button type="button" onClick={() => navigate(`/profile/${activeUser.id}`)} className="min-w-0 flex-1 text-right">
                  <span className="block truncate text-sm font-bold text-white">{displayName(activeUser)}</span>
                  <span className="mt-0.5 block truncate text-[10px] text-[var(--accent)]/75"><Handle username={activeUser.username} /> <span className="text-white/30">· مباشر</span></span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" onClick={() => void directCall.startCall('audio')} disabled={!directCall.channelReady || directCall.status !== 'idle'} aria-label="بدء مكالمة صوتية" title="مكالمة صوتية" className="grid h-9 w-9 place-items-center rounded-[var(--radius-control)] text-[var(--accent)] transition hover:bg-[var(--accent)]/10 disabled:opacity-40"><PhoneCall className="h-[17px] w-[17px]" /></button>
                  <button type="button" onClick={() => void directCall.startCall('video')} disabled={!directCall.channelReady || directCall.status !== 'idle'} aria-label="بدء مكالمة فيديو" title="مكالمة فيديو" className="grid h-9 w-9 place-items-center rounded-[var(--radius-control)] text-[var(--accent)] transition hover:bg-[var(--accent)]/10 disabled:opacity-40"><Video className="h-[18px] w-[18px]" /></button>
                </div>
              </header>

              {directCall.error && <p role="alert" className="border-b border-[var(--error)]/15 bg-[var(--error)]/[0.05] px-4 py-2 text-xs text-[var(--error)]">{directCall.error}</p>}

              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-6" style={{ backgroundImage: 'radial-gradient(rgba(255,255,255,0.035) 0.7px, transparent 0.7px)', backgroundSize: '18px 18px' }}>
                {messageLoading && messages.length === 0 ? (
                  <div className="flex h-full min-h-64 items-center justify-center gap-2 text-xs text-white/55" role="status"><Loader2 className="h-4 w-4 animate-spin" /> جارٍ تحميل الرسائل…</div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full min-h-64 flex-col items-center justify-center text-center">
                    <span className="mb-4 rounded-full border border-[var(--accent)]/20 bg-[var(--accent)]/[0.06] p-1"><AnimatedAvatar src={activeUser.avatar_url} name={displayName(activeUser)} size="xl" /></span>
                    <p className="font-serif text-lg font-bold text-white">{displayName(activeUser)}</p>
                    <p className="mt-2 max-w-xs text-xs leading-5 text-white/45">بداية إشارة جديدة. كتب رسالة أو بدا مكالمة فيديو مباشرة.</p>
                    <button type="button" onClick={() => void directCall.startCall()} disabled={!directCall.channelReady} className="mt-5 inline-flex items-center gap-2 border border-[var(--accent)]/25 px-3 py-2 text-xs font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)]/10 disabled:opacity-40"><Video className="h-4 w-4" /> مكالمة فيديو</button>
                  </div>
                ) : (
                  <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-end gap-3">
                    {hasOlderMessages && (
                      <button type="button" onClick={() => void loadOlderMessages()} disabled={olderMessagesLoading} className="mx-auto inline-flex items-center gap-2 rounded-full border border-white/10 px-3 py-2 text-[11px] text-white/60 transition hover:bg-white/[0.05] disabled:opacity-50">
                        {olderMessagesLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                        تحميل رسائل أقدم
                      </button>
                    )}
                    <div className="mb-2 flex items-center gap-3 py-3">
                      <span className="h-px flex-1 bg-white/[0.08]" /><span className="font-mono text-[9px] text-white/30">بداية الإشارة</span><span className="h-px flex-1 bg-white/[0.08]" />
                    </div>
                    {messages.map((msg, index) => {
                      const isMine = msg.sender_id === user?.id;
                      const prevMessage = messages[index - 1];
                      const showAvatar = !isMine && (!prevMessage || prevMessage.sender_id !== msg.sender_id);
                      return (
                        <div key={msg.id} className={`flex items-end gap-2 ${isMine ? 'justify-start' : 'justify-end'} animate-slide-up`}>
                          {!isMine && <div className="w-7 shrink-0">{showAvatar && <AnimatedAvatar src={activeUser.avatar_url} name={displayName(activeUser)} size="xs" />}</div>}
                          <div className={`max-w-[min(78%,560px)] px-4 py-2.5 text-sm leading-6 ${isMine ? 'rounded-[14px_14px_4px_14px] border border-[var(--accent)]/15 bg-[var(--accent)]/[0.09] text-white' : 'rounded-[14px_14px_14px_4px] border border-white/[0.08] bg-white/[0.045] text-white/90'}`}>
                            {msg.message_type === 'audio' && msg.audio_url ? <VoiceNotePlayer path={msg.audio_url} durationMs={msg.audio_duration_ms ?? 0} /> : <p className="whitespace-pre-wrap break-words">{msg.content}</p>}
                            <time className={`mt-1 block text-[9px] ${isMine ? 'text-[var(--accent)]/55' : 'text-white/35'}`}>{formatTime(msg.created_at)}</time>
                          </div>
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              <div className="border-t border-white/[0.08] bg-[var(--surface)] px-3 py-3 sm:px-5">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-[10px] text-white/45">
                    <AudioLines className="h-3.5 w-3.5 text-[var(--accent)]" /> فلتر الصوت
                    <select value={audioFilter} onChange={(event) => setAudioFilter(event.target.value as typeof audioFilter)} disabled={isRecording} className="rounded border border-white/10 bg-[var(--surface-2)] px-2 py-1 text-[10px] text-white/75 outline-none disabled:opacity-40">
                      <option value="natural">طبيعي</option><option value="warm">دافئ</option><option value="bright">واضح</option>
                    </select>
                  </label>
                  <button type="button" onClick={isRecording ? stopVoiceRecording : () => void startVoiceRecording()} disabled={sending || !activeUserId} className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[10px] font-semibold transition disabled:opacity-40 ${isRecording ? 'bg-accent-soft text-accent' : 'text-[var(--accent)] hover:bg-white/[0.05]'}`}>
                    <span className="relative grid h-3.5 w-3.5 shrink-0 place-items-center" aria-hidden="true">
                      <Mic className={`absolute h-3.5 w-3.5 transition-opacity ${isRecording ? 'opacity-0' : 'opacity-100'}`} />
                      <span className={`absolute h-2 w-2 rounded-[1px] bg-current transition-opacity ${isRecording ? 'opacity-100' : 'opacity-0'}`} />
                    </span>
                    {isRecording ? `إيقاف ${recordingSeconds}s` : sending ? 'جارٍ الإرسال...' : 'رسالة صوتية'}
                  </button>
                  {voiceError && <p role="alert" className="w-full text-[10px] text-[var(--error)]">{t(voiceError)}</p>}
                </div>
                <div className="flex items-end gap-2 rounded-[var(--radius-control)] border border-white/[0.1] bg-white/[0.035] p-1.5 focus-within:border-[var(--accent)]/35">
                  <textarea
                    value={newMessage}
                    onChange={(event) => { setNewMessage(event.target.value); setMessageError(''); }}
                    onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void handleSend(); } }}
                    placeholder={`راسل ${activeUser.username}...`}
                    rows={1}
                    className="max-h-28 min-h-10 flex-1 resize-y bg-transparent px-3 py-2.5 text-sm text-white outline-none placeholder:text-white/30"
                  />
                  <button type="button" onClick={() => void handleSend()} disabled={!newMessage.trim() || sending} aria-label="إرسال الرسالة" className="grid h-10 w-10 shrink-0 place-items-center rounded bg-[var(--accent)] text-[var(--accent-foreground)] transition hover:brightness-110 disabled:opacity-35"><Send className="h-[17px] w-[17px]" /></button>
                </div>
                {messageError && <p role="alert" className="mt-2 text-xs text-[var(--error)]">{messageError}</p>}
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <div className="relative mb-5 grid h-20 w-20 place-items-center border border-[var(--accent)]/20 bg-[var(--accent)]/[0.055] text-[var(--accent)]"><MessageCircle className="h-8 w-8" /><span className="absolute -left-1 -top-1 h-3 w-3 border-2 border-[var(--bg)] bg-[var(--success)]" /></div>
              <p className="mb-2 font-mono text-[9px] text-[var(--accent)]">{t('waitingSignal')}</p>
              <h2 className="text-2xl font-bold tracking-tight">مساحتك، على ترددك</h2>
              <p className="mt-3 max-w-sm text-xs leading-6 text-white/45">اختار محادثة من اللائحة، أو قلب على شخص وابدأ حديث خاص بالصوت والصورة.</p>
              {myProfile && <p className="mt-6 border-t border-white/[0.08] pt-4 text-[10px] text-white/30">متصل باسم <Handle username={myProfile.username} /></p>}
            </div>
          )}
        </section>

        {activeUser && (
          <aside className="hidden w-[220px] shrink-0 flex-col border-r border-white/[0.08] bg-[var(--surface)] xl:flex">
            <div className="border-b border-white/[0.08] px-4 py-5">
              <p className="font-mono text-[9px] text-white/35">{t('signalProfile')}</p>
              <button type="button" onClick={() => navigate(`/profile/${activeUser.id}`)} className="mt-5 flex w-full flex-col items-center text-center"><span className="rounded-full border border-[var(--accent)]/20 p-1"><AnimatedAvatar src={activeUser.avatar_url} name={displayName(activeUser)} size="xl" /></span><span className="mt-3 max-w-full truncate text-sm font-bold text-white">{displayName(activeUser)}</span><span className="mt-1 max-w-full truncate text-[10px] text-white/40"><Handle username={activeUser.username} /></span></button>
            </div>
            <div className="px-4 py-5">
              <p className="mb-3 text-[9px] font-bold text-white/40">الاتصال</p>
              <div className="flex items-center gap-2 text-[10px] text-white/65"><span className="h-2 w-2 rounded-full bg-[var(--success)]" /> متاح للمحادثة</div>
              <button type="button" onClick={() => void directCall.startCall()} disabled={!directCall.channelReady || directCall.status !== 'idle'} className="mt-4 flex w-full items-center justify-center gap-2 border border-[var(--accent)]/20 py-2.5 text-[10px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)]/[0.08] disabled:opacity-40"><Video className="h-3.5 w-3.5" /> بدء مكالمة فيديو</button>
            </div>
            <div className="mt-auto border-t border-white/[0.08] px-4 py-3 font-mono text-[8px] text-white/25">{t('privateConversation')}</div>
          </aside>
        )}
      </div>

      {activeUser && directCall.status !== 'idle' && (
        <DirectCallOverlay
          name={displayName(activeUser)}
          status={directCall.status}
          callType={directCall.callType}
          localStream={directCall.localStream}
          remoteStream={directCall.remoteStream}
          error={directCall.error}
          turnWarning={directCall.turnWarning}
          microphoneEnabled={directCall.microphoneEnabled}
          cameraEnabled={directCall.cameraEnabled}
          onAccept={() => void directCall.acceptCall()}
          onDecline={directCall.declineCall}
          onEnd={directCall.endCall}
          onToggleMicrophone={directCall.toggleMicrophone}
          onToggleCamera={directCall.toggleCamera}
        />
      )}
    </div>
  );
}

function DirectCallOverlay({
  name,
  status,
  callType,
  localStream,
  remoteStream,
  error,
  turnWarning,
  microphoneEnabled,
  cameraEnabled,
  onAccept,
  onDecline,
  onEnd,
  onToggleMicrophone,
  onToggleCamera,
}: {
  name: string;
  status: 'incoming' | 'calling' | 'connecting' | 'connected';
  callType: 'audio' | 'video';
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  error: string;
  turnWarning: string;
  microphoneEnabled: boolean;
  cameraEnabled: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onToggleMicrophone: () => void;
  onToggleCamera: () => void;
}) {
  useModalScrollLock(true);
  const t = (key: TranslationKey) => translate(getStoredLanguage(), key);
  const statusLabel = status === 'incoming' ? `مكالمة ${callType === 'audio' ? 'صوتية' : 'فيديو'} واردة` : status === 'calling' ? 'كنعيطو...' : status === 'connected' ? 'المكالمة مباشرة' : 'كنربطو الاتصال...';

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center overflow-y-auto overscroll-contain bg-black/90 p-3 pb-[calc(.75rem+env(safe-area-inset-bottom))] backdrop-blur-md sm:p-6" dir={getStoredDirection()}>
      <section role="dialog" aria-modal="true" aria-label="مكالمة فيديو" className="flex max-h-[min(780px,95dvh)] w-full max-w-5xl flex-col overflow-hidden border border-white/[0.12] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
        <header className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3 sm:px-5">
          <div className="min-w-0"><p className="font-mono text-[9px] text-[var(--accent)]">{t('liveCall')}</p><h2 className="mt-1 truncate text-sm font-bold">{name}</h2></div>
          <span className="flex shrink-0 items-center gap-2 text-[10px] text-white/55"><span className={`h-2 w-2 rounded-full ${status === 'connected' ? 'bg-[var(--success)]' : 'animate-pulse bg-[var(--accent)]'}`} />{statusLabel}</span>
          <button type="button" onClick={onEnd} aria-label="إغلاق المكالمة" className="grid h-8 w-8 shrink-0 place-items-center text-white/40 transition hover:bg-white/[0.06] hover:text-white"><X className="h-4 w-4" /></button>
        </header>

        {callType === 'video' ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 overflow-y-auto p-2 sm:p-3 lg:grid-cols-2">
            <VideoTile stream={remoteStream} name={name} label="الطرف الآخر" />
            <VideoTile stream={localStream} name="أنت" label="كاميرتك" muted={!cameraEnabled} mirror />
          </div>
        ) : <AudioCallPanel stream={remoteStream} name={name} />}

        {turnWarning && <p role="status" className="px-4 pb-2 text-center text-[10px] text-amber-300">{turnWarning}</p>}
        {error && <p role="alert" className="px-4 pb-2 text-center text-xs text-[var(--error)]">{error}</p>}
        <footer className="flex min-h-[68px] items-center justify-center gap-3 border-t border-white/[0.08] px-4 py-3">
          {status === 'incoming' ? (
            <>
              <button type="button" onClick={onDecline} className="inline-flex items-center gap-2 bg-[var(--error)]/15 px-4 py-2.5 text-xs font-bold text-[var(--error)] transition hover:bg-[var(--error)]/25"><PhoneOff className="h-4 w-4" /> رفض</button>
              <button type="button" onClick={onAccept} className="inline-flex items-center gap-2 bg-[var(--success)] px-4 py-2.5 text-xs font-bold text-[var(--accent-foreground)] transition hover:brightness-110"><PhoneIncoming className="h-4 w-4" /> قبول المكالمة</button>
            </>
          ) : (
            <>
              <button type="button" onClick={onToggleMicrophone} aria-label={microphoneEnabled ? 'كتم الميكروفون' : 'تشغيل الميكروفون'} className={`grid h-10 w-10 place-items-center border transition ${microphoneEnabled ? 'border-white/10 bg-white/[0.05] text-white' : 'border-white/10 bg-white/[0.08] text-white/65'}`}>{microphoneEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}</button>
              {callType === 'video' && <button type="button" onClick={onToggleCamera} aria-label={cameraEnabled ? 'إيقاف الكاميرا' : 'تشغيل الكاميرا'} className={`grid h-10 w-10 place-items-center border transition ${cameraEnabled ? 'border-white/10 bg-white/[0.05] text-white' : 'border-white/10 bg-white/[0.08] text-white/65'}`}>{cameraEnabled ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}</button>}
              <button type="button" onClick={onEnd} aria-label="إنهاء المكالمة" className="grid h-10 w-12 place-items-center bg-[var(--error)] text-white transition hover:brightness-110"><PhoneOff className="h-4 w-4" /></button>
            </>
          )}
        </footer>
      </section>
    </div>,
    document.body
  );
}

function AudioCallPanel({ stream, name }: { stream: MediaStream | null; name: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.srcObject = stream;
    if (stream) void audio.play().catch((error: unknown) => console.error('Remote call audio could not start:', error));
    return () => { audio.srcObject = null; };
  }, [stream]);

  return (
    <div className="relative grid min-h-[300px] flex-1 place-items-center bg-[var(--surface-2)] p-6">
      <audio ref={audioRef} autoPlay playsInline />
      <div className="text-center">
        <span className="mx-auto grid h-24 w-24 place-items-center rounded-full border border-[var(--accent)]/25 bg-[var(--accent)]/10 text-3xl font-bold text-[var(--accent)]">{name.slice(0, 1).toUpperCase()}</span>
        <p className="mt-4 text-base font-semibold text-white/85">{name}</p>
        <p className="mt-2 text-xs text-white/45">مكالمة صوتية مباشرة</p>
      </div>
    </div>
  );
}

function VideoTile({ stream, name, label, muted = false, mirror = false }: { stream: MediaStream | null; name: string; label: string; muted?: boolean; mirror?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
    return () => { video.srcObject = null; };
  }, [stream]);

  return (
    <div className="relative min-h-[220px] overflow-hidden border border-white/[0.08] bg-[var(--surface-2)] sm:min-h-[300px]">
      {stream ? (
        <video ref={videoRef} autoPlay playsInline muted={muted || mirror} className={`h-full min-h-[220px] w-full object-cover sm:min-h-[300px] ${mirror ? '-scale-x-100' : ''}`} />
      ) : (
        <div className="grid h-full min-h-[220px] place-items-center sm:min-h-[300px]">
          <div className="text-center"><span className="mx-auto grid h-16 w-16 place-items-center rounded-full border border-[var(--accent)]/15 bg-[var(--accent)]/[0.06] text-xl font-bold text-[var(--accent)]">{name.slice(0, 1).toUpperCase()}</span><p className="mt-3 text-xs font-semibold text-white/75">{name}</p><p className="mt-1 text-[10px] text-white/35">{label === 'كاميرتك' ? 'بانتظار تشغيل الكاميرا' : 'بانتظار الطرف الآخر'}</p></div>
        </div>
      )}
      <span className="absolute bottom-3 right-3 bg-black/55 px-2.5 py-1.5 text-[10px] text-white/85 backdrop-blur-sm">{label}</span>
    </div>
  );
}

function VoiceNotePlayer({ path, durationMs }: { path: string; durationMs: number }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void supabase.storage.from('voice-notes').createSignedUrl(path, 60 * 60)
      .then(({ data, error: signingError }) => {
        if (!active) return;
        if (signingError || !data?.signedUrl) setError(true);
        else setUrl(data.signedUrl);
      })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [path]);

  if (error) return <p className="text-xs text-white/60">{translate(getStoredLanguage(), 'voicePlaybackError')}</p>;
  return (
    <div className="min-w-[220px] space-y-1">
      {url ? <audio src={url} controls preload="none" className="h-9 w-full" /> : <span className="text-xs text-white/50">{translate(getStoredLanguage(), 'voiceLoading')}</span>}
      {durationMs > 0 && <span className="block text-[9px] text-white/45">{Math.round(durationMs / 1000)} ثانية</span>}
    </div>
  );
}
