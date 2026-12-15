// ============================================================================
// storage.js — Dual-Backend Persistence & Real-Time Sync Engine
// Mode 1: Supabase Cloud (PostgreSQL + Realtime WebSockets) -> Cross-device forever
// Mode 2: Local IndexedDB + BroadcastChannel -> Zero-config instant local/same-browser
// ============================================================================

(function (global) {
  'use strict';

  const CONFIG_STORAGE_KEY = 'apple_messages_cloud_cfg_v1';
  const SESSION_STORAGE_KEY = 'apple_messages_session_v1';
  const PREFS_PREFIX = 'apple_messages_prefs_v1_';
  const IDB_NAME = 'AppleMessagesIPadOS_DB';
  const IDB_VERSION = 1;

  // Compact pure-JS SHA-256 fallback for file:// or plain HTTP LAN origins where crypto.subtle may be unavailable
  function fallbackSha256Hex(str) {
    function rotr(n, x) { return (x >>> n) | (x << (32 - n)); }
    const K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bytes = new TextEncoder().encode(str);
    const bitLen = bytes.length * 8;
    const withOne = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
    withOne.set(bytes);
    withOne[bytes.length] = 0x80;
    const view = new DataView(withOne.buffer);
    view.setUint32(withOne.length - 4, bitLen >>> 0, false);
    view.setUint32(withOne.length - 8, Math.floor(bitLen / 4294967296), false);

    const W = new Uint32Array(64);
    for (let i = 0; i < withOne.length; i += 64) {
      for (let t = 0; t < 16; t++) W[t] = view.getUint32(i + t * 4, false);
      for (let t = 16; t < 64; t++) {
        const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
        const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let t = 0; t < 64; t++) {
        const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
        const ch = (e & f) ^ ((~e) & g);
        const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
        const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return Array.from(H).map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  function randomHex(lenBytes = 16) {
    const arr = new Uint8Array(lenBytes);
    if (global.crypto && global.crypto.getRandomValues) {
      global.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function hashPassword(password, salt) {
    const input = `${salt}::${password}::imessage_ipados_v1`;
    if (global.crypto && global.crypto.subtle) {
      try {
        const enc = new TextEncoder();
        const keyMaterial = await global.crypto.subtle.importKey(
          'raw',
          enc.encode(password),
          { name: 'PBKDF2' },
          false,
          ['deriveBits']
        );
        const bits = await global.crypto.subtle.deriveBits(
          { name: 'PBKDF2', salt: enc.encode(salt), iterations: 65000, hash: 'SHA-256' },
          keyMaterial,
          256
        );
        return 'pbkdf2:' + Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
      } catch {
        // Fallback below
      }
    }
    let digest = input;
    for (let i = 0; i < 64; i++) digest = fallbackSha256Hex(digest + salt);
    return 'sha256:' + digest;
  }

  async function verifyPassword(password, salt, storedHash) {
    const computed = await hashPassword(password, salt);
    if (computed === storedHash) return true;
    // Allow verification across subtle/fallback boundary if account created on localhost vs LAN
    if (storedHash.startsWith('sha256:')) {
      let digest = `${salt}::${password}::imessage_ipados_v1`;
      for (let i = 0; i < 64; i++) digest = fallbackSha256Hex(digest + salt);
      return ('sha256:' + digest) === storedHash;
    }
    return false;
  }

  function normalizeHandle(raw) {
    return String(raw || '')
      .trim()
      .replace(/^@+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
  }

  function normalizeUsername(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '');
  }

  function uid(prefix = 'id') {
    if (global.crypto && global.crypto.randomUUID) {
      return `${prefix}_${global.crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${randomHex(6)}`;
  }

  function dmConversationId(handleA, handleB) {
    const pair = [normalizeHandle(handleA), normalizeHandle(handleB)].sort();
    return `dm__${pair[0]}__${pair[1]}`;
  }

  // ---- IndexedDB Wrapper ----
  function openIdb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('accounts')) {
          db.createObjectStore('accounts', { keyPath: 'handle' });
        }
        if (!db.objectStoreNames.contains('conversations')) {
          db.createObjectStore('conversations', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('messages')) {
          const store = db.createObjectStore('messages', { keyPath: 'id' });
          store.createIndex('conversation_id', 'conversation_id', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbAll(storeName) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(storeName, key) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(storeName, val) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(val);
      req.onsuccess = () => resolve(val);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(storeName, key) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  // ---- Main Store Class ----
  class MessagesStorage {
    constructor() {
      this.sb = null;
      this.mode = 'local'; // 'cloud' | 'local'
      this.listeners = new Set();
      this.typingListeners = new Set();
      this.bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('apple_messages_ipados_sync') : null;
      this.realtimeChannel = null;
      this.cloudConfig = this.loadCloudConfig();
      if (this.bc) {
        this.bc.onmessage = (ev) => {
          const d = ev.data || {};
          if (d.type === 'SYNC') this.emit('sync', d.payload || {});
          if (d.type === 'TYPING') this.emitTyping(d.payload || {});
        };
      }
      this.initCloudClient();
    }

    loadCloudConfig() {
      const fileCfg = global.APPLE_MESSAGES_CONFIG || {};
      let saved = {};
      try {
        saved = JSON.parse(localStorage.getItem(CONFIG_STORAGE_KEY) || '{}') || {};
      } catch {
        saved = {};
      }
      const url = String(fileCfg.supabaseUrl || saved.supabaseUrl || '').trim().replace(/\/+$/, '');
      const key = String(fileCfg.supabaseAnonKey || saved.supabaseAnonKey || '').trim();
      const lockedByFile = Boolean(fileCfg.supabaseUrl && fileCfg.supabaseAnonKey);
      return { supabaseUrl: url, supabaseAnonKey: key, lockedByFile };
    }

    saveCloudConfig(supabaseUrl, supabaseAnonKey) {
      const url = String(supabaseUrl || '').trim().replace(/\/+$/, '');
      const key = String(supabaseAnonKey || '').trim();
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify({ supabaseUrl: url, supabaseAnonKey: key }));
      this.cloudConfig = this.loadCloudConfig();
      this.teardownRealtime();
      this.initCloudClient();
    }

    clearCloudConfig() {
      localStorage.removeItem(CONFIG_STORAGE_KEY);
      this.cloudConfig = this.loadCloudConfig();
      this.teardownRealtime();
      this.initCloudClient();
    }

    initCloudClient() {
      const { supabaseUrl, supabaseAnonKey } = this.cloudConfig;
      if (supabaseUrl && supabaseAnonKey && global.supabase && typeof global.supabase.createClient === 'function') {
        try {
          this.sb = global.supabase.createClient(supabaseUrl, supabaseAnonKey, {
            realtime: { params: { eventsPerSecond: 10 } }
          });
          this.mode = 'cloud';
          return;
        } catch (err) {
          console.warn('Supabase init failed, falling back to local mode:', err);
        }
      }
      this.sb = null;
      this.mode = 'local';
    }

    onSync(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    onTyping(fn) {
      this.typingListeners.add(fn);
      return () => this.typingListeners.delete(fn);
    }

    emit(kind, payload) {
      for (const fn of this.listeners) {
        try { fn(kind, payload); } catch (e) { console.error(e); }
      }
    }

    emitTyping(payload) {
      for (const fn of this.typingListeners) {
        try { fn(payload); } catch (e) { console.error(e); }
      }
    }

    broadcastLocal(type, payload) {
      if (this.bc) {
        try { this.bc.postMessage({ type, payload }); } catch {}
      }
    }

    teardownRealtime() {
      if (this.realtimeChannel && this.sb) {
        try { this.sb.removeChannel(this.realtimeChannel); } catch {}
      }
      this.realtimeChannel = null;
    }

    startRealtime(myHandle) {
      this.teardownRealtime();
      if (this.mode !== 'cloud' || !this.sb) return;
      const channel = this.sb
        .channel('imessage-ipados-global')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, (payload) => {
          this.emit('message', payload);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' }, (payload) => {
          this.emit('conversation', payload);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'accounts' }, (payload) => {
          this.emit('account', payload);
        })
        .on('broadcast', { event: 'typing' }, ({ payload }) => {
          if (payload && payload.handle !== myHandle) {
            this.emitTyping(payload);
          }
        })
        .subscribe();
      this.realtimeChannel = channel;
    }

    sendTypingSignal(conversationId, handle, isTyping) {
      const payload = { conversationId, handle, isTyping: Boolean(isTyping), ts: Date.now() };
      if (this.mode === 'cloud' && this.realtimeChannel) {
        try {
          this.realtimeChannel.send({ type: 'broadcast', event: 'typing', payload });
        } catch {}
      } else {
        this.broadcastLocal('TYPING', payload);
      }
    }

    // ---- Session & Per-User Preferences ----
    getSession() {
      try {
        return JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || 'null');
      } catch {
        return null;
      }
    }

    setSession(account) {
      if (!account) {
        localStorage.removeItem(SESSION_STORAGE_KEY);
        return;
      }
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        handle: account.handle,
        username: account.username,
        loggedInAt: Date.now()
      }));
    }

    getPrefs(handle) {
      const defaults = {
        pinnedIds: [],
        mutedIds: [],
        unreadManualIds: [],
        hiddenIds: [],
        theme: 'auto', // 'auto' | 'light' | 'dark'
        soundEnabled: true,
        notificationsEnabled: true,
        dndEnabled: false,
        customStickers: []
      };
      try {
        const raw = JSON.parse(localStorage.getItem(PREFS_PREFIX + handle) || '{}');
        return { ...defaults, ...raw };
      } catch {
        return defaults;
      }
    }

    savePrefs(handle, prefs) {
      localStorage.setItem(PREFS_PREFIX + handle, JSON.stringify(prefs));
    }

    // ---- Test Cloud Connectivity ----
    async testCloudConnection(url, anonKey) {
      const testUrl = String(url || '').trim().replace(/\/+$/, '');
      const testKey = String(anonKey || '').trim();
      if (!testUrl || !testKey) throw new Error('Enter both Supabase Project URL and Anon/Publishable Key.');
      if (!global.supabase) throw new Error('Supabase SDK failed to load. Check internet connection.');
      const client = global.supabase.createClient(testUrl, testKey);
      const { error } = await client.from('accounts').select('handle').limit(1);
      if (error) {
        if (/relation .*accounts.* does not exist/i.test(error.message) || error.code === '42P01') {
          throw new Error('Connected to Supabase, but tables are missing! Paste supabase-schema.sql into Supabase SQL Editor and click Run first.');
        }
        throw new Error(error.message || 'Could not query accounts table.');
      }
      return true;
    }

    // ---- Accounts ----
    async ensureLocalStarterBot() {
      if (this.mode !== 'local') return;
      const existing = await idbGet('accounts', 'messages.assistant');
      if (!existing) {
        const salt = randomHex(16);
        const hash = await hashPassword('apple-demo-local-only', salt);
        await idbPut('accounts', {
          handle: 'messages.assistant',
          username: 'messages.assistant',
          display_name: 'Apple Messages Guide',
          password_hash: hash,
          salt,
          avatar_color: '#34C759',
          avatar_emoji: '',
          avatar_url: '',
          bio: 'Built-in interactive practice contact for Local Mode. Try Tapbacks, Effects, Polls & Voice!',
          status_text: 'Online · Local Mode',
          last_seen_at: Date.now(),
          created_at: Date.now()
        });
      }
    }

    async isHandleAvailable(rawHandle) {
      const handle = normalizeHandle(rawHandle);
      if (handle.length < 3 || handle.length > 24) return { ok: false, reason: 'Handle must be 3–24 chars (a-z, 0-9, ., _, -).' };
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb.from('accounts').select('handle').eq('handle', handle).maybeSingle();
        if (error) throw new Error(error.message);
        return { ok: !data, handle, reason: data ? `@${handle} is already taken.` : `@${handle} is available!` };
      }
      const found = await idbGet('accounts', handle);
      return { ok: !found, handle, reason: found ? `@${handle} is already taken.` : `@${handle} is available!` };
    }

    async register({ username, password, handle, displayName, avatarColor, avatarEmoji, avatarUrl }) {
      const cleanUser = normalizeUsername(username);
      const cleanHandle = normalizeHandle(handle);
      const cleanName = String(displayName || cleanHandle).trim().slice(0, 40) || cleanHandle;
      if (cleanUser.length < 3) throw new Error('Username must be at least 3 characters.');
      if (!password || password.length < 4) throw new Error('Password must be at least 4 characters.');
      if (cleanHandle.length < 3 || cleanHandle.length > 24) throw new Error('Handle must be 3–24 characters (letters, numbers, . _ -).');

      const salt = randomHex(16);
      const password_hash = await hashPassword(password, salt);
      const now = Date.now();
      const row = {
        handle: cleanHandle,
        username: cleanUser,
        display_name: cleanName,
        password_hash,
        salt,
        avatar_color: avatarColor || '#007AFF',
        avatar_emoji: avatarEmoji || '',
        avatar_url: avatarUrl || '',
        bio: 'Hey there! I am using Messages.',
        status_text: 'Active now',
        last_seen_at: now,
        created_at: now
      };

      if (this.mode === 'cloud') {
        const { data: dupHandle } = await this.sb.from('accounts').select('handle').eq('handle', cleanHandle).maybeSingle();
        if (dupHandle) throw new Error(`Handle @${cleanHandle} is already taken.`);
        const { data: dupUser } = await this.sb.from('accounts').select('username').eq('username', cleanUser).maybeSingle();
        if (dupUser) throw new Error(`Username "${cleanUser}" is already registered.`);
        const { error } = await this.sb.from('accounts').insert(row);
        if (error) throw new Error(error.message);
      } else {
        const all = await idbAll('accounts');
        if (all.some((a) => a.handle === cleanHandle)) throw new Error(`Handle @${cleanHandle} is already taken.`);
        if (all.some((a) => a.username === cleanUser)) throw new Error(`Username "${cleanUser}" is already registered.`);
        await idbPut('accounts', row);
        this.broadcastLocal('SYNC', { table: 'accounts' });
      }
      this.setSession(row);
      return row;
    }

    async login({ usernameOrHandle, password }) {
      const raw = String(usernameOrHandle || '').trim();
      const asUser = normalizeUsername(raw);
      const asHandle = normalizeHandle(raw);
      if (!raw || !password) throw new Error('Enter your username (or @handle) and password.');

      let account = null;
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb
          .from('accounts')
          .select('*')
          .or(`username.eq.${asUser},handle.eq.${asHandle}`)
          .limit(1);
        if (error) throw new Error(error.message);
        account = data && data[0] ? data[0] : null;
      } else {
        const all = await idbAll('accounts');
        account = all.find((a) => a.username === asUser || a.handle === asHandle) || null;
      }

      if (!account) throw new Error('No account found with that username or handle.');
      const valid = await verifyPassword(password, account.salt, account.password_hash);
      if (!valid) throw new Error('Incorrect password. Please try again.');

      await this.updateProfile(account.handle, { last_seen_at: Date.now() });
      this.setSession(account);
      return account;
    }

    async getAccount(handle) {
      const clean = normalizeHandle(handle);
      if (!clean) return null;
      if (this.mode === 'cloud') {
        const { data } = await this.sb.from('accounts').select('*').eq('handle', clean).maybeSingle();
        return data || null;
      }
      return await idbGet('accounts', clean);
    }

    async listAccounts() {
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb
          .from('accounts')
          .select('handle,username,display_name,avatar_color,avatar_emoji,avatar_url,bio,status_text,last_seen_at,created_at')
          .order('last_seen_at', { ascending: false });
        if (error) throw new Error(error.message);
        return data || [];
      }
      await this.ensureLocalStarterBot();
      const all = await idbAll('accounts');
      return all.map(({ password_hash, salt, ...safe }) => safe).sort((a, b) => (b.last_seen_at || 0) - (a.last_seen_at || 0));
    }

    async updateProfile(handle, patch) {
      const clean = normalizeHandle(handle);
      const allowed = {};
      for (const k of ['display_name', 'avatar_color', 'avatar_emoji', 'avatar_url', 'bio', 'status_text', 'last_seen_at']) {
        if (patch[k] !== undefined) allowed[k] = patch[k];
      }
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb.from('accounts').update(allowed).eq('handle', clean).select().single();
        if (error) throw new Error(error.message);
        return data;
      }
      const cur = await idbGet('accounts', clean);
      if (!cur) return null;
      const updated = { ...cur, ...allowed };
      await idbPut('accounts', updated);
      this.broadcastLocal('SYNC', { table: 'accounts' });
      return updated;
    }

    // ---- Conversations (DMs & Groups) ----
    async listConversationsFor(myHandle) {
      const clean = normalizeHandle(myHandle);
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb
          .from('conversations')
          .select('*')
          .contains('members', [clean])
          .order('last_message_at', { ascending: false });
        if (error) throw new Error(error.message);
        return data || [];
      }
      const all = await idbAll('conversations');
      return all
        .filter((c) => Array.isArray(c.members) && c.members.includes(clean))
        .sort((a, b) => (b.last_message_at || 0) - (a.last_message_at || 0));
    }

    async getOrCreateDM(myHandle, otherHandle) {
      const me = normalizeHandle(myHandle);
      const them = normalizeHandle(otherHandle);
      if (!them) throw new Error('Enter a valid @handle.');
      if (me === them) throw new Error('You cannot start a DM with your own handle.');

      const targetAcc = await this.getAccount(them);
      if (!targetAcc) throw new Error(`Handle @${them} was not found.`);

      const id = dmConversationId(me, them);
      if (this.mode === 'cloud') {
        const { data: existing } = await this.sb.from('conversations').select('*').eq('id', id).maybeSingle();
        if (existing) return existing;
        const row = {
          id,
          type: 'dm',
          name: '',
          avatar_color: targetAcc.avatar_color || '#007AFF',
          avatar_emoji: '',
          avatar_url: '',
          wallpaper: 'classic',
          members: [me, them].sort(),
          admins: [me, them].sort(),
          created_by: me,
          last_message_at: Date.now(),
          created_at: Date.now()
        };
        const { data, error } = await this.sb.from('conversations').insert(row).select().single();
        if (error) {
          const { data: retry } = await this.sb.from('conversations').select('*').eq('id', id).maybeSingle();
          if (retry) return retry;
          throw new Error(error.message);
        }
        return data;
      }

      const existing = await idbGet('conversations', id);
      if (existing) return existing;
      const row = {
        id,
        type: 'dm',
        name: '',
        avatar_color: targetAcc.avatar_color || '#007AFF',
        avatar_emoji: '',
        avatar_url: '',
        wallpaper: 'classic',
        members: [me, them].sort(),
        admins: [me, them].sort(),
        created_by: me,
        last_message_at: Date.now(),
        created_at: Date.now()
      };
      await idbPut('conversations', row);
      this.broadcastLocal('SYNC', { table: 'conversations' });
      return row;
    }

    async createGroup({ name, members, creatorHandle, avatarColor, avatarEmoji, avatarUrl }) {
      const me = normalizeHandle(creatorHandle);
      const cleanMembers = Array.from(new Set([me, ...members.map(normalizeHandle).filter(Boolean)]));
      if (cleanMembers.length < 2) throw new Error('Select at least 1 other @handle for a group.');

      const groupName = String(name || '').trim().slice(0, 60);
      const now = Date.now();
      const row = {
        id: uid('grp'),
        type: 'group',
        name: groupName,
        avatar_color: avatarColor || '#5856D6',
        avatar_emoji: avatarEmoji || '👥',
        avatar_url: avatarUrl || '',
        wallpaper: 'classic',
        members: cleanMembers,
        admins: [me],
        created_by: me,
        last_message_at: now,
        created_at: now
      };

      if (this.mode === 'cloud') {
        const { data, error } = await this.sb.from('conversations').insert(row).select().single();
        if (error) throw new Error(error.message);
        return data;
      }
      await idbPut('conversations', row);
      this.broadcastLocal('SYNC', { table: 'conversations' });
      return row;
    }

    async updateConversation(convId, patch) {
      const allowed = {};
      for (const k of ['name', 'avatar_color', 'avatar_emoji', 'avatar_url', 'wallpaper', 'members', 'admins', 'last_message_at']) {
        if (patch[k] !== undefined) allowed[k] = patch[k];
      }
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb.from('conversations').update(allowed).eq('id', convId).select().single();
        if (error) throw new Error(error.message);
        return data;
      }
      const cur = await idbGet('conversations', convId);
      if (!cur) return null;
      const updated = { ...cur, ...allowed };
      await idbPut('conversations', updated);
      this.broadcastLocal('SYNC', { table: 'conversations' });
      return updated;
    }

    // ---- Messages ----
    async listMessagesForConversations(convIds) {
      if (!convIds || convIds.length === 0) return [];
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb
          .from('messages')
          .select('*')
          .in('conversation_id', convIds)
          .order('created_at', { ascending: true });
        if (error) throw new Error(error.message);
        return data || [];
      }
      const set = new Set(convIds);
      const all = await idbAll('messages');
      return all.filter((m) => set.has(m.conversation_id)).sort((a, b) => a.created_at - b.created_at);
    }

    async sendMessage({
      conversationId,
      senderHandle,
      kind = 'text',
      body = '',
      richSpans = [],
      mediaData = '',
      payload = {},
      replyToId = '',
      bubbleEffect = '',
      screenEffect = '',
      scheduledFor = null
    }) {
      const now = Date.now();
      const row = {
        id: uid('msg'),
        conversation_id: conversationId,
        sender_handle: normalizeHandle(senderHandle),
        kind,
        body: String(body || ''),
        rich_spans: Array.isArray(richSpans) ? richSpans : [],
        media_data: String(mediaData || ''),
        payload: payload || {},
        reply_to_id: String(replyToId || ''),
        bubble_effect: String(bubbleEffect || ''),
        screen_effect: String(screenEffect || ''),
        reactions: {},
        read_by: [normalizeHandle(senderHandle)],
        scheduled_for: scheduledFor || null,
        edited_at: null,
        edit_history: [],
        unsent: false,
        created_at: now
      };

      if (this.mode === 'cloud') {
        const { data, error } = await this.sb.from('messages').insert(row).select().single();
        if (error) throw new Error(error.message);
        if (!scheduledFor) {
          await this.sb.from('conversations').update({ last_message_at: now }).eq('id', conversationId);
        }
        return data;
      }

      await idbPut('messages', row);
      if (!scheduledFor) {
        const conv = await idbGet('conversations', conversationId);
        if (conv) await idbPut('conversations', { ...conv, last_message_at: now });
      }
      this.broadcastLocal('SYNC', { table: 'messages', conversationId });
      return row;
    }

    async updateMessage(msgId, patch) {
      if (this.mode === 'cloud') {
        const { data, error } = await this.sb.from('messages').update(patch).eq('id', msgId).select().single();
        if (error) throw new Error(error.message);
        return data;
      }
      const cur = await idbGet('messages', msgId);
      if (!cur) return null;
      const updated = { ...cur, ...patch };
      await idbPut('messages', updated);
      this.broadcastLocal('SYNC', { table: 'messages', conversationId: updated.conversation_id });
      return updated;
    }

    async toggleReaction(msg, emoji, myHandle) {
      const handle = normalizeHandle(myHandle);
      const reactions = { ...(msg.reactions || {}) };
      const existingList = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
      if (existingList.includes(handle)) {
        const filtered = existingList.filter((h) => h !== handle);
        if (filtered.length > 0) reactions[emoji] = filtered;
        else delete reactions[emoji];
      } else {
        reactions[emoji] = [...existingList, handle];
      }
      return this.updateMessage(msg.id, { reactions });
    }

    async votePoll(msg, optionIdx, myHandle) {
      const handle = normalizeHandle(myHandle);
      const payload = JSON.parse(JSON.stringify(msg.payload || {}));
      const votes = payload.votes || {};
      const multi = Boolean(payload.allowMultiple);
      if (!multi) {
        for (const k of Object.keys(votes)) {
          votes[k] = (votes[k] || []).filter((h) => h !== handle);
        }
      }
      const key = String(optionIdx);
      const list = Array.isArray(votes[key]) ? [...votes[key]] : [];
      if (list.includes(handle)) {
        votes[key] = list.filter((h) => h !== handle);
      } else {
        votes[key] = [...list, handle];
      }
      payload.votes = votes;
      return this.updateMessage(msg.id, { payload });
    }

    async editMessage(msg, newBody, newSpans = []) {
      const history = Array.isArray(msg.edit_history) ? [...msg.edit_history] : [];
      history.push({ body: msg.body, at: Date.now() });
      return this.updateMessage(msg.id, {
        body: String(newBody || ''),
        rich_spans: newSpans,
        edited_at: Date.now(),
        edit_history: history
      });
    }

    async unsendMessage(msgId) {
      return this.updateMessage(msgId, {
        unsent: true,
        body: '',
        media_data: '',
        rich_spans: [],
        reactions: {}
      });
    }

    async markMessagesRead(messages, myHandle) {
      const handle = normalizeHandle(myHandle);
      const unread = messages.filter(
        (m) =>
          !m.scheduled_for &&
          !m.unsent &&
          m.sender_handle !== handle &&
          !(Array.isArray(m.read_by) && m.read_by.includes(handle))
      );
      if (unread.length === 0) return false;
      for (const m of unread) {
        const nextRead = Array.from(new Set([...(m.read_by || []), handle]));
        await this.updateMessage(m.id, { read_by: nextRead });
      }
      return true;
    }

    async dispatchScheduledNow(msg) {
      const now = Date.now();
      const updated = await this.updateMessage(msg.id, {
        scheduled_for: null,
        created_at: now
      });
      await this.updateConversation(msg.conversation_id, { last_message_at: now });
      return updated;
    }
  }

  // ---- Media Helpers ----
  function compressImageFile(file, maxDim = 960, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image file.'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Failed to encode audio.'));
      reader.readAsDataURL(blob);
    });
  }

  global.AppleMessagesStore = {
    MessagesStorage,
    normalizeHandle,
    normalizeUsername,
    dmConversationId,
    compressImageFile,
    blobToDataUrl
  };
})(window);
