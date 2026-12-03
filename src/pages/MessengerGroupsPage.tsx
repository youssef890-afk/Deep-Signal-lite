import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ImagePlus, Loader2, MessageCircle, Plus, Send, Users, X } from 'lucide-react';
import Avatar from '@/components/Avatar';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';

interface GroupRow {
  id: string;
  created_by: string;
  name: string;
  avatar_path: string | null;
  updated_at: string;
}

interface GroupMember {
  group_id: string;
  user_id: string;
  role: 'owner' | 'admin' | 'member';
  profile: { username: string; full_name: string | null; avatar_url: string | null } | null;
}

interface GroupMessage {
  id: string;
  group_id: string;
  sender_id: string;
  content: string;
  created_at: string;
}

interface Contact {
  id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
}

interface ConversationRow {
  partner_id: string;
  partner_username: string;
  partner_full_name: string | null;
  partner_avatar_url: string | null;
}

interface GroupNotification {
  group_id: string;
  read_at: string | null;
}

export default function MessengerGroupsPage() {
  const { user } = useAuth();
  const { groupId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as { messengerReturnTo?: unknown } | null;
  const messengerReturnTo = typeof routeState?.messengerReturnTo === 'string'
    && routeState.messengerReturnTo.startsWith('/')
    && !routeState.messengerReturnTo.startsWith('//')
    && !routeState.messengerReturnTo.startsWith('/chat')
    && !routeState.messengerReturnTo.startsWith('/messenger')
    ? routeState.messengerReturnTo
    : '/feed';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [unreadByGroup, setUnreadByGroup] = useState<Map<string, number>>(() => new Map());
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [messageText, setMessageText] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [selectedContacts, setSelectedContacts] = useState<Set<string>>(() => new Set());
  const [memberToAdd, setMemberToAdd] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');

  const activeGroup = groups.find((group) => group.id === groupId) ?? null;
  const myRole = members.find((member) => member.user_id === user?.id)?.role ?? 'member';
  const canManage = myRole === 'owner' || myRole === 'admin';
  const contactsNotInGroup = useMemo(
    () => contacts.filter((contact) => !members.some((member) => member.user_id === contact.id)),
    [contacts, members],
  );

  const loadGroups = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    const [groupsResult, notificationsResult] = await Promise.all([
      supabase.from('messenger_groups').select('id, created_by, name, avatar_path, updated_at').order('updated_at', { ascending: false }),
      supabase.from('messenger_group_notifications').select('group_id, read_at').eq('recipient_id', user.id).is('read_at', null),
    ]);
    if (groupsResult.error) {
      console.error('Messenger groups could not be loaded:', groupsResult.error);
      setError('تعذر تحميل المجموعات. تحقق من تحديث قاعدة البيانات والاتصال.');
      setGroups([]);
    } else {
      setGroups((groupsResult.data ?? []) as GroupRow[]);
    }
    if (notificationsResult.error) {
      console.error('Group notifications could not be loaded:', notificationsResult.error);
    } else {
      const unread = new Map<string, number>();
      for (const notification of (notificationsResult.data ?? []) as GroupNotification[]) {
        unread.set(notification.group_id, (unread.get(notification.group_id) ?? 0) + 1);
      }
      setUnreadByGroup(unread);
    }
    setLoading(false);
  }, [user]);

  const loadContacts = useCallback(async () => {
    if (!user) return;
    const { data, error: contactError } = await supabase.rpc('list_my_conversations', { p_limit: 100 });
    if (contactError) {
      console.error('Group member contacts could not be loaded:', contactError);
      setError('تعذر تحميل جهات الاتصال التي يمكن إضافتها.');
      return;
    }
    setContacts(((data ?? []) as ConversationRow[]).map((row) => ({
      id: row.partner_id,
      username: row.partner_username,
      full_name: row.partner_full_name,
      avatar_url: row.partner_avatar_url,
    })));
  }, [user]);

  const loadGroupDetails = useCallback(async (selectedGroupId: string) => {
    if (!user) return;
    setError('');
    const [memberResult, messageResult] = await Promise.all([
      supabase.from('messenger_group_members')
        .select('group_id, user_id, role')
        .eq('group_id', selectedGroupId)
        .order('joined_at', { ascending: true }),
      supabase.from('messenger_group_messages')
        .select('id, group_id, sender_id, content, created_at')
        .eq('group_id', selectedGroupId)
        .order('created_at', { ascending: true })
        .limit(200),
    ]);
    if (memberResult.error || messageResult.error) {
      console.error('Messenger group details could not be loaded:', memberResult.error ?? messageResult.error);
      setError('تعذر تحميل أعضاء المجموعة أو رسائلها.');
      return;
    }
    const memberRows = (memberResult.data ?? []) as Omit<GroupMember, 'profile'>[];
    const profileIds = [...new Set(memberRows.map((member) => member.user_id))];
    const { data: profiles, error: profileError } = profileIds.length
      ? await supabase.from('profiles').select('id, username, full_name, avatar_url').in('id', profileIds)
      : { data: [], error: null };
    if (profileError) {
      console.error('Group member profiles could not be loaded:', profileError);
      setError('تعذر تحميل ملفات أعضاء المجموعة.');
      return;
    }
    const profileMap = new Map((profiles ?? []).map((profile) => [profile.id, profile]));
    setMembers(memberRows.map((member) => ({
      ...member,
      profile: profileMap.get(member.user_id) ?? null,
    })));
    setMessages((messageResult.data ?? []) as GroupMessage[]);
    const { error: readError } = await supabase.from('messenger_group_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('recipient_id', user.id)
      .eq('group_id', selectedGroupId)
      .is('read_at', null);
    if (readError) console.error('Group notifications could not be marked as read:', readError);
    setUnreadByGroup((previous) => {
      const next = new Map(previous);
      next.delete(selectedGroupId);
      return next;
    });
    const selected = groups.find((group) => group.id === selectedGroupId);
    if (selected?.avatar_path) {
      const { data: signed, error: signedError } = await supabase.storage
        .from('messenger-media')
        .createSignedUrl(selected.avatar_path, 60 * 60);
      if (signedError) {
        console.error('Group avatar could not be loaded:', signedError);
        setAvatarUrl('');
      } else {
        setAvatarUrl(signed.signedUrl);
      }
    } else {
      setAvatarUrl('');
    }
  }, [groups, user]);

  useEffect(() => {
    void loadGroups();
    void loadContacts();
  }, [loadContacts, loadGroups]);

  useEffect(() => {
    if (!groupId || !groups.some((group) => group.id === groupId)) {
      setMembers([]);
      setMessages([]);
      return;
    }
    void loadGroupDetails(groupId);
  }, [groupId, groups, loadGroupDetails]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (!groupId) return;
    const channel = supabase
      .channel(`messenger-group:${groupId}`, { config: { private: true } })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'messenger_group_messages',
        filter: `group_id=eq.${groupId}`,
      }, (payload) => {
        const row = payload.new as GroupMessage;
        if (row.id) {
          setMessages((previous) => previous.some((message) => message.id === row.id)
            ? previous
            : [...previous, row].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)));
        }
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'messenger_group_members',
        filter: `group_id=eq.${groupId}`,
      }, () => { void loadGroupDetails(groupId); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [groupId, loadGroupDetails]);

  const createGroup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newGroupName.trim() || selectedContacts.size === 0) {
      setError('اكتب اسماً للمجموعة واختر عضواً واحداً على الأقل.');
      return;
    }
    setCreating(true);
    setError('');
    const { data, error: createError } = await supabase.rpc('create_messenger_group', {
      p_name: newGroupName.trim(),
      p_member_ids: [...selectedContacts],
    });
    if (createError || typeof data !== 'string') {
      console.error('Messenger group could not be created:', createError);
      setError('تعذر إنشاء المجموعة. تحقق من الأعضاء المختارين ثم أعد المحاولة.');
      setCreating(false);
      return;
    }
    setNewGroupName('');
    setSelectedContacts(new Set());
    await loadGroups();
    navigate(`/messenger/groups/${data}`, { state: { messengerReturnTo } });
    setCreating(false);
  };

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || !groupId || !messageText.trim() || sending) return;
    setSending(true);
    setError('');
    const content = messageText.trim();
    const { data, error: sendError } = await supabase.from('messenger_group_messages')
      .insert({ group_id: groupId, sender_id: user.id, content })
      .select('id, group_id, sender_id, content, created_at')
      .single();
    if (sendError || !data) {
      console.error('Messenger group message could not be sent:', sendError);
      setError('تعذر إرسال الرسالة. تحقق من صلاحيات المجموعة والاتصال.');
    } else {
      setMessageText('');
      setMessages((previous) => previous.some((message) => message.id === data.id) ? previous : [...previous, data as GroupMessage]);
      void loadGroups();
    }
    setSending(false);
  };

  const addMember = async () => {
    if (!groupId || !memberToAdd) return;
    const { error: addError } = await supabase.rpc('add_messenger_group_member', {
      p_group_id: groupId,
      p_user_id: memberToAdd,
    });
    if (addError) {
      console.error('Messenger group member could not be added:', addError);
      setError('تعذر إضافة هذا العضو. قد تمنع إعدادات الحظر ذلك.');
      return;
    }
    setMemberToAdd('');
    await loadGroupDetails(groupId);
  };

  const removeMember = async (memberId: string) => {
    if (!groupId) return;
    const { error: removeError } = await supabase.rpc('remove_messenger_group_member', {
      p_group_id: groupId,
      p_user_id: memberId,
    });
    if (removeError) {
      console.error('Messenger group member could not be removed:', removeError);
      setError('تعذر إزالة العضو. تحقق من دورك في المجموعة.');
      return;
    }
    await loadGroupDetails(groupId);
    await loadGroups();
  };

  const changeRole = async (memberId: string, role: 'admin' | 'member') => {
    if (!groupId) return;
    const { error: roleError } = await supabase.rpc('set_messenger_group_member_role', {
      p_group_id: groupId,
      p_user_id: memberId,
      p_role: role,
    });
    if (roleError) {
      console.error('Messenger group member role could not be changed:', roleError);
      setError('تعذر تغيير دور العضو.');
      return;
    }
    await loadGroupDetails(groupId);
  };

  const uploadGroupImage = async (file?: File) => {
    if (!user || !activeGroup || !file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      setError('اختر صورة JPEG أو PNG أو WebP لا يتجاوز حجمها 5 ميغابايت.');
      return;
    }
    const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `groups/${activeGroup.id}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage.from('messenger-media').upload(path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (uploadError) {
      console.error('Group image upload failed:', uploadError);
      setError('تعذر رفع صورة المجموعة. تحقق من الاتصال والصلاحيات.');
      return;
    }
    const { error: updateError } = await supabase.from('messenger_groups')
      .update({ avatar_path: path })
      .eq('id', activeGroup.id);
    if (updateError) {
      console.error('Group image reference could not be saved:', updateError);
      setError('تم رفع الصورة لكن تعذر ربطها بالمجموعة. أعد المحاولة أو تواصل مع الدعم.');
      return;
    }
    await loadGroups();
  };

  return (
    <main className="mx-auto max-w-6xl px-3 py-4 text-[var(--text)] sm:px-6 sm:py-6">
      <header className="mb-4 flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)]"><Users className="h-5 w-5" /></span>
        <div>
          <h1 className="text-xl font-bold">مجموعات Messenger</h1>
          <p className="mt-1 text-[11px] text-white/45">محادثات جماعية منفصلة عن غرف الصوت</p>
        </div>
        <button type="button" onClick={() => navigate('/search', { state: { messengerReturnTo } })} className="ms-auto rounded-xl border border-white/10 px-3 py-2 text-[11px] text-white/65 hover:bg-white/[0.05]">إضافة مستخدم</button>
      </header>

      <details className="mb-4 rounded-2xl border border-white/[0.08] bg-white/[0.025]">
        <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold text-[var(--accent)]">
          <Plus className="h-4 w-4" /> إنشاء مجموعة
        </summary>
        <form onSubmit={(event) => void createGroup(event)} className="space-y-4 border-t border-white/[0.08] p-4">
          <label className="block text-xs text-white/65">
            اسم المجموعة
            <input value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} maxLength={80} required className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-[var(--accent)]/50" />
          </label>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-xs text-white/65">اختر أشخاصاً من محادثاتك السابقة (مطلوب عضو واحد على الأقل)</legend>
            {contacts.length === 0 ? <p className="text-xs text-white/40">لا توجد محادثات سابقة لإضافة أعضائها. ابدأ محادثة أولاً.</p> : contacts.map((contact) => (
              <label key={contact.id} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 hover:bg-white/[0.04]">
                <input type="checkbox" checked={selectedContacts.has(contact.id)} onChange={(event) => {
                  setSelectedContacts((previous) => {
                    const next = new Set(previous);
                    if (event.target.checked) next.add(contact.id);
                    else next.delete(contact.id);
                    return next;
                  });
                }} />
                <Avatar src={contact.avatar_url} name={contact.full_name || contact.username} size={30} />
                <span className="text-xs text-white/75">{contact.full_name || contact.username}</span>
                <span className="ms-auto text-[10px] text-white/35">@{contact.username}</span>
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={creating || contacts.length === 0} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-foreground)] disabled:opacity-50">
            {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} إنشاء
          </button>
        </form>
      </details>

      {error && <p role="alert" className="mb-3 rounded-xl border border-[var(--error)]/20 bg-[var(--error)]/[0.05] px-4 py-3 text-xs text-[var(--error)]">{error}</p>}

      <div className="grid min-h-[65dvh] grid-cols-1 overflow-hidden rounded-3xl border border-white/[0.08] bg-[var(--surface)] md:grid-cols-[280px_minmax(0,1fr)]">
        <aside className={`${groupId ? 'hidden md:flex' : 'flex'} flex-col border-b border-white/[0.08] md:border-b-0 md:border-e`}>
          <div className="border-b border-white/[0.08] px-4 py-4">
            <h2 className="text-sm font-bold">مجموعاتي</h2>
            <p className="mt-1 text-[10px] text-white/40">{groups.length} مجموعات</p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {loading ? <div className="grid min-h-32 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" /></div> : groups.length === 0 ? (
              <p className="px-3 py-8 text-center text-xs leading-5 text-white/40">لم تنضم إلى مجموعة بعد.</p>
            ) : groups.map((group) => (
              <button key={group.id} type="button" onClick={() => navigate(`/messenger/groups/${group.id}`, { state: { messengerReturnTo } })} className={`mb-1 flex min-h-14 w-full items-center gap-3 rounded-xl px-3 py-2 text-start transition ${group.id === groupId ? 'bg-[var(--accent)]/10 text-white' : 'text-white/70 hover:bg-white/[0.04]'}`}>
                <Avatar src={group.avatar_path ? undefined : null} name={group.name} size={36} />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold">{group.name}</span>
                {(unreadByGroup.get(group.id) ?? 0) > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[var(--accent)] px-1 text-[9px] font-bold text-[var(--accent-foreground)]">{unreadByGroup.get(group.id)}</span>}
              </button>
            ))}
          </div>
        </aside>

        <section className={`${groupId ? 'flex' : 'hidden md:flex'} min-w-0 flex-col`}>
          {activeGroup ? (
            <>
              <header className="flex min-h-16 items-center gap-3 border-b border-white/[0.08] px-3 sm:px-5">
                <button type="button" onClick={() => navigate('/messenger/groups', { state: { messengerReturnTo } })} aria-label="قائمة المجموعات" className="grid h-9 w-9 place-items-center rounded-lg text-white/55 hover:bg-white/[0.05] md:hidden"><ArrowLeft className="h-4 w-4" /></button>
                <Avatar src={avatarUrl || null} name={activeGroup.name} size={40} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-sm font-bold">{activeGroup.name}</h2>
                  <p className="text-[10px] text-white/45">{members.length} أعضاء</p>
                </div>
                {canManage && (
                  <>
                    <button type="button" onClick={() => fileInputRef.current?.click()} aria-label="تغيير صورة المجموعة" title="تغيير صورة المجموعة" className="grid h-9 w-9 place-items-center rounded-lg text-white/55 hover:bg-white/[0.05]"><ImagePlus className="h-4 w-4" /></button>
                    <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(event) => void uploadGroupImage(event.target.files?.[0])} />
                  </>
                )}
              </header>

              {canManage && contactsNotInGroup.length > 0 && (
                <div className="flex gap-2 border-b border-white/[0.08] px-3 py-2">
                  <select value={memberToAdd} onChange={(event) => setMemberToAdd(event.target.value)} className="min-h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-[var(--surface-2)] px-2 text-xs text-white">
                    <option value="">إضافة عضو من محادثاتي</option>
                    {contactsNotInGroup.map((contact) => <option key={contact.id} value={contact.id}>{contact.full_name || contact.username} (@{contact.username})</option>)}
                  </select>
                  <button type="button" onClick={() => void addMember()} disabled={!memberToAdd} className="rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-foreground)] disabled:opacity-40">إضافة</button>
                </div>
              )}

              <div className="flex gap-2 overflow-x-auto border-b border-white/[0.08] px-3 py-2">
                {members.map((member) => (
                  <div key={member.user_id} className="flex shrink-0 items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.025] py-1 ps-1 pe-2">
                    <Avatar src={member.profile?.avatar_url} name={member.profile?.full_name || member.profile?.username || 'مستخدم'} size={26} />
                    <span className="max-w-28 truncate text-[10px] text-white/70">{member.profile?.full_name || member.profile?.username || 'مستخدم'} · {member.role}</span>
                    {myRole === 'owner' && member.user_id !== user?.id && (
                      <select aria-label={`تغيير دور ${member.profile?.username ?? 'العضو'}`} value={member.role === 'owner' ? 'owner' : member.role} onChange={(event) => {
                        if (event.target.value === 'admin' || event.target.value === 'member') void changeRole(member.user_id, event.target.value);
                      }} className="max-w-16 bg-transparent text-[9px] text-white/50">
                        <option value="owner">owner</option><option value="admin">admin</option><option value="member">member</option>
                      </select>
                    )}
                    {canManage && member.user_id !== user?.id && member.role !== 'owner' && (
                      <button type="button" onClick={() => void removeMember(member.user_id)} aria-label="إزالة العضو" className="text-white/35 hover:text-[var(--error)]"><X className="h-3 w-3" /></button>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex min-h-0 flex-1 flex-col justify-end gap-3 overflow-y-auto px-3 py-4 sm:px-5">
                {messages.length === 0 ? (
                  <div className="m-auto max-w-xs text-center">
                    <MessageCircle className="mx-auto h-8 w-8 text-white/20" />
                    <p className="mt-3 text-sm font-semibold text-white/70">بداية المحادثة الجماعية</p>
                    <p className="mt-1 text-xs text-white/40">أرسل رسالة حقيقية إلى أعضاء المجموعة.</p>
                  </div>
                ) : messages.map((message) => {
                  const sender = members.find((member) => member.user_id === message.sender_id)?.profile;
                  const own = message.sender_id === user?.id;
                  return (
                    <article key={message.id} className={`flex max-w-[85%] items-end gap-2 ${own ? 'ms-auto flex-row-reverse' : ''}`}>
                      {!own && <Avatar src={sender?.avatar_url} name={sender?.full_name || sender?.username || 'مستخدم'} size={28} />}
                      <div className={`rounded-2xl px-3 py-2 ${own ? 'bg-[var(--accent)]/15' : 'bg-white/[0.05]'}`}>
                        {!own && <p className="mb-1 text-[9px] font-semibold text-[var(--accent)]">{sender?.full_name || sender?.username || 'عضو'}</p>}
                        <p className="whitespace-pre-wrap break-words text-xs leading-5 text-white/85">{message.content}</p>
                        <time className="mt-1 block text-end text-[8px] text-white/35">{new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                      </div>
                    </article>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              <form onSubmit={(event) => void sendMessage(event)} className="flex items-end gap-2 border-t border-white/[0.08] p-3 sm:p-4">
                <textarea value={messageText} onChange={(event) => setMessageText(event.target.value)} onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
                }} maxLength={4000} rows={1} placeholder="اكتب رسالة للمجموعة..." className="max-h-28 min-h-10 flex-1 resize-y rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-xs text-white outline-none focus:border-[var(--accent)]/40" />
                <button type="submit" disabled={!messageText.trim() || sending} aria-label="إرسال الرسالة" className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] disabled:opacity-40">{sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</button>
              </form>
            </>
          ) : (
            <div className="m-auto max-w-sm px-6 py-12 text-center">
              <Users className="mx-auto h-9 w-9 text-[var(--accent)]/60" />
              <h2 className="mt-4 text-lg font-bold">مجموعات Messenger</h2>
              <p className="mt-2 text-xs leading-5 text-white/45">اختر مجموعة أو أنشئ مجموعة جديدة. هذه محادثات نصية جماعية وليست غرف صوت.</p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
