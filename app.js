// ============================================================================
// app.js — Apple Messages for iPadOS (GitHub Pages Ready)
// ============================================================================

(function () {
  'use strict';

  const { MessagesStorage, normalizeHandle, compressImageFile, blobToDataUrl } = window.AppleMessagesStore;
  const { AppleSoundEngine, ScreenEffectsPlayer } = window.AppleEffects;

  const store = new MessagesStorage();
  const sounds = new AppleSoundEngine();
  let screenFx = null;

  const STICKERS = ['😎', '🥳', '❤️‍🔥', '🚀', '✨', '🫶', '😂', '😭', '🤯', '🙏', '🔥', '🎉', '👀', '💅', '🦄', '💯'];
  const FULL_EMOJIS = [
    '❤️','👍','👎','😂','‼️','❓','🔥','🎉','🚀','✨','💯','🫶','😍','🥹','😭','🤯',
    '😎','🤝','🙌','👏','💀','👀','😡','🤔','🫡','🥳','😴','🤩','🤩','🙏','💎','⚡',
    '🍕','☕','🎈','🎊','🏆','💔','✅','⭐','👑','🦋','🌈','🌙','☀️','🍀','🎵','💬'
  ];

  const EMBEDDED_SQL = `-- Run in Supabase -> SQL Editor
create table if not exists public.accounts (
  handle text primary key,
  username text unique not null,
  display_name text not null,
  password_hash text not null,
  salt text not null,
  avatar_color text not null default '#007AFF',
  avatar_emoji text default '',
  avatar_url text default '',
  bio text default 'Available on Messages',
  status_text text default '',
  last_seen_at bigint not null default 0,
  created_at bigint not null
);
create index if not exists idx_accounts_username on public.accounts (username);
create table if not exists public.conversations (
  id text primary key,
  type text not null check (type in ('dm', 'group')),
  name text default '',
  avatar_color text default '#007AFF',
  avatar_emoji text default '',
  avatar_url text default '',
  wallpaper text default 'classic',
  members jsonb not null default '[]'::jsonb,
  admins jsonb not null default '[]'::jsonb,
  created_by text not null,
  last_message_at bigint not null default 0,
  created_at bigint not null
);
create index if not exists idx_conversations_last_msg on public.conversations (last_message_at desc);
create index if not exists idx_conversations_members_gin on public.conversations using gin (members);
create table if not exists public.messages (
  id text primary key,
  conversation_id text not null references public.conversations(id) on delete cascade,
  sender_handle text not null,
  kind text not null default 'text',
  body text default '',
  rich_spans jsonb not null default '[]'::jsonb,
  media_data text default '',
  payload jsonb not null default '{}'::jsonb,
  reply_to_id text default '',
  bubble_effect text default '',
  screen_effect text default '',
  reactions jsonb not null default '{}'::jsonb,
  read_by jsonb not null default '[]'::jsonb,
  scheduled_for bigint default null,
  edited_at bigint default null,
  edit_history jsonb not null default '[]'::jsonb,
  unsent boolean not null default false,
  created_at bigint not null
);
create index if not exists idx_messages_conv_created on public.messages (conversation_id, created_at asc);
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.accounts, public.conversations, public.messages to anon, authenticated;
alter table public.accounts enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
drop policy if exists "accounts_all" on public.accounts;
create policy "accounts_all" on public.accounts for all to anon, authenticated using (true) with check (true);
drop policy if exists "conversations_all" on public.conversations;
create policy "conversations_all" on public.conversations for all to anon, authenticated using (true) with check (true);
drop policy if exists "messages_all" on public.messages;
create policy "messages_all" on public.messages for all to anon, authenticated using (true) with check (true);
do $$ begin alter publication supabase_realtime add table public.accounts; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.conversations; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; end $$;`;

  const state = {
    me: null,
    prefs: null,
    accountsMap: new Map(),
    accountsList: [],
    conversations: [],
    messagesByConv: new Map(),
    seenMessageIds: new Set(),
    activeConvId: null,
    filter: 'all',
    searchQuery: '',
    editSidebarMode: false,

    // Composer context
    replyToMsg: null,
    editingMsg: null,
    pendingBubbleEffect: '',
    pendingScreenEffect: '',
    pendingTextEffect: '',
    composeMode: 'dm', // 'dm' | 'group'
    composeSelectedHandles: [],
    signupAvatarColor: '#007AFF',

    // Typing
    typingByConv: new Map(), // convId -> Map(handle -> expiresAt)
    lastTypingSentAt: 0,

    // Audio recording
    mediaRecorder: null,
    recChunks: [],
    recStartedAt: 0,
    recTimerId: null,

    // Tapback target
    tapbackMsg: null,
    activeAudioEl: null,
    activeAudioBtn: null,

    // Timers
    pollFallbackId: null,
    schedulerId: null,
    notifHideTimer: null,
    notifConvId: null
  };

  // ---- Utilities ----
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMsgBody(rawText, richSpans = []) {
    let html = escapeHtml(rawText || '');
    // Basic URL linking
    html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline;">$1</a>');
    // iOS 18 Formatting
    html = html
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
      .replace(/__([^_\n]+)__/g, '<u>$1</u>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>');

    const textFx = Array.isArray(richSpans) ? richSpans.find((s) => s && s.type === 'textEffect') : null;
    if (textFx && textFx.effect) {
      html = `<span class="tfx-${escapeHtml(textFx.effect)}">${html}</span>`;
    }
    return html;
  }

  function formatTimeShort(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    if (isToday) {
      return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    const diffDays = (now - d) / 86400000;
    if (diffDays < 7) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { month: 'numeric', day: 'numeric' });
  }

  function formatDividerTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return `Today ${time}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ` ${time}`;
  }

  function getInitials(name, fallback = '?') {
    const parts = String(name || fallback).trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return (parts[0] || fallback).slice(0, 2).toUpperCase();
  }

  function renderAvatarInto(el, meta) {
    if (!el) return;
    el.innerHTML = '';
    el.style.backgroundImage = '';
    el.style.backgroundColor = meta.color || '#007AFF';
    if (meta.url) {
      el.style.backgroundImage = `url(${meta.url})`;
      return;
    }
    if (meta.emoji) {
      el.textContent = meta.emoji;
      return;
    }
    el.textContent = getInitials(meta.name, meta.fallback || '?');
  }

  function getConversationMeta(conv) {
    if (!conv) return { name: 'Chat', sub: '', color: '#007AFF', emoji: '', url: '', isGroup: false };
    if (conv.type === 'group') {
      const memberNames = (conv.members || [])
        .filter((h) => h !== state.me.handle)
        .map((h) => state.accountsMap.get(h)?.display_name || `@${h}`);
      const title = conv.name || memberNames.slice(0, 3).join(', ') || 'Group Chat';
      return {
        name: title,
        sub: `${(conv.members || []).length} people`,
        color: conv.avatar_color || '#5856D6',
        emoji: conv.avatar_emoji || '👥',
        url: conv.avatar_url || '',
        isGroup: true
      };
    }
    const otherHandle = (conv.members || []).find((h) => h !== state.me.handle) || state.me.handle;
    const other = state.accountsMap.get(otherHandle);
    const online = other && other.last_seen_at && Date.now() - other.last_seen_at < 180000;
    return {
      name: other ? other.display_name : `@${otherHandle}`,
      sub: `@${otherHandle}${online ? ' · Active now' : ''}`,
      color: other?.avatar_color || '#007AFF',
      emoji: other?.avatar_emoji || '',
      url: other?.avatar_url || '',
      otherHandle,
      isGroup: false
    };
  }

  function getMsgPreviewText(msg) {
    if (!msg) return 'No messages yet';
    if (msg.unsent) return 'Message unsent';
    if (msg.scheduled_for) return `🕒 Scheduled: ${msg.body || 'Message'}`;
    if (msg.kind === 'image') return '🖼️ Photo';
    if (msg.kind === 'audio') return `🎙️ Voice Message (${msg.payload?.durationSec || 0}s)`;
    if (msg.kind === 'poll') return `📊 Poll: ${msg.payload?.question || 'Vote'}`;
    if (msg.kind === 'checkin') return `📍 Check In: ${msg.payload?.destination || ''}`;
    if (msg.kind === 'sketch') return '✏️ Hand-drawn Sketch';
    if (msg.bubble_effect === 'ink') return '🫥 Message with Invisible Ink';
    return msg.body || '';
  }

  function isMessageUnreadForMe(msg) {
    if (!msg || !state.me) return false;
    if (msg.unsent || msg.scheduled_for) return false;
    if (msg.sender_handle === state.me.handle) return false;
    return !(Array.isArray(msg.read_by) && msg.read_by.includes(state.me.handle));
  }

  function getUnreadCountForConv(convId) {
    const msgs = state.messagesByConv.get(convId) || [];
    let count = msgs.filter(isMessageUnreadForMe).length;
    if (count === 0 && state.prefs?.unreadManualIds?.includes(convId)) count = 1;
    return count;
  }

  // ---- Service Worker + Notifications ----
  function registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'OPEN_CONVERSATION' && event.data.conversationId) {
          openConversation(event.data.conversationId);
        }
      });
    }
  }

  async function requestNotificationPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch {}
    }
  }

  function showNotificationForMessage(msg, conv) {
    if (!state.me || !state.prefs) return;
    if (state.prefs.dndEnabled) return;
    if (state.prefs.mutedIds.includes(conv.id)) return;
    if (msg.sender_handle === state.me.handle) return;

    const senderAcc = state.accountsMap.get(msg.sender_handle);
    const senderName = senderAcc ? senderAcc.display_name : `@${msg.sender_handle}`;
    const meta = getConversationMeta(conv);
    const title = conv.type === 'group' ? `${senderName} in ${meta.name}` : senderName;
    const text = getMsgPreviewText(msg);

    if (state.prefs.soundEnabled) sounds.playReceive();

    // Always show sleek in-app banner if user isn't actively staring at that exact thread
    if (state.activeConvId !== conv.id || document.hidden) {
      showInAppBanner(conv.id, title, text, senderAcc || meta);
    }

    // Native OS / iPadOS PWA Notification when backgrounded or permission granted
    if (state.prefs.notificationsEnabled && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try {
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
          navigator.serviceWorker.ready.then((reg) => {
            reg.showNotification(title, {
              body: text,
              icon: './icon.svg',
              badge: './icon.svg',
              tag: `conv-${conv.id}`,
              data: { conversationId: conv.id }
            });
          });
        } else {
          const n = new Notification(title, { body: text, icon: './icon.svg', tag: `conv-${conv.id}` });
          n.onclick = () => {
            window.focus();
            openConversation(conv.id);
            n.close();
          };
        }
      } catch {}
    }
  }

  function showInAppBanner(convId, title, text, avatarMeta) {
    const banner = $('inapp-notif');
    if (!banner) return;
    state.notifConvId = convId;
    renderAvatarInto($('inapp-notif-avatar'), {
      name: title,
      color: avatarMeta.avatar_color || avatarMeta.color || '#007AFF',
      emoji: avatarMeta.avatar_emoji || avatarMeta.emoji || '',
      url: avatarMeta.avatar_url || avatarMeta.url || ''
    });
    $('inapp-notif-title').textContent = title;
    $('inapp-notif-text').textContent = text;
    banner.classList.add('show');
    clearTimeout(state.notifHideTimer);
    state.notifHideTimer = setTimeout(() => banner.classList.remove('show'), 4600);
  }

  // ---- Theme ----
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme || 'auto');
  }

  // ---- Data Sync ----
  async function syncAllData({ initial = false } = {}) {
    if (!state.me) return;
    try {
      const [accounts, conversations] = await Promise.all([
        store.listAccounts(),
        store.listConversationsFor(state.me.handle)
      ]);

      state.accountsList = accounts;
      state.accountsMap = new Map(accounts.map((a) => [a.handle, a]));
      const freshMe = state.accountsMap.get(state.me.handle);
      if (freshMe) state.me = { ...state.me, ...freshMe };

      state.conversations = conversations;
      const convIds = conversations.map((c) => c.id);
      const msgs = await store.listMessagesForConversations(convIds);

      const byConv = new Map();
      for (const c of conversations) byConv.set(c.id, []);
      for (const m of msgs) {
        if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, []);
        byConv.get(m.conversation_id).push(m);
      }
      state.messagesByConv = byConv;

      if (initial) {
        for (const m of msgs) state.seenMessageIds.add(m.id);
      } else {
        for (const m of msgs) {
          if (!state.seenMessageIds.has(m.id)) {
            state.seenMessageIds.add(m.id);
            const conv = conversations.find((c) => c.id === m.conversation_id);
            if (conv && !m.scheduled_for) {
              showNotificationForMessage(m, conv);
              if (conv.id === state.activeConvId) {
                if (m.screen_effect && m.sender_handle !== state.me.handle) {
                  screenFx?.play(m.screen_effect, m.body || 'iMessage');
                }
                if (m.bubble_effect === 'slam' && m.sender_handle !== state.me.handle && state.prefs.soundEnabled) {
                  sounds.playImpact();
                }
              }
            }
          }
        }
      }

      // Mark read for currently active open chat
      if (state.activeConvId && !document.hidden) {
        const activeMsgs = state.messagesByConv.get(state.activeConvId) || [];
        await store.markMessagesRead(activeMsgs, state.me.handle);
      }

      renderAll();
    } catch (err) {
      console.warn('Sync warning:', err);
    }
  }

  // ---- Scheduled Messages Dispatcher ----
  async function checkScheduledMessages() {
    if (!state.me) return;
    const now = Date.now();
    let sentAny = false;
    for (const msgs of state.messagesByConv.values()) {
      for (const m of msgs) {
        if (m.sender_handle === state.me.handle && m.scheduled_for && m.scheduled_for <= now) {
          await store.dispatchScheduledNow(m);
          sentAny = true;
        }
      }
    }
    if (sentAny) {
      if (state.prefs?.soundEnabled) sounds.playSend();
      await syncAllData();
    }
  }

  // ---- Render Sidebar, Pinned Grid, Active Thread ----
  function renderAll() {
    if (!state.me) return;
    renderHeaderAndProfile();
    renderPinnedAndList();
    renderActiveConversation();
    if (!$('info-drawer').classList.contains('hidden')) {
      renderInfoDrawer();
    }
  }

  function renderHeaderAndProfile() {
    renderAvatarInto($('my-avatar'), {
      name: state.me.display_name,
      color: state.me.avatar_color,
      emoji: state.me.avatar_emoji,
      url: state.me.avatar_url
    });
    $('my-display-name').textContent = state.me.display_name;
    $('my-handle-label').textContent = `@${state.me.handle}`;
    $('btn-notif-bell').textContent = state.prefs.dndEnabled ? '🌙' : '🔔';
    $('btn-cloud-setup').title = store.mode === 'cloud' ? 'Cloud Connected (Supabase)' : 'Local Mode — Click to Connect Cloud';
  }

  function renderPinnedAndList() {
    const prefs = state.prefs;
    const q = state.searchQuery.trim().toLowerCase();

    let totalUnread = 0;
    const visibleConvs = state.conversations.filter((c) => {
      if (prefs.hiddenIds.includes(c.id)) return false;
      const unread = getUnreadCountForConv(c.id);
      totalUnread += unread;

      if (state.filter === 'unread' && unread === 0) return false;
      if (state.filter === 'groups' && c.type !== 'group') return false;
      if (state.filter === 'known' && c.type !== 'dm') return false;

      if (q) {
        const meta = getConversationMeta(c);
        const msgs = state.messagesByConv.get(c.id) || [];
        const matchMeta = meta.name.toLowerCase().includes(q) || meta.sub.toLowerCase().includes(q) || (c.members || []).some((m) => m.includes(q));
        const matchBody = msgs.some((m) => (m.body || '').toLowerCase().includes(q));
        return matchMeta || matchBody;
      }
      return true;
    });

    const unreadPill = $('sidebar-unread-pill');
    if (totalUnread > 0) {
      unreadPill.textContent = String(totalUnread);
      unreadPill.classList.remove('hidden');
      if (navigator.setAppBadge) navigator.setAppBadge(totalUnread).catch(() => {});
    } else {
      unreadPill.classList.add('hidden');
      if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
    }

    // Pinned Grid (hidden while filtering/searching if empty)
    const pinnedConvs = prefs.pinnedIds
      .map((id) => state.conversations.find((c) => c.id === id))
      .filter((c) => c && !prefs.hiddenIds.includes(c.id));

    const pinnedSection = $('pinned-section');
    const pinnedGrid = $('pinned-grid');
    if (pinnedConvs.length > 0 && !q) {
      pinnedSection.classList.remove('hidden');
      pinnedGrid.innerHTML = '';
      for (const c of pinnedConvs) {
        const meta = getConversationMeta(c);
        const msgs = state.messagesByConv.get(c.id) || [];
        const latest = msgs[msgs.length - 1];
        const unread = getUnreadCountForConv(c.id);
        const latestRx = latest && latest.reactions ? Object.keys(latest.reactions)[0] : '';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `pin-card ${state.activeConvId === c.id ? 'active' : ''}`;
        btn.innerHTML = `
          <div class="pin-avatar-wrap">
            <div class="pin-avatar"></div>
            ${unread > 0 ? '<span class="pin-unread-dot"></span>' : ''}
            ${latestRx ? `<span class="pin-badge-pill">${escapeHtml(latestRx)}</span>` : ''}
          </div>
          <span class="pin-name">${escapeHtml(meta.name)}</span>
        `;
        renderAvatarInto(btn.querySelector('.pin-avatar'), meta);
        btn.addEventListener('click', () => openConversation(c.id));
        pinnedGrid.appendChild(btn);
      }
    } else {
      pinnedSection.classList.add('hidden');
      pinnedGrid.innerHTML = '';
    }

    // Unpinned (or all when searching) conversation rows
    const pinnedSet = new Set(q ? [] : prefs.pinnedIds);
    const rowsToShow = visibleConvs.filter((c) => !pinnedSet.has(c.id));
    const listEl = $('conversation-list');
    const emptyEl = $('conversation-empty');
    listEl.innerHTML = '';

    if (visibleConvs.length === 0) {
      emptyEl.classList.remove('hidden');
    } else {
      emptyEl.classList.add('hidden');
    }

    for (const c of rowsToShow) {
      const meta = getConversationMeta(c);
      const msgs = state.messagesByConv.get(c.id) || [];
      const latest = msgs[msgs.length - 1];
      const unread = getUnreadCountForConv(c.id);
      const isMuted = prefs.mutedIds.includes(c.id);
      const isPinned = prefs.pinnedIds.includes(c.id);

      let preview = getMsgPreviewText(latest);
      if (latest && latest.sender_handle === state.me.handle && !latest.unsent && !latest.scheduled_for) {
        preview = `You: ${preview}`;
      } else if (latest && c.type === 'group' && !latest.unsent) {
        const sender = state.accountsMap.get(latest.sender_handle)?.display_name || `@${latest.sender_handle}`;
        preview = `${sender}: ${preview}`;
      }

      const row = document.createElement('div');
      row.className = `conv-row ${state.activeConvId === c.id ? 'active' : ''} ${unread > 0 ? 'unread' : ''}`;
      row.innerHTML = `
        <span class="conv-unread-dot"></span>
        <div class="avatar-md"></div>
        <div class="conv-main">
          <div class="conv-top">
            <span class="conv-name">${escapeHtml(meta.name)}</span>
            <span class="conv-time">${formatTimeShort(latest?.created_at || c.last_message_at)} ›</span>
          </div>
          <div class="conv-bottom">
            <span class="conv-preview">${escapeHtml(preview)}</span>
            ${isMuted ? '<span class="conv-muted" title="Alerts Hidden">🔕</span>' : ''}
          </div>
        </div>
        <button type="button" class="conv-pin-action" title="${isPinned ? 'Unpin' : 'Pin'}">${isPinned ? 'Unpin' : '📌'}</button>
      `;
      renderAvatarInto(row.querySelector('.avatar-md'), meta);
      row.querySelector('.conv-pin-action').addEventListener('click', (e) => {
        e.stopPropagation();
        togglePin(c.id);
      });
      row.addEventListener('click', () => openConversation(c.id));
      listEl.appendChild(row);
    }
  }

  function renderActiveConversation() {
    const conv = state.conversations.find((c) => c.id === state.activeConvId);
    const noSel = $('no-chat-selected');
    const activeWrap = $('active-chat');
    const stage = $('chat-stage');

    if (!conv) {
      noSel.classList.remove('hidden');
      activeWrap.classList.add('hidden');
      stage.className = 'chat-stage wallpaper-classic';
      return;
    }

    noSel.classList.add('hidden');
    activeWrap.classList.remove('hidden');

    const wp = conv.wallpaper || 'classic';
    stage.className = `chat-stage wallpaper-${wp}`;

    const meta = getConversationMeta(conv);
    renderAvatarInto($('chat-header-avatar'), meta);
    $('chat-header-name').textContent = meta.name;
    $('chat-header-sub').textContent = meta.sub;

    const msgs = state.messagesByConv.get(conv.id) || [];
    const listEl = $('message-list');
    const scrollEl = $('message-scroll');
    const wasNearBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 120;

    listEl.innerHTML = '';

    // Determine last outgoing delivered message for Read/Delivered receipt
    let lastOutgoingIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].sender_handle === state.me.handle && !msgs[i].scheduled_for && !msgs[i].unsent) {
        lastOutgoingIdx = i;
        break;
      }
    }

    let lastDividerTs = 0;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      const prev = msgs[i - 1];
      const next = msgs[i + 1];

      if (!prev || m.created_at - lastDividerTs > 15 * 60 * 1000) {
        const div = document.createElement('div');
        div.className = 'time-divider';
        div.textContent = formatDividerTime(m.scheduled_for || m.created_at);
        listEl.appendChild(div);
        lastDividerTs = m.created_at;
      }

      if (m.kind === 'system') {
        const pill = document.createElement('div');
        pill.className = 'system-event-pill';
        pill.textContent = m.body;
        listEl.appendChild(pill);
        continue;
      }

      const mine = m.sender_handle === state.me.handle;
      const samePrev = prev && prev.kind !== 'system' && prev.sender_handle === m.sender_handle && (m.created_at - prev.created_at < 3 * 60 * 1000);
      const sameNext = next && next.kind !== 'system' && next.sender_handle === m.sender_handle && (next.created_at - m.created_at < 3 * 60 * 1000);
      const clusterEnd = !sameNext;

      if (!mine && conv.type === 'group' && !samePrev) {
        const lbl = document.createElement('div');
        lbl.className = 'msg-sender-label';
        const sAcc = state.accountsMap.get(m.sender_handle);
        lbl.textContent = sAcc ? `${sAcc.display_name} (@${m.sender_handle})` : `@${m.sender_handle}`;
        listEl.appendChild(lbl);
      }

      const row = document.createElement('div');
      const hasRx = m.reactions && Object.keys(m.reactions).length > 0;
      row.className = `msg-row ${mine ? 'outgoing' : 'incoming'} ${clusterEnd ? 'cluster-end' : ''} ${!samePrev ? 'msg-cluster-spacer' : ''} ${hasRx ? 'has-reactions' : ''}`;
      row.dataset.msgId = m.id;

      // Incoming avatar on cluster end
      if (!mine) {
        const avCol = document.createElement('div');
        avCol.className = 'msg-avatar-col';
        if (clusterEnd) {
          const av = document.createElement('div');
          av.className = 'avatar-sm';
          av.style.width = '28px';
          av.style.height = '28px';
          av.style.fontSize = '11px';
          const sAcc = state.accountsMap.get(m.sender_handle);
          renderAvatarInto(av, {
            name: sAcc?.display_name || m.sender_handle,
            color: sAcc?.avatar_color || '#8E8E93',
            emoji: sAcc?.avatar_emoji || '',
            url: sAcc?.avatar_url || ''
          });
          avCol.appendChild(av);
        }
        row.appendChild(avCol);
      }

      const col = document.createElement('div');
      col.className = 'msg-bubble-col';

      // Quoted Reply preview
      if (m.reply_to_id && !m.unsent) {
        const parent = msgs.find((x) => x.id === m.reply_to_id);
        if (parent) {
          const pSender = state.accountsMap.get(parent.sender_handle)?.display_name || `@${parent.sender_handle}`;
          const quote = document.createElement('div');
          quote.className = 'reply-quote-link';
          quote.innerHTML = `<strong>${escapeHtml(pSender)}</strong><span>${escapeHtml(getMsgPreviewText(parent).slice(0, 75))}</span>`;
          quote.addEventListener('click', (e) => {
            e.stopPropagation();
            const el = listEl.querySelector(`[data-msg-id="${parent.id}"]`);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
          col.appendChild(quote);
        }
      }

      // Main Bubble
      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';
      if (m.unsent) {
        bubble.classList.add('unsent-bubble');
        bubble.textContent = mine ? 'You unsent a message' : `@${m.sender_handle} unsent a message`;
      } else {
        if (m.scheduled_for) bubble.classList.add('scheduled-bubble');
        if (m.bubble_effect) bubble.classList.add(`effect-${m.bubble_effect}`);

        if (m.kind === 'sticker') {
          bubble.classList.add('msg-sticker');
          bubble.textContent = m.body;
        } else if (m.kind === 'image' || m.kind === 'sketch') {
          bubble.style.padding = '4px';
          const img = document.createElement('img');
          img.src = m.media_data;
          img.alt = m.kind;
          img.className = m.kind === 'sketch' ? 'msg-sketch' : 'msg-image';
          img.addEventListener('click', (e) => {
            e.stopPropagation();
            $('lightbox-img').src = m.media_data;
            openModal('modal-lightbox');
          });
          bubble.appendChild(img);
        } else if (m.kind === 'audio') {
          bubble.appendChild(buildAudioBubble(m));
        } else if (m.kind === 'poll') {
          bubble.appendChild(buildPollBubble(m));
        } else if (m.kind === 'checkin') {
          bubble.innerHTML = `
            <div class="checkin-card">
              <span class="checkin-pill">📍 Check In · ${escapeHtml(m.payload?.status || 'Active')}</span>
              <div class="checkin-dest">${escapeHtml(m.payload?.destination || 'Destination')}</div>
              <div class="checkin-eta">ETA ${escapeHtml(String(m.payload?.etaMinutes || 15))} min</div>
            </div>`;
        } else {
          bubble.innerHTML = formatMsgBody(m.body, m.rich_spans);
        }

        // Invisible Ink click-to-reveal
        if (m.bubble_effect === 'ink') {
          bubble.title = 'Tap to reveal Invisible Ink';
          bubble.addEventListener('click', (e) => {
            if (!bubble.classList.contains('ink-revealed')) {
              e.stopPropagation();
              bubble.classList.add('ink-revealed');
            }
          });
        }
      }

      // Tapback badges
      if (hasRx && !m.unsent) {
        const stack = document.createElement('div');
        stack.className = 'tapback-stack';
        for (const [emoji, handles] of Object.entries(m.reactions)) {
          if (!Array.isArray(handles) || handles.length === 0) continue;
          const badge = document.createElement('button');
          badge.type = 'button';
          badge.className = `tapback-badge ${handles.includes(state.me.handle) ? 'mine' : ''}`;
          badge.title = handles.map((h) => `@${h}`).join(', ');
          badge.innerHTML = `${escapeHtml(emoji)}${handles.length > 1 ? `<span class="tapback-count">${handles.length}</span>` : ''}`;
          badge.addEventListener('click', (e) => {
            e.stopPropagation();
            store.toggleReaction(m, emoji, state.me.handle).then(() => syncAllData());
          });
          stack.appendChild(badge);
        }
        bubble.appendChild(stack);
      }

      // Context / Long-Press / Click triggers for Tapback Popover
      attachBubbleInteractions(bubble, m);

      col.appendChild(bubble);

      // Meta / Status line below bubble
      const statusBits = [];
      if (m.scheduled_for && !m.unsent) {
        statusBits.push(`Scheduled for ${new Date(m.scheduled_for).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
      }
      if (m.edited_at && !m.unsent) {
        statusBits.push('Edited');
      }
      if (i === lastOutgoingIdx) {
        const othersRead = (m.read_by || []).filter((h) => h !== state.me.handle);
        if (othersRead.length > 0) {
          statusBits.push(conv.type === 'group' ? `Read by ${othersRead.length}` : `Read ${formatTimeShort(m.created_at)}`);
        } else {
          statusBits.push('Delivered');
        }
      }

      if (statusBits.length > 0 || (m.screen_effect && !m.unsent)) {
        const stLine = document.createElement('div');
        stLine.className = 'msg-status-line';
        if (statusBits.length > 0) {
          const span = document.createElement('span');
          span.textContent = statusBits.join(' · ');
          stLine.appendChild(span);
        }
        if (m.screen_effect && !m.unsent) {
          const replayBtn = document.createElement('button');
          replayBtn.type = 'button';
          replayBtn.className = 'replay-fx-btn';
          replayBtn.textContent = `↻ Replay ${m.screen_effect}`;
          replayBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            screenFx?.play(m.screen_effect, m.body || 'iMessage');
          });
          stLine.appendChild(replayBtn);
        }
        col.appendChild(stLine);
      }

      row.appendChild(col);
      listEl.appendChild(row);
    }

    // Typing Indicator
    renderTypingIndicator(conv.id);

    if (wasNearBottom || msgs.length <= 20) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  function buildAudioBubble(m) {
    const wrap = document.createElement('div');
    wrap.className = 'audio-bubble-card';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'audio-play-btn';
    playBtn.textContent = '▶';

    const bars = document.createElement('div');
    bars.className = 'audio-bars';
    const heights = [35, 65, 90, 50, 80, 40, 95, 70, 45, 85, 60, 40, 75, 55, 35];
    heights.forEach((h) => {
      const s = document.createElement('span');
      s.style.height = `${h}%`;
      bars.appendChild(s);
    });

    const dur = document.createElement('span');
    dur.className = 'audio-dur';
    const sec = Number(m.payload?.durationSec || 0);
    dur.textContent = `0:${String(sec).padStart(2, '0')}`;

    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.activeAudioEl && !state.activeAudioEl.paused) {
        state.activeAudioEl.pause();
        if (state.activeAudioBtn) state.activeAudioBtn.textContent = '▶';
        if (state.activeAudioEl.src === m.media_data) {
          state.activeAudioEl = null;
          return;
        }
      }
      const audio = new Audio(m.media_data);
      state.activeAudioEl = audio;
      state.activeAudioBtn = playBtn;
      playBtn.textContent = '❚❚';
      audio.onended = () => {
        playBtn.textContent = '▶';
        state.activeAudioEl = null;
      };
      audio.play().catch(() => { playBtn.textContent = '▶'; });
    });

    wrap.append(playBtn, bars, dur);
    return wrap;
  }

  function buildPollBubble(m) {
    const p = m.payload || {};
    const options = Array.isArray(p.options) ? p.options : [];
    const votes = p.votes || {};
    let totalVotes = 0;
    for (const k of Object.keys(votes)) totalVotes += (votes[k] || []).length;

    const card = document.createElement('div');
    card.className = 'poll-card';
    const title = document.createElement('div');
    title.className = 'poll-card-title';
    title.textContent = `📊 ${p.question || 'Poll'}`;
    card.appendChild(title);

    options.forEach((optText, idx) => {
      const voters = votes[String(idx)] || [];
      const pct = totalVotes > 0 ? Math.round((voters.length / totalVotes) * 100) : 0;
      const votedMine = voters.includes(state.me.handle);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'poll-option-btn';
      btn.innerHTML = `
        <span class="poll-option-fill" style="width:${pct}%"></span>
        <span class="poll-opt-label">${votedMine ? '✓ ' : ''}${escapeHtml(optText)}</span>
        <span class="poll-opt-pct">${voters.length} (${pct}%)</span>
      `;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        store.votePoll(m, idx, state.me.handle).then(() => syncAllData());
      });
      card.appendChild(btn);
    });

    const meta = document.createElement('div');
    meta.className = 'poll-meta';
    meta.textContent = `${totalVotes} vote${totalVotes === 1 ? '' : 's'}${p.allowMultiple ? ' · Multi-select' : ''}`;
    card.appendChild(meta);
    return card;
  }

  function renderTypingIndicator(convId) {
    const row = $('typing-indicator-row');
    const label = $('typing-who-label');
    if (!convId || !state.typingByConv.has(convId)) {
      row.classList.add('hidden');
      return;
    }
    const map = state.typingByConv.get(convId);
    const now = Date.now();
    const activeHandles = [];
    for (const [h, exp] of map.entries()) {
      if (exp > now) activeHandles.push(h);
      else map.delete(h);
    }
    if (activeHandles.length === 0) {
      row.classList.add('hidden');
      return;
    }
    row.classList.remove('hidden');
    label.textContent = activeHandles.length === 1
      ? `${state.accountsMap.get(activeHandles[0])?.display_name || '@' + activeHandles[0]} is typing...`
      : `${activeHandles.length} people typing...`;
  }

  // ---- Bubble Interactions (Tapback, Reply, Edit, Unsend) ----
  function attachBubbleInteractions(bubble, msg) {
    let holdTimer = null;
    bubble.addEventListener('pointerdown', (e) => {
      if (e.button === 2) return;
      holdTimer = setTimeout(() => {
        openTapbackPopover(msg);
      }, 450);
    });
    const clearHold = () => { if (holdTimer) clearTimeout(holdTimer); holdTimer = null; };
    bubble.addEventListener('pointerup', clearHold);
    bubble.addEventListener('pointercancel', clearHold);
    bubble.addEventListener('pointermove', clearHold);
    bubble.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openTapbackPopover(msg);
    });
    bubble.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      openTapbackPopover(msg);
    });
  }

  function openTapbackPopover(msg) {
    state.tapbackMsg = msg;
    $('tb-emoji-picker').classList.add('hidden');

    const menu = $('tb-actions-menu');
    menu.innerHTML = '';
    const actions = [];
    if (!msg.unsent) {
      actions.push({ label: '↩️ Reply', fn: () => startReplyTo(msg) });
      if (msg.body) {
        actions.push({ label: '📋 Copy Text', fn: () => navigator.clipboard?.writeText(msg.body) });
      }
      if (msg.scheduled_for && msg.sender_handle === state.me.handle) {
        actions.push({ label: '🚀 Send Right Now', fn: () => store.dispatchScheduledNow(msg).then(() => syncAllData()) });
      }
      if (msg.sender_handle === state.me.handle && msg.kind === 'text') {
        actions.push({ label: '✏️ Edit Message', fn: () => startEditingMessage(msg) });
      }
      if (msg.screen_effect) {
        actions.push({ label: '✨ Replay Screen Effect', fn: () => screenFx?.play(msg.screen_effect, msg.body || 'iMessage') });
      }
      if (msg.sender_handle === state.me.handle) {
        actions.push({ label: '🗑️ Unsend Message', danger: true, fn: () => store.unsendMessage(msg.id).then(() => syncAllData()) });
      }
    }

    for (const a of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tb-action-btn ${a.danger ? 'danger' : ''}`;
      btn.textContent = a.label;
      btn.addEventListener('click', () => {
        closeTapbackPopover();
        a.fn();
      });
      menu.appendChild(btn);
    }

    $('tapback-backdrop').classList.remove('hidden');
  }

  function closeTapbackPopover() {
    $('tapback-backdrop').classList.add('hidden');
    state.tapbackMsg = null;
  }

  // ---- Composer Actions ----
  function updateContextBar() {
    const bar = $('composer-context-bar');
    if (state.editingMsg) {
      bar.classList.remove('hidden');
      $('context-bar-title').textContent = 'Editing Message';
      $('context-bar-preview').textContent = state.editingMsg.body;
    } else if (state.replyToMsg) {
      bar.classList.remove('hidden');
      const who = state.accountsMap.get(state.replyToMsg.sender_handle)?.display_name || `@${state.replyToMsg.sender_handle}`;
      $('context-bar-title').textContent = `Replying to ${who}`;
      $('context-bar-preview').textContent = getMsgPreviewText(state.replyToMsg);
    } else if (state.pendingBubbleEffect || state.pendingScreenEffect || state.pendingTextEffect) {
      bar.classList.remove('hidden');
      $('context-bar-title').textContent = 'Active Effect Attached';
      const parts = [
        state.pendingBubbleEffect ? `Bubble: ${state.pendingBubbleEffect}` : '',
        state.pendingScreenEffect ? `Screen: ${state.pendingScreenEffect}` : '',
        state.pendingTextEffect ? `Text: ${state.pendingTextEffect}` : ''
      ].filter(Boolean);
      $('context-bar-preview').textContent = parts.join(' · ');
    } else {
      bar.classList.add('hidden');
    }
  }

  function startReplyTo(msg) {
    state.editingMsg = null;
    state.replyToMsg = msg;
    updateContextBar();
    $('msg-input').focus();
  }

  function startEditingMessage(msg) {
    state.replyToMsg = null;
    state.editingMsg = msg;
    $('msg-input').value = msg.body || '';
    updateComposerButtons();
    updateContextBar();
    $('msg-input').focus();
  }

  function clearComposerContext() {
    state.replyToMsg = null;
    state.editingMsg = null;
    state.pendingBubbleEffect = '';
    state.pendingScreenEffect = '';
    state.pendingTextEffect = '';
    document.querySelectorAll('.fmt-fx-chip').forEach((c) => c.classList.remove('active'));
    updateContextBar();
  }

  function updateComposerButtons() {
    const hasText = $('msg-input').value.trim().length > 0;
    $('btn-send').classList.toggle('hidden', !hasText);
    $('btn-mic-start').classList.toggle('hidden', hasText);
  }

  async function handleSendText() {
    const conv = state.conversations.find((c) => c.id === state.activeConvId);
    if (!conv) return;
    const body = $('msg-input').value.trim();
    if (!body) return;

    const richSpans = state.pendingTextEffect ? [{ type: 'textEffect', effect: state.pendingTextEffect }] : [];
    const replyId = state.replyToMsg ? state.replyToMsg.id : '';
    const bubbleEf = state.pendingBubbleEffect;
    const screenEf = state.pendingScreenEffect;

    if (state.editingMsg) {
      const target = state.editingMsg;
      $('msg-input').value = '';
      clearComposerContext();
      updateComposerButtons();
      await store.editMessage(target, body, richSpans);
      await syncAllData();
      return;
    }

    $('msg-input').value = '';
    $('msg-input').style.height = 'auto';
    clearComposerContext();
    updateComposerButtons();
    store.sendTypingSignal(conv.id, state.me.handle, false);

    if (state.prefs.soundEnabled) sounds.playSend();
    if (screenEf) screenFx?.play(screenEf, body);
    if (bubbleEf === 'slam' && state.prefs.soundEnabled) sounds.playImpact();

    const sent = await store.sendMessage({
      conversationId: conv.id,
      senderHandle: state.me.handle,
      kind: 'text',
      body,
      richSpans,
      replyToId: replyId,
      bubbleEffect: bubbleEf,
      screenEffect: screenEf
    });
    state.seenMessageIds.add(sent.id);
    await syncAllData();

    // Helpful built-in assistant auto-reply ONLY in Local Mode when messaging @messages.assistant
    if (store.mode === 'local' && conv.type === 'dm' && conv.members.includes('messages.assistant')) {
      triggerAssistantDemoReply(conv.id, body, sent);
    }
  }

  function triggerAssistantDemoReply(convId, body, userMsg) {
    setTimeout(() => {
      if (!state.typingByConv.has(convId)) state.typingByConv.set(convId, new Map());
      state.typingByConv.get(convId).set('messages.assistant', Date.now() + 1800);
      renderTypingIndicator(convId);
    }, 350);

    setTimeout(async () => {
      state.typingByConv.get(convId)?.delete('messages.assistant');
      const lower = body.toLowerCase();
      let reply = 'Got it! Try long-pressing any bubble for iOS 18 Tapbacks, clicking ✨ for Confetti/Fireworks, or clicking + for Polls & Sketch.';
      let screenEf = '';
      if (lower.includes('confetti') || lower.includes('party')) { reply = 'Sending Confetti your way! 🎊'; screenEf = 'confetti'; }
      else if (lower.includes('firework')) { reply = 'Light up the sky! 🎆'; screenEf = 'fireworks'; }
      else if (lower.includes('love') || lower.includes('heart')) { reply = 'Sending Love! ❤️'; screenEf = 'love'; }
      else if (lower.includes('balloon')) { reply = 'Here come the balloons! 🎈'; screenEf = 'balloons'; }

      if (Math.random() > 0.35) {
        await store.toggleReaction(userMsg, '❤️', 'messages.assistant');
      }
      await store.sendMessage({
        conversationId: convId,
        senderHandle: 'messages.assistant',
        kind: 'text',
        body: reply,
        screenEffect: screenEf
      });
      await syncAllData();
    }, 1500);
  }

  // ---- Navigation, Pinning, Info Drawer ----
  async function openConversation(convId) {
    state.activeConvId = convId;
    $('app-shell').classList.add('mobile-in-chat');
    if (state.prefs?.unreadManualIds?.includes(convId)) {
      state.prefs.unreadManualIds = state.prefs.unreadManualIds.filter((id) => id !== convId);
      store.savePrefs(state.me.handle, state.prefs);
    }
    const msgs = state.messagesByConv.get(convId) || [];
    await store.markMessagesRead(msgs, state.me.handle);
    renderAll();
    const scrollEl = $('message-scroll');
    scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  function togglePin(convId) {
    const pinned = state.prefs.pinnedIds;
    if (pinned.includes(convId)) {
      state.prefs.pinnedIds = pinned.filter((id) => id !== convId);
    } else {
      if (pinned.length >= 9) pinned.pop();
      state.prefs.pinnedIds = [convId, ...pinned];
    }
    store.savePrefs(state.me.handle, state.prefs);
    renderAll();
  }

  function renderInfoDrawer() {
    const conv = state.conversations.find((c) => c.id === state.activeConvId);
    const box = $('info-drawer-content');
    if (!conv) {
      box.innerHTML = '';
      return;
    }
    const meta = getConversationMeta(conv);
    const isPinned = state.prefs.pinnedIds.includes(conv.id);
    const isMuted = state.prefs.mutedIds.includes(conv.id);

    box.innerHTML = `
      <div class="info-hero">
        <div id="info-hero-avatar" class="avatar-xl"></div>
        <strong style="font-size:18px;">${escapeHtml(meta.name)}</strong>
        <span style="font-size:13px;color:var(--blue);">${escapeHtml(meta.sub)}</span>
      </div>

      <div class="info-section-card">
        <h4>Conversation Controls</h4>
        <label class="ios-switch-row">
          <span>Pin to Top Grid</span>
          <input type="checkbox" id="info-toggle-pin" ${isPinned ? 'checked' : ''}>
        </label>
        <label class="ios-switch-row">
          <span>Hide Alerts (Mute)</span>
          <input type="checkbox" id="info-toggle-mute" ${isMuted ? 'checked' : ''}>
        </label>
        <button type="button" class="ios-secondary-btn" id="info-mark-unread">Mark as Unread</button>
      </div>

      <div class="info-section-card">
        <h4>Chat Wallpaper (iPadOS 26)</h4>
        <div class="wallpaper-swatches">
          ${['classic','sky','aurora','sunset','midnight','rose'].map((w) => `
            <button type="button" class="wp-chip ${(conv.wallpaper || 'classic') === w ? 'active' : ''}" data-wp="${w}">${w[0].toUpperCase() + w.slice(1)}</button>
          `).join('')}
        </div>
      </div>

      ${conv.type === 'group' ? `
        <div class="info-section-card">
          <h4>Group Settings</h4>
          <label class="ios-field">
            <span>Group Name</span>
            <input type="text" id="info-group-name" value="${escapeHtml(conv.name || '')}" placeholder="Group name">
          </label>
          <button type="button" class="ios-primary-btn" id="info-save-group-name" style="padding:8px 12px;font-size:13px;">Rename Group</button>
          <div class="ios-field" style="margin-top:6px;">
            <span>Add Member (@handle)</span>
            <div style="display:flex;gap:6px;">
              <input type="text" id="info-add-member" placeholder="@handle">
              <button type="button" class="ios-secondary-btn" id="info-add-member-btn">Add</button>
            </div>
          </div>
          <h4>Members (${conv.members.length})</h4>
          <div id="info-members-list" style="display:flex;flex-direction:column;gap:6px;"></div>
          <button type="button" class="ios-danger-btn" id="info-leave-group">Leave Group</button>
        </div>
      ` : ''}
    `;

    renderAvatarInto($('info-hero-avatar'), meta);

    $('info-toggle-pin').addEventListener('change', () => togglePin(conv.id));
    $('info-toggle-mute').addEventListener('change', (e) => {
      if (e.target.checked) {
        if (!state.prefs.mutedIds.includes(conv.id)) state.prefs.mutedIds.push(conv.id);
      } else {
        state.prefs.mutedIds = state.prefs.mutedIds.filter((x) => x !== conv.id);
      }
      store.savePrefs(state.me.handle, state.prefs);
      renderPinnedAndList();
    });
    $('info-mark-unread').addEventListener('click', () => {
      if (!state.prefs.unreadManualIds.includes(conv.id)) state.prefs.unreadManualIds.push(conv.id);
      store.savePrefs(state.me.handle, state.prefs);
      state.activeConvId = null;
      $('info-drawer').classList.add('hidden');
      $('app-shell').classList.remove('mobile-in-chat');
      renderAll();
    });

    box.querySelectorAll('.wp-chip').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await store.updateConversation(conv.id, { wallpaper: btn.dataset.wp });
        await syncAllData();
      });
    });

    if (conv.type === 'group') {
      const mList = $('info-members-list');
      for (const h of conv.members) {
        const acc = state.accountsMap.get(h);
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-size:13px;';
        row.innerHTML = `<span><strong>${escapeHtml(acc?.display_name || '@' + h)}</strong> <small style="color:var(--text-tertiary);">@${escapeHtml(h)}</small></span>`;
        mList.appendChild(row);
      }

      $('info-save-group-name').addEventListener('click', async () => {
        const newName = $('info-group-name').value.trim();
        await store.updateConversation(conv.id, { name: newName });
        await store.sendMessage({
          conversationId: conv.id,
          senderHandle: state.me.handle,
          kind: 'system',
          body: `${state.me.display_name} renamed the group to "${newName || 'Group'}"`
        });
        await syncAllData();
      });

      $('info-add-member-btn').addEventListener('click', async () => {
        const targetH = normalizeHandle($('info-add-member').value);
        if (!targetH) return;
        const acc = await store.getAccount(targetH);
        if (!acc) return alert(`Handle @${targetH} not found.`);
        if (conv.members.includes(targetH)) return;
        const nextMembers = [...conv.members, targetH];
        await store.updateConversation(conv.id, { members: nextMembers });
        await store.sendMessage({
          conversationId: conv.id,
          senderHandle: state.me.handle,
          kind: 'system',
          body: `${state.me.display_name} added @${targetH} to the group`
        });
        await syncAllData();
      });

      $('info-leave-group').addEventListener('click', async () => {
        const nextMembers = conv.members.filter((h) => h !== state.me.handle);
        await store.sendMessage({
          conversationId: conv.id,
          senderHandle: state.me.handle,
          kind: 'system',
          body: `${state.me.display_name} left the conversation`
        });
        await store.updateConversation(conv.id, { members: nextMembers });
        state.activeConvId = null;
        $('info-drawer').classList.add('hidden');
        await syncAllData();
      });
    }
  }

  // ---- Modals ----
  function openModal(modalId) {
    $('modal-backdrop').classList.remove('hidden');
    document.querySelectorAll('#modal-backdrop > div').forEach((m) => m.classList.add('hidden'));
    $(modalId).classList.remove('hidden');
  }

  function closeAllModals() {
    $('modal-backdrop').classList.add('hidden');
    document.querySelectorAll('#modal-backdrop > div').forEach((m) => m.classList.add('hidden'));
  }

  function openComposeModal(mode = 'dm') {
    state.composeMode = mode;
    state.composeSelectedHandles = [];
    $('compose-modal-title').textContent = mode === 'group' ? 'New Group Chat' : 'New Message';
    $('group-name-wrap').classList.toggle('hidden', mode !== 'group');
    $('compose-handle-input').value = '';
    $('compose-error').textContent = '';
    renderComposeDirectory();
    openModal('modal-compose');
    setTimeout(() => $('compose-handle-input').focus(), 60);
  }

  function renderComposeDirectory() {
    const q = $('compose-handle-input').value.trim().toLowerCase().replace(/^@+/, '');
    const chipsEl = $('compose-selected-chips');
    chipsEl.innerHTML = '';
    for (const h of state.composeSelectedHandles) {
      const chip = document.createElement('span');
      chip.className = 'handle-chip';
      chip.innerHTML = `@${escapeHtml(h)} <button type="button">✕</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        state.composeSelectedHandles = state.composeSelectedHandles.filter((x) => x !== h);
        renderComposeDirectory();
      });
      chipsEl.appendChild(chip);
    }

    const dirEl = $('compose-directory');
    dirEl.innerHTML = '';
    const candidates = state.accountsList.filter((a) => {
      if (a.handle === state.me.handle) return false;
      if (!q) return true;
      return a.handle.includes(q) || a.display_name.toLowerCase().includes(q) || a.username.includes(q);
    });

    if (candidates.length === 0) {
      dirEl.innerHTML = '<div style="font-size:13px;color:var(--text-tertiary);padding:10px;">No matching @handles found.</div>';
      return;
    }

    for (const acc of candidates) {
      const selected = state.composeSelectedHandles.includes(acc.handle);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dir-row';
      btn.innerHTML = `
        <div class="avatar-sm"></div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:600;font-size:14px;">${escapeHtml(acc.display_name)}</div>
          <div style="font-size:12px;color:var(--blue);">@${escapeHtml(acc.handle)}</div>
        </div>
        <span>${selected ? '✓' : '+'}</span>
      `;
      renderAvatarInto(btn.querySelector('.avatar-sm'), {
        name: acc.display_name,
        color: acc.avatar_color,
        emoji: acc.avatar_emoji,
        url: acc.avatar_url
      });
      btn.addEventListener('click', async () => {
        if (state.composeMode === 'dm') {
          const conv = await store.getOrCreateDM(state.me.handle, acc.handle);
          closeAllModals();
          await syncAllData();
          await openConversation(conv.id);
        } else {
          if (selected) {
            state.composeSelectedHandles = state.composeSelectedHandles.filter((x) => x !== acc.handle);
          } else {
            state.composeSelectedHandles.push(acc.handle);
          }
          renderComposeDirectory();
        }
      });
      dirEl.appendChild(btn);
    }
  }

  // ---- Audio Recorder ----
  async function startAudioRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Microphone recording requires HTTPS (like GitHub Pages) or localhost.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      state.mediaRecorder = rec;
      state.recChunks = [];
      state.recStartedAt = Date.now();
      rec.ondataavailable = (e) => { if (e.data.size > 0) state.recChunks.push(e.data); };
      rec.start();

      $('audio-recorder-bar').classList.remove('hidden');
      const wf = $('rec-waveform');
      wf.innerHTML = Array.from({ length: 22 }, () => '<span></span>').join('');
      state.recTimerId = setInterval(() => {
        const sec = Math.floor((Date.now() - state.recStartedAt) / 1000);
        $('rec-timer').textContent = `0:${String(sec).padStart(2, '0')}`;
        wf.querySelectorAll('span').forEach((bar) => {
          bar.style.height = `${20 + Math.floor(Math.random() * 80)}%`;
        });
      }, 150);
    } catch (err) {
      alert('Microphone access denied: ' + err.message);
    }
  }

  function stopAudioRecording(send = false) {
    clearInterval(state.recTimerId);
    $('audio-recorder-bar').classList.add('hidden');
    const rec = state.mediaRecorder;
    state.mediaRecorder = null;
    if (!rec) return;

    rec.onstop = async () => {
      rec.stream.getTracks().forEach((t) => t.stop());
      if (!send || !state.activeConvId) return;
      const blob = new Blob(state.recChunks, { type: rec.mimeType || 'audio/webm' });
      const dataUrl = await blobToDataUrl(blob);
      const durationSec = Math.max(1, Math.round((Date.now() - state.recStartedAt) / 1000));
      if (state.prefs.soundEnabled) sounds.playSend();
      await store.sendMessage({
        conversationId: state.activeConvId,
        senderHandle: state.me.handle,
        kind: 'audio',
        mediaData: dataUrl,
        payload: { durationSec }
      });
      await syncAllData();
    };
    if (rec.state !== 'inactive') rec.stop();
  }

  // ---- Sketch Pad (Apple Pencil & Finger Touch) ----
  function initSketchCanvas() {
    const canvas = $('sketch-canvas');
    const ctx = canvas.getContext('2d');
    let drawing = false;
    let color = '#007AFF';

    ctx.fillStyle = '#111111';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    document.querySelectorAll('.sketch-tools .swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.sketch-tools .swatch').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        color = btn.dataset.ink;
      });
    });

    $('btn-sketch-clear').addEventListener('click', () => {
      ctx.fillStyle = '#111111';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    });

    function pos(e) {
      const r = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) / r.width) * canvas.width,
        y: ((e.clientY - r.top) / r.height) * canvas.height
      };
    }

    canvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      canvas.setPointerCapture(e.pointerId);
      const p = pos(e);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e);
      ctx.strokeStyle = color;
      ctx.lineWidth = e.pressure ? Math.max(2.5, e.pressure * 9) : 5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    });

    canvas.addEventListener('pointerup', () => { drawing = false; });
    canvas.addEventListener('pointercancel', () => { drawing = false; });

    $('btn-sketch-send').addEventListener('click', async () => {
      if (!state.activeConvId) return;
      const dataUrl = canvas.toDataURL('image/png');
      closeAllModals();
      if (state.prefs.soundEnabled) sounds.playSend();
      await store.sendMessage({
        conversationId: state.activeConvId,
        senderHandle: state.me.handle,
        kind: 'sketch',
        mediaData: dataUrl
      });
      ctx.fillStyle = '#111111';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await syncAllData();
    });
  }

  // ---- Auth Entry & Boot ----
  async function enterApp(account) {
    state.me = account;
    state.prefs = store.getPrefs(account.handle);
    applyTheme(state.prefs.theme);

    $('auth-screen').classList.add('hidden');
    $('app-shell').classList.remove('hidden');

    store.startRealtime(account.handle);
    requestNotificationPermission();

    await syncAllData({ initial: true });
    if (state.conversations.length > 0 && !state.activeConvId && window.innerWidth > 820) {
      await openConversation(state.conversations[0].id);
    } else if (store.mode === 'local' && state.conversations.length === 0) {
      // Auto-open helpful starter conversation in Local Mode so first-time launch feels alive
      const botConv = await store.getOrCreateDM(account.handle, 'messages.assistant');
      await store.sendMessage({
        conversationId: botConv.id,
        senderHandle: 'messages.assistant',
        kind: 'text',
        body: `Welcome to Messages, ${account.display_name}! Your handle is @${account.handle}. 🎉\n\nSend a message here, try + for Polls/Send Later/Sketch, or click ☁️ in the bottom-left to connect Supabase for live messaging across iPads on GitHub Pages!`
      });
      await syncAllData({ initial: true });
      await openConversation(botConv.id);
    }

    clearInterval(state.pollFallbackId);
    state.pollFallbackId = setInterval(() => {
      if (!document.hidden && state.me) syncAllData();
    }, 5500);

    clearInterval(state.schedulerId);
    state.schedulerId = setInterval(checkScheduledMessages, 2000);
  }

  function updateBackendBadge() {
    const pill = $('auth-backend-pill');
    if (!pill) return;
    if (store.mode === 'cloud') {
      pill.textContent = '☁️ Cloud Connected · Forever Cross-Device Sync';
      pill.classList.add('cloud');
    } else {
      pill.textContent = '📱 Local Device Mode · Tap Cloud Setup for Multi-iPad Sync';
      pill.classList.remove('cloud');
    }
  }

  function openCloudModal() {
    $('cloud-url').value = store.cloudConfig.supabaseUrl || '';
    $('cloud-key').value = store.cloudConfig.supabaseAnonKey || '';
    $('cloud-status-msg').textContent = '';
    $('cloud-status-msg').className = 'auth-error';
    openModal('modal-cloud');
  }

  function bindEvents() {
    // Auth Tabs
    document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('[data-auth-tab]').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        const mode = tab.dataset.authTab;
        $('signin-form').classList.toggle('hidden', mode !== 'signin');
        $('signup-form').classList.toggle('hidden', mode !== 'signup');
      });
    });

    // Signup avatar preview + swatches
    function refreshSignupAvatar() {
      renderAvatarInto($('signup-avatar-preview'), {
        name: $('signup-displayname').value || $('signup-handle').value || 'A',
        color: state.signupAvatarColor,
        emoji: $('signup-emoji').value.trim()
      });
    }
    $('signup-displayname').addEventListener('input', refreshSignupAvatar);
    $('signup-handle').addEventListener('input', async (e) => {
      refreshSignupAvatar();
      const hint = $('signup-handle-hint');
      const val = e.target.value;
      if (!val.trim()) {
        hint.textContent = '3–24 chars (letters, numbers, . _ -). Friends message this @handle.';
        hint.className = 'field-hint';
        return;
      }
      try {
        const res = await store.isHandleAvailable(val);
        hint.textContent = res.reason;
        hint.className = `field-hint ${res.ok ? 'ok' : 'bad'}`;
      } catch {
        hint.className = 'field-hint';
      }
    });
    $('signup-emoji').addEventListener('input', refreshSignupAvatar);
    document.querySelectorAll('#signup-color-swatches .swatch').forEach((sw) => {
      sw.addEventListener('click', () => {
        document.querySelectorAll('#signup-color-swatches .swatch').forEach((s) => s.classList.remove('active'));
        sw.classList.add('active');
        state.signupAvatarColor = sw.dataset.color;
        refreshSignupAvatar();
      });
    });

    // Sign In submit
    $('signin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('signin-error').textContent = '';
      try {
        const acc = await store.login({
          usernameOrHandle: $('signin-user').value,
          password: $('signin-pass').value
        });
        await enterApp(acc);
      } catch (err) {
        $('signin-error').textContent = err.message;
      }
    });

    // Sign Up submit
    $('signup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('signup-error').textContent = '';
      try {
        const acc = await store.register({
          username: $('signup-username').value,
          displayName: $('signup-displayname').value,
          handle: $('signup-handle').value,
          password: $('signup-pass').value,
          avatarColor: state.signupAvatarColor,
          avatarEmoji: $('signup-emoji').value.trim()
        });
        await enterApp(acc);
      } catch (err) {
        $('signup-error').textContent = err.message;
      }
    });

    // Sidebar actions
    $('btn-compose').addEventListener('click', () => openComposeModal('dm'));
    $('btn-edit-chats').addEventListener('click', () => {
      state.editSidebarMode = !state.editSidebarMode;
      $('sidebar').classList.toggle('edit-mode', state.editSidebarMode);
      $('btn-edit-chats').textContent = state.editSidebarMode ? 'Done' : 'Edit';
    });
    $('btn-welcome-new-dm').addEventListener('click', () => openComposeModal('dm'));
    $('btn-empty-compose').addEventListener('click', () => openComposeModal('dm'));
    $('btn-new-group').addEventListener('click', () => openComposeModal('group'));
    $('btn-welcome-new-group').addEventListener('click', () => openComposeModal('group'));
    $('btn-toggle-sidebar').addEventListener('click', () => $('app-shell').classList.toggle('sidebar-collapsed'));
    $('btn-mobile-back').addEventListener('click', () => {
      $('app-shell').classList.remove('mobile-in-chat');
    });

    $('chat-search').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderPinnedAndList();
    });

    document.querySelectorAll('.filter-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        state.filter = pill.dataset.filter;
        renderPinnedAndList();
      });
    });

    // Compose Modal controls
    $('compose-handle-input').addEventListener('input', renderComposeDirectory);
    $('btn-compose-go').addEventListener('click', async () => {
      $('compose-error').textContent = '';
      try {
        if (state.composeMode === 'dm') {
          const h = normalizeHandle($('compose-handle-input').value || state.composeSelectedHandles[0]);
          const conv = await store.getOrCreateDM(state.me.handle, h);
          closeAllModals();
          await syncAllData();
          await openConversation(conv.id);
        } else {
          const typed = normalizeHandle($('compose-handle-input').value);
          const list = [...state.composeSelectedHandles];
          if (typed) list.push(typed);
          const conv = await store.createGroup({
            name: $('compose-group-name').value,
            members: list,
            creatorHandle: state.me.handle,
            avatarColor: $('compose-group-color').value,
            avatarEmoji: $('compose-group-emoji').value.trim() || '👥'
          });
          await store.sendMessage({
            conversationId: conv.id,
            senderHandle: state.me.handle,
            kind: 'system',
            body: `${state.me.display_name} created the group`
          });
          closeAllModals();
          await syncAllData();
          await openConversation(conv.id);
        }
      } catch (err) {
        $('compose-error').textContent = err.message;
      }
    });

    // Composer Input
    const inputEl = $('msg-input');
    inputEl.addEventListener('input', () => {
      inputEl.style.height = 'auto';
      inputEl.style.height = Math.min(130, inputEl.scrollHeight) + 'px';
      updateComposerButtons();
      if (state.activeConvId && Date.now() - state.lastTypingSentAt > 1500) {
        state.lastTypingSentAt = Date.now();
        store.sendTypingSignal(state.activeConvId, state.me.handle, true);
      }
    });

    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSendText();
      } else if (e.key === 'ArrowUp' && !inputEl.value && state.activeConvId) {
        const msgs = state.messagesByConv.get(state.activeConvId) || [];
        const lastMine = [...msgs].reverse().find((m) => m.sender_handle === state.me.handle && m.kind === 'text' && !m.unsent);
        if (lastMine) startEditingMessage(lastMine);
      }
    });

    // Paste image directly into composer
    inputEl.addEventListener('paste', async (e) => {
      const items = e.clipboardData?.items;
      if (!items || !state.activeConvId) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            const dataUrl = await compressImageFile(file);
            await store.sendMessage({ conversationId: state.activeConvId, senderHandle: state.me.handle, kind: 'image', mediaData: dataUrl });
            await syncAllData();
          }
        }
      }
    });

    $('btn-send').addEventListener('click', handleSendText);
    $('btn-clear-context').addEventListener('click', clearComposerContext);

    // Formatting & Inline Text Effects Bar
    $('btn-toggle-format').addEventListener('click', () => {
      $('text-format-bar').classList.toggle('hidden');
      $('btn-toggle-format').classList.toggle('active');
    });

    document.querySelectorAll('.fmt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const map = { bold: '**', italic: '*', underline: '__', strike: '~~' };
        const wrap = map[btn.dataset.fmt] || '';
        const start = inputEl.selectionStart;
        const end = inputEl.selectionEnd;
        const val = inputEl.value;
        const sel = val.slice(start, end) || 'text';
        inputEl.value = val.slice(0, start) + wrap + sel + wrap + val.slice(end);
        updateComposerButtons();
        inputEl.focus();
      });
    });

    document.querySelectorAll('.fmt-fx-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const fx = chip.dataset.textfx;
        if (state.pendingTextEffect === fx) {
          state.pendingTextEffect = '';
          chip.classList.remove('active');
        } else {
          document.querySelectorAll('.fmt-fx-chip').forEach((c) => c.classList.remove('active'));
          state.pendingTextEffect = fx;
          chip.classList.add('active');
        }
        updateContextBar();
      });
    });

    // "+" Apps Drawer
    $('btn-apps-plus').addEventListener('click', () => {
      $('apps-drawer').classList.toggle('hidden');
      $('btn-apps-plus').classList.toggle('open');
    });
    const closeApps = () => {
      $('apps-drawer').classList.add('hidden');
      $('btn-apps-plus').classList.remove('open');
    };

    $('btn-toggle-effects').addEventListener('click', () => openModal('modal-effects'));
    $('app-tile-effects').addEventListener('click', () => { closeApps(); openModal('modal-effects'); });

    document.querySelectorAll('[data-ef-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('[data-ef-tab]').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        const kind = tab.dataset.efTab;
        $('ef-list-bubble').classList.toggle('hidden', kind !== 'bubble');
        $('ef-list-screen').classList.toggle('hidden', kind !== 'screen');
      });
    });

    document.querySelectorAll('[data-bubble-ef]').forEach((card) => {
      card.addEventListener('click', () => {
        state.pendingBubbleEffect = card.dataset.bubbleEf;
        updateContextBar();
        closeAllModals();
      });
    });

    document.querySelectorAll('[data-screen-ef]').forEach((card) => {
      card.addEventListener('click', () => {
        state.pendingScreenEffect = card.dataset.screenEf;
        screenFx?.play(state.pendingScreenEffect, inputEl.value || 'Preview');
        updateContextBar();
        closeAllModals();
      });
    });

    $('btn-effect-clear').addEventListener('click', () => {
      state.pendingBubbleEffect = '';
      state.pendingScreenEffect = '';
      updateContextBar();
      closeAllModals();
    });

    // Photos
    $('app-tile-photo').addEventListener('click', () => {
      closeApps();
      $('photo-file-input').click();
    });
    $('photo-file-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !state.activeConvId) return;
      const dataUrl = await compressImageFile(file);
      if (state.prefs.soundEnabled) sounds.playSend();
      await store.sendMessage({ conversationId: state.activeConvId, senderHandle: state.me.handle, kind: 'image', mediaData: dataUrl });
      await syncAllData();
    });

    // Audio
    $('btn-mic-start').addEventListener('click', startAudioRecording);
    $('app-tile-audio').addEventListener('click', () => { closeApps(); startAudioRecording(); });
    $('btn-cancel-audio').addEventListener('click', () => stopAudioRecording(false));
    $('btn-send-audio').addEventListener('click', () => stopAudioRecording(true));

    // Send Later
    $('app-tile-later').addEventListener('click', () => {
      closeApps();
      const dt = new Date(Date.now() + 15 * 60000);
      dt.setMinutes(dt.getMinutes() - dt.getTimezoneOffset());
      $('later-datetime').value = dt.toISOString().slice(0, 16);
      $('later-body').value = $('msg-input').value;
      openModal('modal-later');
    });
    document.querySelectorAll('#modal-later .preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const mins = Number(chip.dataset.mins || 15);
        const dt = new Date(Date.now() + mins * 60000);
        dt.setMinutes(dt.getMinutes() - dt.getTimezoneOffset());
        $('later-datetime').value = dt.toISOString().slice(0, 16);
      });
    });
    $('btn-later-confirm').addEventListener('click', async () => {
      if (!state.activeConvId) return;
      const ts = new Date($('later-datetime').value).getTime();
      const body = $('later-body').value.trim();
      if (!ts || !body) return;
      closeAllModals();
      $('msg-input').value = '';
      updateComposerButtons();
      await store.sendMessage({
        conversationId: state.activeConvId,
        senderHandle: state.me.handle,
        kind: 'text',
        body,
        scheduledFor: ts
      });
      await syncAllData();
    });

    // Poll
    $('app-tile-poll').addEventListener('click', () => {
      closeApps();
      $('poll-question').value = '';
      openModal('modal-poll');
    });
    $('btn-poll-add-opt').addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'poll-opt-input';
      inp.placeholder = `Option ${$('poll-options-wrap').children.length + 1}`;
      $('poll-options-wrap').appendChild(inp);
    });
    $('btn-poll-send').addEventListener('click', async () => {
      if (!state.activeConvId) return;
      const question = $('poll-question').value.trim();
      const options = Array.from(document.querySelectorAll('.poll-opt-input')).map((i) => i.value.trim()).filter(Boolean);
      if (!question || options.length < 2) return alert('Enter a question and at least 2 choices.');
      closeAllModals();
      if (state.prefs.soundEnabled) sounds.playSend();
      await store.sendMessage({
        conversationId: state.activeConvId,
        senderHandle: state.me.handle,
        kind: 'poll',
        body: question,
        payload: { question, options, allowMultiple: $('poll-multi').checked, votes: {} }
      });
      await syncAllData();
    });

    // Check In
    $('app-tile-checkin').addEventListener('click', () => { closeApps(); openModal('modal-checkin'); });
    $('btn-checkin-send').addEventListener('click', async () => {
      if (!state.activeConvId) return;
      const dest = $('checkin-dest').value.trim() || 'Shared Destination';
      closeAllModals();
      if (state.prefs.soundEnabled) sounds.playSend();
      await store.sendMessage({
        conversationId: state.activeConvId,
        senderHandle: state.me.handle,
        kind: 'checkin',
        body: `Check In: ${dest}`,
        payload: { destination: dest, status: $('checkin-status').value, etaMinutes: Number($('checkin-eta').value) || 15 }
      });
      await syncAllData();
    });

    // Sketch & Stickers
    $('app-tile-sketch').addEventListener('click', () => { closeApps(); openModal('modal-sketch'); });
    $('app-tile-stickers').addEventListener('click', () => { closeApps(); openModal('modal-stickers'); });

    const stGrid = $('stickers-grid');
    STICKERS.forEach((em) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sticker-tile';
      b.textContent = em;
      b.addEventListener('click', async () => {
        if (!state.activeConvId) return;
        closeAllModals();
        if (state.prefs.soundEnabled) sounds.playSend();
        await store.sendMessage({ conversationId: state.activeConvId, senderHandle: state.me.handle, kind: 'sticker', body: em });
        await syncAllData();
      });
      stGrid.appendChild(b);
    });

    // Tapback Popover events
    document.querySelectorAll('#tapback-pill .tb-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const msg = state.tapbackMsg;
        closeTapbackPopover();
        if (!msg) return;
        if (state.prefs.soundEnabled) sounds.playTapback();
        await store.toggleReaction(msg, btn.dataset.emoji, state.me.handle);
        await syncAllData();
      });
    });

    const tbPicker = $('tb-emoji-picker');
    FULL_EMOJIS.forEach((em) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tb-emoji-item';
      b.textContent = em;
      b.addEventListener('click', async () => {
        const msg = state.tapbackMsg;
        closeTapbackPopover();
        if (!msg) return;
        if (state.prefs.soundEnabled) sounds.playTapback();
        await store.toggleReaction(msg, em, state.me.handle);
        await syncAllData();
      });
      tbPicker.appendChild(b);
    });

    $('btn-tb-any-emoji').addEventListener('click', () => tbPicker.classList.toggle('hidden'));
    $('tapback-backdrop').addEventListener('click', (e) => {
      if (e.target === $('tapback-backdrop')) closeTapbackPopover();
    });

    // Chat Details / Info Drawer & FaceTime Ping
    const toggleInfo = () => {
      $('info-drawer').classList.toggle('hidden');
      if (!$('info-drawer').classList.contains('hidden')) renderInfoDrawer();
    };
    $('btn-open-chat-info').addEventListener('click', toggleInfo);
    $('btn-chat-info-icon').addEventListener('click', toggleInfo);
    $('btn-close-info').addEventListener('click', () => $('info-drawer').classList.add('hidden'));

    $('btn-facetime-sim').addEventListener('click', async () => {
      if (!state.activeConvId) return;
      await store.sendMessage({
        conversationId: state.activeConvId,
        senderHandle: state.me.handle,
        kind: 'system',
        body: `📹 ${state.me.display_name} started a FaceTime video ring`
      });
      await syncAllData();
    });

    // Profile & Preferences
    $('btn-open-profile').addEventListener('click', () => {
      renderAvatarInto($('profile-avatar-preview'), {
        name: state.me.display_name,
        color: state.me.avatar_color,
        emoji: state.me.avatar_emoji,
        url: state.me.avatar_url
      });
      $('profile-handle-badge').textContent = `@${state.me.handle} · username: ${state.me.username}`;
      $('profile-display-name').value = state.me.display_name;
      $('profile-emoji').value = state.me.avatar_emoji || '';
      $('profile-bio').value = state.me.bio || '';
      $('pref-sounds').checked = state.prefs.soundEnabled;
      $('pref-notifs').checked = state.prefs.notificationsEnabled;
      $('pref-dnd').checked = state.prefs.dndEnabled;
      openModal('modal-profile');
    });

    $('btn-upload-avatar').addEventListener('click', () => $('profile-photo-input').click());
    $('profile-photo-input').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (!f) return;
      const url = await compressImageFile(f, 320, 0.8);
      await store.updateProfile(state.me.handle, { avatar_url: url });
      state.me.avatar_url = url;
      renderAvatarInto($('profile-avatar-preview'), { name: state.me.display_name, color: state.me.avatar_color, url });
      await syncAllData();
    });

    $('btn-profile-save').addEventListener('click', async () => {
      const updated = await store.updateProfile(state.me.handle, {
        display_name: $('profile-display-name').value.trim() || state.me.display_name,
        avatar_emoji: $('profile-emoji').value.trim(),
        bio: $('profile-bio').value.trim()
      });
      if (updated) state.me = { ...state.me, ...updated };
      state.prefs.soundEnabled = $('pref-sounds').checked;
      state.prefs.notificationsEnabled = $('pref-notifs').checked;
      state.prefs.dndEnabled = $('pref-dnd').checked;
      store.savePrefs(state.me.handle, state.prefs);
      if (state.prefs.notificationsEnabled) requestNotificationPermission();
      closeAllModals();
      renderAll();
    });

    $('btn-signout').addEventListener('click', () => {
      store.setSession(null);
      store.teardownRealtime();
      clearInterval(state.pollFallbackId);
      clearInterval(state.schedulerId);
      state.me = null;
      state.activeConvId = null;
      closeAllModals();
      $('app-shell').classList.add('hidden');
      $('auth-screen').classList.remove('hidden');
    });

    // Footer Theme, Bell, Cloud Setup
    $('btn-theme-toggle').addEventListener('click', () => {
      const order = ['auto', 'light', 'dark'];
      const next = order[(order.indexOf(state.prefs.theme || 'auto') + 1) % order.length];
      state.prefs.theme = next;
      store.savePrefs(state.me.handle, state.prefs);
      applyTheme(next);
    });

    $('btn-notif-bell').addEventListener('click', () => {
      state.prefs.dndEnabled = !state.prefs.dndEnabled;
      store.savePrefs(state.me.handle, state.prefs);
      renderHeaderAndProfile();
      showInAppBanner(state.activeConvId, 'Focus Status', state.prefs.dndEnabled ? 'Do Not Disturb is ON' : 'Notifications & Sounds are ON', state.me);
    });

    $('btn-cloud-setup').addEventListener('click', openCloudModal);
    $('btn-open-cloud-from-auth').addEventListener('click', openCloudModal);

    $('btn-copy-sql').addEventListener('click', async () => {
      await navigator.clipboard?.writeText(EMBEDDED_SQL);
      const st = $('cloud-status-msg');
      st.textContent = 'Copied supabase-schema.sql! Paste it into Supabase SQL Editor and click Run.';
      st.className = 'auth-error ok';
    });

    $('btn-copy-config').addEventListener('click', async () => {
      const u = $('cloud-url').value.trim();
      const k = $('cloud-key').value.trim();
      const code = `window.APPLE_MESSAGES_CONFIG = {\n  appName: 'Messages',\n  supabaseUrl: '${u}',\n  supabaseAnonKey: '${k}'\n};`;
      await navigator.clipboard?.writeText(code);
      const st = $('cloud-status-msg');
      st.textContent = 'Copied config.js snippet!';
      st.className = 'auth-error ok';
    });

    $('btn-cloud-save').addEventListener('click', async () => {
      const url = $('cloud-url').value.trim();
      const key = $('cloud-key').value.trim();
      const st = $('cloud-status-msg');
      st.textContent = 'Testing connection...';
      st.className = 'auth-error';
      try {
        await store.testCloudConnection(url, key);
        store.saveCloudConfig(url, key);
        updateBackendBadge();
        st.textContent = 'Connected to Supabase! Reloading into Cloud Mode...';
        st.className = 'auth-error ok';
        setTimeout(() => window.location.reload(), 900);
      } catch (err) {
        st.textContent = err.message;
        st.className = 'auth-error';
      }
    });

    $('btn-cloud-reset').addEventListener('click', () => {
      store.clearCloudConfig();
      store.setSession(null);
      window.location.reload();
    });

    // In-App Banner click & close
    $('inapp-notif').addEventListener('click', (e) => {
      if (e.target === $('inapp-notif-close')) return;
      $('inapp-notif').classList.remove('show');
      if (state.notifConvId) openConversation(state.notifConvId);
    });
    $('inapp-notif-close').addEventListener('click', (e) => {
      e.stopPropagation();
      $('inapp-notif').classList.remove('show');
    });

    // Modal closing & global Magic Keyboard shortcuts for iPad
    document.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeAllModals));
    $('modal-backdrop').addEventListener('click', (e) => {
      if (e.target === $('modal-backdrop')) closeAllModals();
    });

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        $('chat-search')?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n' && state.me) {
        e.preventDefault();
        openComposeModal('dm');
      } else if (e.key === 'Escape') {
        closeAllModals();
        closeTapbackPopover();
        closeApps();
      }
    });

    // Live sync hooks
    store.onSync(() => { if (state.me) syncAllData(); });
    store.onTyping((payload) => {
      if (!state.me || !payload || !payload.conversationId) return;
      if (!state.typingByConv.has(payload.conversationId)) {
        state.typingByConv.set(payload.conversationId, new Map());
      }
      const map = state.typingByConv.get(payload.conversationId);
      if (payload.isTyping) map.set(payload.handle, Date.now() + 3600);
      else map.delete(payload.handle);
      if (payload.conversationId === state.activeConvId) {
        renderTypingIndicator(payload.conversationId);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.me) syncAllData();
    });
    window.addEventListener('online', () => {
      if (state.me) syncAllData();
    });
  }

  async function init() {
    registerServiceWorker();
    screenFx = new ScreenEffectsPlayer($('screen-effects-canvas'), $('screen-effects-overlay'));
    initSketchCanvas();
    bindEvents();
    updateBackendBadge();

    const saved = store.getSession();
    if (saved && saved.handle) {
      try {
        const acc = await store.getAccount(saved.handle);
        if (acc) {
          await enterApp(acc);
          return;
        }
      } catch {}
      store.setSession(null);
    }
  }

  init();
})();
