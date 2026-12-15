// The hosted back end: Supabase. Each browser signs in anonymously and becomes one pilot.
//
// account.js talks to a small document-style store (`db.doc(path).get/set/delete`) and a `user`. This file
// gives it those same shapes on top of three tables: `profiles`, `saves` and `scores` (see supabase/migrations).
// The rankings are asked for a difficulty at a time, through `db.board`.

const MODES = ['easy', 'medium', 'hard'];

/** Turn a Supabase error into the two kinds account.js knows: a write this pilot may not make, or a passing fault. */
function fault(error, status) {
  const code = String((error && error.code) || '');
  if (status === 401 || status === 403 || code === '42501') return { code: 'invalid_argument', message: error.message };
  if (code.startsWith('23') || code.startsWith('22')) return { code: 'rejected', message: error.message }; // the database refused the values
  return { code: 'unavailable', message: (error && error.message) || 'no answer' };
}
/** Run a query and return its data, or throw one of the faults above. */
async function ask(query) {
  let res;
  try { res = await query; } catch (e) { throw fault(e, 0); }
  if (res.error) throw fault(res.error, res.status);
  return res;
}

const snap = (body) => ({ exists: body != null, data: () => body, metadata: { fromCache: false } });
const stamp = () => new Date().toISOString();

/**
 * Connect, and sign this browser in if it can be. Returns { user, db }. `user.id()` is null when the
 * sign-in was refused: the rankings can still be read then, and play stays in the browser.
 */
export async function openSupabase(cfg) {
  const { createClient } = await import(cfg.client);
  const sb = createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });

  let uid = null;
  try {
    let { data: { session } } = await sb.auth.getSession();
    if (!session) {
      const made = await sb.auth.signInAnonymously();
      session = made.error ? null : made.data.session;
    }
    uid = session && session.user ? session.user.id : null;
  } catch (e) { uid = null; }

  const docs = {
    profile: {
      async get(id) {
        const { data } = await ask(sb.from('profiles').select('callsign,difficulty,best,runs,updated_at').eq('user_id', id).maybeSingle());
        return snap(data && { callsign: data.callsign, difficulty: data.difficulty, best: data.best, runs: data.runs, at: Date.parse(data.updated_at) || 0 });
      },
      async set(id, body) {
        await ask(sb.from('profiles').upsert({ user_id: id, callsign: body.callsign, difficulty: body.difficulty, best: body.best, runs: body.runs, updated_at: stamp() }));
      },
    },
    save: {
      async get(id) {
        const { data } = await ask(sb.from('saves').select('data').eq('user_id', id).maybeSingle());
        return snap(data && data.data);
      },
      async set(id, body) {
        await ask(sb.from('saves').upsert({ user_id: id, data: body, updated_at: stamp() }));
      },
      async delete(id) {
        await ask(sb.from('saves').delete().eq('user_id', id));
      },
    },
    // A pilot's ranking document { v: 2, name, at, easy?, medium?, hard? } is one row per difficulty in the table.
    scores: {
      async get(id) {
        const { data } = await ask(sb.from('scores').select('mode,callsign,sols,kills,built,updated_at').eq('user_id', id));
        if (!data.length) return snap(null);
        const out = { v: 2, name: data[0].callsign, at: 0 };
        for (const r of data) {
          out[r.mode] = { sols: r.sols, kills: r.kills, built: r.built };
          out.at = Math.max(out.at, Date.parse(r.updated_at) || 0);
        }
        return snap(out);
      },
      async set(id, body) {
        const rows = MODES.filter((m) => body[m]).map((m) => ({
          user_id: id, mode: m, callsign: body.name, sols: body[m].sols, kills: body[m].kills, built: body[m].built, updated_at: stamp(),
        }));
        if (rows.length) await ask(sb.from('scores').upsert(rows, { onConflict: 'user_id,mode' }));
      },
    },
  };

  const db = {
    /** `scores/<id>`, `data/users/<id>/profile` or `data/users/<id>/save`. */
    doc(path) {
      const p = path.split('/');
      const kind = p[0] === 'scores' && p.length === 2 ? 'scores' : p[0] === 'data' && p[1] === 'users' && p.length === 4 ? p[3] : '';
      const id = kind === 'scores' ? p[1] : p[2];
      const t = docs[kind];
      if (!t) throw new TypeError('no such document: ' + path);
      return {
        get: () => t.get(id),
        set: (body) => t.set(id, body),
        delete: () => (t.delete ? t.delete(id) : Promise.resolve()),
      };
    },
    /**
     * One difficulty's rankings: the best 25 rows, how many pilots are on it, and, when `own` ({ sols, kills })
     * is given, how many rows beat it.
     */
    async board(mode, own) {
      const top = ask(sb.from('scores').select('user_id,callsign,sols,kills,built', { count: 'exact' })
        .eq('mode', mode).order('sols', { ascending: false }).order('kills', { ascending: false }).order('updated_at', { ascending: true }).limit(25));
      const sols = own ? Math.floor(own.sols) : 0, kills = own ? Math.floor(own.kills) : 0;
      const ahead = own ? ask(sb.from('scores').select('user_id', { count: 'exact', head: true })
        .eq('mode', mode).or(`sols.gt.${sols},and(sols.eq.${sols},kills.gt.${kills})`)) : null;
      const [a, b] = await Promise.all([top, ahead]);
      return {
        rows: a.data.map((r) => ({ id: r.user_id, name: r.callsign, sols: r.sols, kills: r.kills, built: r.built })),
        total: a.count || a.data.length,
        ahead: b ? b.count || 0 : 0,
      };
    },
  };

  const user = { id: async () => uid, can: async () => null, isOwner: async () => false };
  return { user, db };
}
