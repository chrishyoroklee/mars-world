// Who is playing, their saved run, and the rankings.
//
// Three back ends sit behind one interface:
//   cloud, in Claude  - inside a Claude artifact, the viewer's Claude sign-in is the account. Their callsign,
//                       saved run and best score live in the artifact's database and follow them across devices.
//   cloud, hosted     - on the public site, each browser signs in anonymously to Supabase (js/supabase.js) and
//                       becomes one pilot: same callsign, saved run and shared rankings, tied to that browser.
//   guest             - everywhere else (or when the viewer may not write), everything stays in this browser.

import { SUPABASE } from './config.js';

const KEY = { profile: 'rf-profile', save: 'rf-save', runs: 'rf-runs', legacyBest: 'rf-best-sols' };

function readLocal(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function writeLocal(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch (e) { /* storage is optional */ }
}

const int = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : 0);

/** The difficulty levels, easiest first. Bests and rankings are kept apart for each. */
export const MODES = ['easy', 'medium', 'hard'];
const asMode = (v, fallback) => (MODES.includes(v) ? v : fallback);
const emptyBest = () => ({ easy: { sols: 0, kills: 0 }, medium: { sols: 0, kills: 0 }, hard: { sols: 0, kills: 0 } });

/** Read stored bests. Records from before difficulty levels existed were set on the old, gentler rules: they count as easy. */
function readBest(p) {
  const out = emptyBest();
  for (const m of MODES) {
    const b = p && p.best && p.best[m];
    if (b) out[m] = { sols: int(b.sols, 9999), kills: int(b.kills, 1e7) };
  }
  if (p && !p.best && int(p.bestSols, 9999) > out.easy.sols) out.easy = { sols: int(p.bestSols, 9999), kills: int(p.bestKills, 1e7) };
  return out;
}

/** Normalise a callsign: A-Z, digits, space, dash and underscore, 3 to 16 characters. Returns '' if unusable. */
export function cleanCallsign(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9 _-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16).trim();
  return s.length >= 3 ? s : '';
}

export const account = {
  /** 'checking' while the sign-in is being looked up, then 'cloud' or 'guest'. */
  mode: 'checking',
  /** Which back end answered: 'claude', 'supabase', or '' when there is none. */
  provider: '',
  /** False when signed in but only allowed to look, not write: play then stays in this browser. */
  canWrite: true,
  /** True once shared rankings can be read, even for a guest. */
  sharedBoard: false,
  callsign: '',
  /** The difficulty last chosen on the title screen. */
  difficulty: 'medium',
  /** Best run on each difficulty: { easy: { sols, kills }, medium: ..., hard: ... }. */
  best: emptyBest(),
  runs: 0,
  /** The saved run to continue, or null. */
  save: null,
};

let db = null;       // the shared database, when this view has one
let uid = null;      // this viewer's id inside that database
let posted = null;   // the ranking row this viewer has on the board
let postedAtLoad = null;
const listeners = new Set();
const notify = () => { for (const fn of listeners) fn(account); };
/** Call `fn` whenever the account changes (sign-in resolved, callsign edited, save written or cleared). */
export function onAccountChange(fn) { listeners.add(fn); }

// ---------------------------------------------------------------- local profile

{
  const p = readLocal(KEY.profile) || {};
  let legacy = 0;
  try { legacy = Number(localStorage.getItem(KEY.legacyBest)) || 0; } catch (e) { /* ignore */ }
  account.callsign = cleanCallsign(p.callsign) || 'PILOT-' + String(1000 + Math.floor(Math.random() * 9000));
  account.difficulty = asMode(p.difficulty, 'medium');
  account.best = readBest(p);
  if (int(legacy, 9999) > account.best.easy.sols) account.best.easy = { sols: int(legacy, 9999), kills: 0 };
  account.runs = int(p.runs, 1e6);
  account.save = readLocal(KEY.save);
}

function profileBody() {
  return { callsign: account.callsign, difficulty: account.difficulty, best: account.best, runs: account.runs, at: Date.now() };
}

// ---------------------------------------------------------------- cloud writes

// One write at a time per document; if several queue up, only the latest is sent.
const queues = new Map();
function cloudWrite(path, body) {
  if (!db || !uid || !account.canWrite) return;
  let q = queues.get(path);
  if (!q) { q = { next: undefined, busy: false }; queues.set(path, q); }
  q.next = body;
  if (!q.busy) drain(path, q);
}
async function drain(path, q) {
  q.busy = true;
  while (q.next !== undefined) {
    const body = q.next;
    q.next = undefined;
    try {
      if (body === null) await db.doc(path).delete();
      else await db.doc(path).set(body);
    } catch (e) {
      if (e && e.code === 'invalid_argument') {
        // This viewer may read but not write: keep playing from the browser's own storage.
        account.canWrite = false;
        q.next = undefined;
        posted = postedAtLoad; // nothing sent this visit reached the board
        if (account.save && account.save.synced) {
          account.save = { ...account.save, synced: false }; // nor did the save: it lives in this browser only
          writeLocal(KEY.save, account.save);
        }
        notify();
      } else if (e && e.code === 'unavailable' && q.next === undefined && q.retried !== body) {
        // A passing fault: try this one body once more, then let it go (the browser copy is still there).
        q.retried = body;
        await new Promise((r) => setTimeout(r, 800 + Math.random() * 800));
        if (q.next === undefined) q.next = body;
      }
    }
  }
  q.busy = false;
}
const mine = (name) => 'data/users/' + uid + '/' + name;

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject({ code: 'timeout' }), ms))]);
}

/** Look up the viewer's sign-in. Safe to call anywhere: with no platform it settles as a guest. */
export async function initAccount() {
  const use = window.claude && typeof window.claude.use === 'function' ? window.claude.use.bind(window.claude) : null;
  // The hosted back end is for the public site. A copy opened from this machine, or an agent's run, stays in
  // the browser, so neither fills the shared board (window.__rfOnline turns it on for a local check).
  const local = ['localhost', '127.0.0.1', '[::1]', ''].includes(location.hostname);
  const hosted = !use && SUPABASE.url && SUPABASE.key && (!local || window.__rfOnline) && !/^#agent/.test(location.hash);
  if (!use && !hosted) { account.mode = 'guest'; notify(); return; }
  // The platform can take a long time to answer "no": show guest play meanwhile and upgrade if it says yes.
  const guestTimer = setTimeout(() => { if (account.mode === 'checking') { account.mode = 'guest'; notify(); } }, 6000);
  try {
    let user, store;
    if (use) [user, store] = await Promise.all([use('user'), use('db')]);
    else ({ user, db: store } = await withTimeout((await import('./supabase.js')).openSupabase(SUPABASE), 12000));
    db = store || null;
    account.provider = !db ? '' : use ? 'claude' : 'supabase';
    account.sharedBoard = !!db;
    uid = user && db ? await user.id() : null;
    if (uid) {
      // false = the platform says this viewer may only look. null = it said nothing: a refused write decides.
      if ((await user.can('data.write')) === false) account.canWrite = false;
      const read = () => withTimeout(Promise.all([
        db.doc(mine('profile')).get(), db.doc(mine('save')).get(), db.doc('scores/' + uid).get(),
      ]), 9000);
      let snaps = await read();
      const unconfirmed = (list) => list.some((s) => s.metadata && s.metadata.fromCache);
      if (unconfirmed(snaps)) {
        await new Promise((r) => setTimeout(r, 1500));
        snaps = await read();
      }
      // Answers the store has not confirmed could hide a newer save: stay local rather than risk overwriting it.
      if (unconfirmed(snaps)) throw { code: 'unconfirmed' };
      const [profile, save, row] = snaps;
      if (profile.exists) {
        const p = profile.data() || {};
        account.callsign = cleanCallsign(p.callsign) || account.callsign;
        const theirs = readBest(p);
        for (const m of MODES) if (better(theirs[m], account.best[m])) account.best[m] = theirs[m];
        account.runs = Math.max(account.runs, int(p.runs, 1e6));
      }
      if (save.exists) {
        const s = save.data();
        // A run saved on another device wins if it is newer than the one in this browser.
        if (s && (!account.save || (Number(s.at) || 0) >= (Number(account.save.at) || 0))) {
          account.save = JSON.parse(JSON.stringify(s));
          writeLocal(KEY.save, account.save);
        }
      } else if (account.save && account.save.synced) {
        // This browser's copy came from the account, and the account no longer has it: that run ended elsewhere.
        account.save = null;
        writeLocal(KEY.save, null);
      }
      if (row.exists) posted = postedAtLoad = readRow(row.data());
      account.mode = 'cloud';
    } else {
      account.mode = 'guest';
    }
  } catch (e) {
    account.mode = 'guest';
  }
  clearTimeout(guestTimer);
  notify();
}

// ---------------------------------------------------------------- profile

/** Set the callsign. Returns the cleaned value, or '' if it was not usable (nothing changes then). */
export function setCallsign(raw) {
  const name = cleanCallsign(raw);
  if (!name || name === account.callsign) return name;
  account.callsign = name;
  writeLocal(KEY.profile, profileBody());
  if (account.mode === 'cloud' && account.canWrite) {
    cloudWrite(mine('profile'), profileBody());
    if (posted) {
      posted = { ...posted, name };
      cloudWrite('scores/' + uid, posted);
    }
  }
  notify();
  return name;
}

/** Remember the difficulty chosen on the title screen. */
export function setDifficulty(mode) {
  if (!MODES.includes(mode) || mode === account.difficulty) return;
  account.difficulty = mode;
  writeLocal(KEY.profile, profileBody());
  notify();
}

// ---------------------------------------------------------------- saved run

/** Store the run to continue later. `state` must be plain JSON. */
export function putSave(state) {
  const syncing = account.mode === 'cloud' && account.canWrite;
  account.save = { ...state, at: Date.now(), synced: syncing };
  writeLocal(KEY.save, account.save);
  if (syncing) cloudWrite(mine('save'), account.save);
  notify();
}

export function clearSave() {
  if (!account.save) return;
  account.save = null;
  writeLocal(KEY.save, null);
  if (account.mode === 'cloud') cloudWrite(mine('save'), null);
  notify();
}

// ---------------------------------------------------------------- rankings

const better = (a, b) => a.sols > b.sols || (a.sols === b.sols && a.kills > b.kills);
const order = (a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0);

/**
 * A pilot's row on the board, in its current shape: { v: 2, name, at, easy?, medium?, hard? }, each level
 * holding that level's best { sols, kills, built }. Rows written before levels existed become an easy record.
 */
function readRow(d) {
  const out = { v: 2, name: cleanCallsign(d && d.name) || 'UNNAMED', at: Number(d && d.at) || 0 };
  const take = (m, r) => { if (r && int(r.sols, 9999) > 0) out[m] = { sols: int(r.sols, 9999), kills: int(r.kills, 1e7), built: int(r.built, 1e5) }; };
  if (d && d.v === 2) for (const m of MODES) take(m, d[m]);
  else take('easy', d);
  return out;
}

/** Record a finished run ({ mode, sols, kills, built }): updates personal bests, this device's history, and the shared board. */
export function submitRun(run) {
  const mode = asMode(run.mode, 'medium');
  const entry = { name: account.callsign, mode, sols: int(run.sols, 9999), kills: int(run.kills, 1e7), built: int(run.built, 1e5), at: Date.now() };
  account.runs++;
  if (better(entry, account.best[mode])) account.best[mode] = { sols: entry.sols, kills: entry.kills };
  writeLocal(KEY.profile, profileBody());
  if (entry.sols > 0) {
    const history = (readLocal(KEY.runs) || []).filter((r) => r && typeof r === 'object');
    history.push(entry);
    history.sort(order);
    writeLocal(KEY.runs, history.slice(0, 45));
  }
  if (account.mode === 'cloud' && account.canWrite) {
    cloudWrite(mine('profile'), profileBody());
    // A run that held no night does not go on the board.
    if (entry.sols > 0 && (!posted || !posted[mode] || better(entry, posted[mode]))) {
      posted = { ...(posted || { v: 2 }), name: account.callsign, at: entry.at, [mode]: { sols: entry.sols, kills: entry.kills, built: entry.built } };
      cloudWrite('scores/' + uid, posted);
    }
  }
  notify();
  return entry;
}

let boardRead = null, boardReadAt = 0;
/** Everyone's rows. Read once and reused for a few seconds, so switching between levels does not ask again. */
function readBoard() {
  if (!boardRead || Date.now() - boardReadAt > 5000) {
    boardReadAt = Date.now();
    boardRead = withTimeout(db.collection('scores').limit(1000).get(), 10000);
    boardRead.catch(() => { boardRead = null; });
  }
  return boardRead;
}

const levelRead = new Map();
/** One difficulty of the hosted board, reused for a few seconds unless the viewer's own score has changed. */
function readLevel(mode, mine) {
  const key = mode + ':' + (mine ? mine.sols + '/' + mine.kills : '');
  const held = levelRead.get(mode);
  if (held && held.key === key && Date.now() - held.at < 5000) return held.read;
  const read = withTimeout(db.board(mode, mine), 10000);
  levelRead.set(mode, { key, at: Date.now(), read });
  read.catch(() => { levelRead.delete(mode); });
  return read;
}

/**
 * The rankings for one difficulty: { scope, rows: [{ rank, name, sols, kills, built, me }], total }.
 * scope 'everyone' is one best run per signed-in pilot, the top 25 plus the viewer's own row if it sits lower;
 * scope 'device' is this browser's own run history.
 */
export async function loadRankings(mode) {
  mode = asMode(mode, 'medium');
  const line = (id, name, r, me) => ({ id, me, name, sols: r.sols, kills: r.kills, built: int(r.built, 1e5) });
  if (db && db.board) {
    try {
      // The viewer's own row comes from what this page holds, which may be newer than the board's copy.
      const mine = uid && posted && posted[mode] ? posted[mode] : null;
      const got = await readLevel(mode, mine);
      const rows = got.rows.filter((r) => r.id !== uid).map((r) => line(r.id, cleanCallsign(r.name) || 'UNNAMED', { sols: int(r.sols, 9999), kills: int(r.kills, 1e7), built: r.built }, false));
      if (mine) rows.push(line(uid, cleanCallsign(posted.name) || 'UNNAMED', mine, true));
      rows.sort(order);
      rows.forEach((r, i) => { r.rank = i + 1; });
      const top = rows.slice(0, 25);
      const own = rows.find((r) => r.me);
      if (own && own.rank > 25) { own.rank = Math.max(26, got.ahead + 1); top.push(own); }
      return { scope: 'everyone', rows: top, total: Math.max(got.total, rows.length) };
    } catch (e) { /* fall through to this device's history */ }
  } else if (db) {
    try {
      const snap = await readBoard();
      const rows = [];
      for (const doc of snap.docs) {
        if (doc.id === uid) continue; // the viewer's own row comes from what this page holds, which may be newer
        const row = readRow(doc.data());
        if (row[mode]) rows.push(line(doc.id, row.name, row[mode], false));
      }
      if (uid && posted && posted[mode]) rows.push(line(uid, cleanCallsign(posted.name) || 'UNNAMED', posted[mode], true));
      rows.sort(order);
      rows.forEach((r, i) => { r.rank = i + 1; });
      const top = rows.slice(0, 25);
      const own = rows.find((r) => r.me);
      if (own && own.rank > 25) top.push(own);
      return { scope: 'everyone', rows: top, total: rows.length };
    } catch (e) { /* fall through to this device's history */ }
  }
  const history = (readLocal(KEY.runs) || [])
    .filter((r) => r && typeof r === 'object' && asMode(r.mode, 'easy') === mode && int(r.sols, 9999) > 0)
    .map((r, i) => line('local-' + i, cleanCallsign(r.name) || 'UNNAMED', { sols: int(r.sols, 9999), kills: int(r.kills, 1e7), built: r.built }, false));
  history.sort(order);
  history.forEach((r, i) => { r.rank = i + 1; });
  return { scope: 'device', rows: history.slice(0, 15), total: history.length };
}
