// Online features for Forecaster Career: sign-in, career saved online, the shared leaderboard,
// multiplayer servers with text chat. Two ways to be online:
//  - 'claude'  : the browser version on claude.ai (the page runtime's db + room)
//  - 'account' : the TempestX server (a Supabase project): username + password accounts, works in the
//                Windows app and the single-file version
// When neither is available everything reports "offline" and Career runs on this computer only.
// Anything other people send is untrusted: it is only ever shown as text.
import { NET_CONFIG } from './netconfig.js';

const withTimeout = (p, ms, v = null) => Promise.race([Promise.resolve(p).catch(() => v), new Promise(r => setTimeout(() => r(v), ms))]);
const claudeUse = (name, ms = 9000) => {
  const c = typeof window !== 'undefined' && window.claude;
  if (!c || typeof c.use !== 'function') return Promise.resolve(null);
  return withTimeout(c.use(name), ms);
};
export const online = { tried: false, mode: null, db: null, user: null, room: null, uid: null, canWrite: null, sb: null, username: null, error: null };

// ---- server address (built in, or pasted in by the player) ----
const CFG_KEY = 'tempestx.server.v1';
export function serverConfig() {
  try { const o = JSON.parse(localStorage.getItem(CFG_KEY)); if (o && o.url && o.key) return { ...o, custom: true }; } catch { }
  return NET_CONFIG.url && NET_CONFIG.key ? { url: NET_CONFIG.url, key: NET_CONFIG.key, custom: false } : null;
}
export function setServerConfig(url, key) {
  try { if (url && key) localStorage.setItem(CFG_KEY, JSON.stringify({ url: url.trim().replace(/\/+$/, ''), key: key.trim() })); else localStorage.removeItem(CFG_KEY); } catch { }
  initP = null; Object.assign(online, { tried: false, mode: null, sb: null, uid: null, username: null, error: null });
}

let initP = null;
export function initOnline() {
  if (initP) return initP;
  initP = (async () => {
    // 1) claude.ai page runtime
    if (typeof window !== 'undefined' && window.claude?.use) {
      const [db, user] = await Promise.all([claudeUse('db'), claudeUse('user')]);
      if (db && user) {
        online.db = db; online.user = user; online.mode = 'claude';
        try { online.uid = await user.id(); } catch { online.uid = null; }
        try { online.canWrite = await user.can('data.write'); } catch { online.canWrite = null; }
        online.tried = true; return online;
      }
    }
    // 2) the TempestX server
    const cfg = serverConfig();
    if (cfg) {
      try {
        const mod = (typeof window !== 'undefined' && window.__TX_SUPABASE_MOCK__) || await import('../vendor/supabase.js');
        online.sb = mod.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'tempestx.auth', detectSessionInUrl: false } });
        online.mode = 'account';
        const r = await withTimeout(online.sb.auth.getSession(), 12000, { data: {} });
        const u = r?.data?.session?.user;
        if (u) { online.uid = u.id; online.username = u.user_metadata?.username || null; }
      } catch (e) { online.mode = null; online.error = String(e?.message || e); }
    }
    online.tried = true;
    return online;
  })();
  return initP;
}
export const isOnline = () => !!(online.mode && online.uid);
export const accountMode = () => online.mode === 'account';
export const remembered = () => { try { return localStorage.getItem('tempestx.lastuser') || ''; } catch { return ''; } };

// ---- accounts (TempestX server) ----
const emailFor = u => `${u}@players.tempestx.app`;
const friendly = e => {
  const m = String(e?.message || e || '');
  if (/already registered|already exists/i.test(m)) return 'That username is taken. Pick another, or log in.';
  if (/invalid login/i.test(m)) return 'Wrong username or password.';
  if (/confirm/i.test(m)) return 'The server still requires email confirmation. Turn off "Confirm email" in the Supabase Auth settings.';
  if (/rate|too many/i.test(m)) return 'Too many tries. Wait a minute and try again.';
  if (/fetch|network|failed/i.test(m)) return "Can't reach the TempestX server. Check your internet. (A sleeping free server can take a moment.)";
  return m || 'Something went wrong.';
};
export async function signUp(username, password) {
  await initOnline(); if (!online.sb) return 'No TempestX server is set up in this copy yet.';
  const u = username.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,20}$/.test(u)) return 'Usernames are 3–20 letters, numbers, dots, dashes or underscores.';
  if (password.length < 6) return 'Use a password of at least 6 characters.';
  const { data, error } = await online.sb.auth.signUp({ email: emailFor(u), password, options: { data: { username: u } } });
  if (error) return friendly(error);
  if (!data?.session) { const r = await online.sb.auth.signInWithPassword({ email: emailFor(u), password }); if (r.error) return friendly(r.error); online.uid = r.data.user.id; }
  else online.uid = data.user.id;
  online.username = u; try { localStorage.setItem('tempestx.lastuser', u); } catch { }
  return null;
}
export async function signIn(username, password) {
  await initOnline(); if (!online.sb) return 'No TempestX server is set up in this copy yet.';
  const u = username.trim().toLowerCase();
  const { data, error } = await online.sb.auth.signInWithPassword({ email: emailFor(u), password });
  if (error) return friendly(error);
  online.uid = data.user.id; online.username = u; try { localStorage.setItem('tempestx.lastuser', u); } catch { }
  return null;
}
export async function signOut() { if (online.sb) { try { await online.sb.auth.signOut(); } catch { } } online.uid = null; online.username = null; }

// ---- career save (private to you) ----
export async function loadOnlineProfile() {
  if (!isOnline()) return null;
  try {
    if (online.mode === 'claude') { const s = await online.db.doc(`data/users/${online.uid}/career`).get(); return s.exists ? JSON.parse(JSON.stringify(s.data())) : null; }
    const { data, error } = await online.sb.from('tx_careers').select('profile').eq('uid', online.uid).maybeSingle();
    return error || !data ? null : data.profile;
  } catch { return null; }
}
let saving = false, again = null;
export async function saveOnlineProfile(p) {
  if (!isOnline() || online.canWrite === false) return false;
  if (saving) { again = p; return true; }
  saving = true;
  try {
    const body = JSON.parse(JSON.stringify({ ...p, history: p.history.slice(0, 200), shift: null }));
    if (online.mode === 'claude') await online.db.doc(`data/users/${online.uid}/career`).set(body);
    else { const { error } = await online.sb.from('tx_careers').upsert({ uid: online.uid, profile: body, updated: new Date().toISOString() }); if (error) throw error; }
    await publishLeaderboard(p);
    return true;
  } catch { return false; }
  finally { saving = false; if (again) { const n = again; again = null; saveOnlineProfile(n); } }
}

// ---- leaderboard (everyone reads, each writes their own row) ----
export async function publishLeaderboard(p) {
  if (!isOnline()) return;
  const acc = p.stats.accN ? Math.round(p.stats.accSum / p.stats.accN) : null;
  const row = { name: String(p.name).slice(0, 32), avatar: p.avatar, color: p.color, xp: p.xp, acc, shifts: p.stats.shifts, office: p.office, t: Date.now() };
  try {
    if (online.mode === 'claude') await online.db.doc(`lb/${online.uid}`).set(row);
    else await online.sb.from('tx_leaderboard').upsert({ uid: online.uid, ...row });
  } catch { }
}
export async function getLeaderboard(n = 10) {
  await initOnline();
  try {
    if (online.mode === 'claude') { const q = await online.db.collection('lb').orderBy('xp', 'desc').limit(n).get(); return q.docs.map(d => ({ id: d.id, ...d.data() })); }
    if (online.mode === 'account') { const { data, error } = await withTimeout(online.sb.from('tx_leaderboard').select('uid,name,avatar,color,xp,acc,shifts,office').order('xp', { ascending: false }).limit(n), 12000, { error: 'timeout' }); return error ? null : data.map(r => ({ id: r.uid, ...r })); }
  } catch { }
  return null;
}

// ---- servers ----
export const SERVERS = [
  { id: 'plains-1', name: 'Plains 1' }, { id: 'plains-2', name: 'Plains 2' }, { id: 'dixie-1', name: 'Dixie Alley 1' },
  { id: 'national-1', name: 'National 1' }, { id: 'national-2', name: 'National 2' }, { id: 'training', name: 'Training Desk' },
];
export const SERVER_CAP = 20;
// who is on which server: a small row per person, refreshed every minute while you're on a server
export async function heartbeat(server, office, p) {
  if (!isOnline()) return;
  const row = { server, office, name: String(p.name).slice(0, 32), avatar: p.avatar, color: p.color, xp: p.xp, seen: Date.now() };
  try { if (online.mode === 'claude') await online.db.doc(`presence/${online.uid}`).set(row); else await online.sb.from('tx_presence').upsert({ uid: online.uid, ...row }); } catch { }
}
export async function leavePresence() {
  if (!isOnline()) return;
  try { if (online.mode === 'claude') await online.db.doc(`presence/${online.uid}`).set({ server: null, office: null, seen: Date.now() }); else await online.sb.from('tx_presence').upsert({ uid: online.uid, server: null, office: null, seen: Date.now() }); } catch { }
}
export async function serverCounts() {
  if (!isOnline()) return null;
  try {
    let rows;
    if (online.mode === 'claude') rows = (await online.db.collection('presence').where('seen', '>', Date.now() - 150000).get()).docs.map(d => ({ id: d.id, ...d.data() }));
    else { const { data, error } = await online.sb.from('tx_presence').select('uid,server,office,name,avatar,seen').gt('seen', Date.now() - 150000); if (error) return null; rows = data.map(r => ({ id: r.uid, ...r })); }
    const out = {}; for (const v of rows) { if (!v.server) continue; (out[v.server] ||= []).push(v); }
    return out;
  } catch { return null; }
}

// live room for one server: presence (who, which office), chat and warnings
export async function joinServerRoom(serverId) {
  if (online.mode === 'claude') {
    const room = online.room || (online.room = await claudeUse('room', 9000));
    if (!room) return null;
    try { return await room.join('tx-' + serverId); } catch { return null; }
  }
  if (online.mode === 'account' && online.uid) return supaRoom('tx-' + serverId);
  return null;
}

// a Supabase realtime channel wrapped in the same small interface as the claude.ai room
function supaRoom(name) {
  return new Promise(resolve => {
    const me = online.uid; const peerId = me + ':' + Math.random().toString(36).slice(2, 8);
    const ch = online.sb.channel(name, { config: { presence: { key: peerId }, broadcast: { self: false, ack: false } } });
    const L = { topics: {}, peers: [] }; let pres = {}, peers = [], done = false;
    const build = () => {
      const st = ch.presenceState(); const out = [];
      for (const [key, metas] of Object.entries(st)) { const m = metas[metas.length - 1] || {}; const { presence_ref, ...p } = m; out.push(Object.freeze({ peer: key, by: p.uid || key.split(':')[0], isMe: key === peerId, sameTab: key === peerId, kind: 'viewer', guest: false, presence: Object.freeze(p), updatedAt: Date.now() })); }
      if (!out.some(p => p.isMe)) out.unshift(Object.freeze({ peer: peerId, by: me, isMe: true, sameTab: true, kind: 'viewer', guest: false, presence: Object.freeze({ ...pres }), updatedAt: Date.now() }));
      return out;
    };
    const fire = (joined = [], left = []) => { peers = build(); L.peers.forEach(f => { try { f({ peers, joined, left, updated: [] }); } catch { } }); };
    ch.on('presence', { event: 'sync' }, () => fire());
    ch.on('presence', { event: 'join' }, ({ key }) => { const p = build().find(x => x.peer === key); fire(p && !p.isMe ? [p] : []); });
    ch.on('presence', { event: 'leave' }, () => fire());
    for (const topic of ['chat', 'warn']) ch.on('broadcast', { event: topic }, ({ payload }) => {
      const m = payload && typeof payload === 'object' ? payload : {};
      (L.topics[topic] || []).forEach(f => { try { f({ topic, data: m.data, by: String(m.by || ''), peer: String(m.peer || ''), isMe: false, sameTab: false, kind: 'viewer', guest: false }); } catch { } });
    });
    const api = {
      name,
      emit: async (topic, data) => {
        const r = await ch.send({ type: 'broadcast', event: topic, payload: { data, by: me, peer: peerId } });
        if (r !== 'ok' && r !== undefined) throw new Error('not sent');
        (L.topics[topic] || []).forEach(f => { try { f({ topic, data, by: me, peer: peerId, isMe: true, sameTab: true, kind: 'viewer', guest: false }); } catch { } });
      },
      on: (t, f) => { (L.topics[t] ||= []).push(f); return () => { L.topics[t] = L.topics[t].filter(x => x !== f); }; },
      presence: async patch => { pres = { ...pres, ...patch, uid: me }; try { await ch.track(pres); } catch { } fire(); },
      peers: () => peers.length ? peers : build(),
      onPeers: f => { L.peers.push(f); setTimeout(() => { try { f({ peers: build(), joined: build(), left: [], updated: [] }); } catch { } }, 0); return () => { L.peers = L.peers.filter(x => x !== f); }; },
      connected: () => true,
      onConnection: f => { setTimeout(() => f(true), 0); return () => { }; },
      leave: async () => { try { await ch.untrack(); } catch { } try { await online.sb.removeChannel(ch); } catch { } },
    };
    setTimeout(() => { if (!done) { done = true; try { online.sb.removeChannel(ch); } catch { } resolve(null); } }, 15000);
    ch.subscribe(status => {
      if (status === 'SUBSCRIBED' && !done) { done = true; resolve(api); }
      else if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && !done) { done = true; resolve(null); }
    });
  });
}
