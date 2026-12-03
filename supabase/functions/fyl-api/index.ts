/*
 * fyl-api — серверная часть игры «Пять лет спустя».
 *
 * Главный принцип: клиенту не верят ни в чём. Он присылает только то, что
 * не может подделать без последствий — seed партии и журнал своих действий.
 * Сервер сам прогоняет ту же партию тем же движком и сам считает балл.
 * Присланный клиентом балл сохраняется отдельно и только для того, чтобы
 * видеть, кто пытается накручивать.
 *
 * Личность игрока берётся из подписи MAX (launch_params), а не из тела запроса.
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BOT_TOKEN = Deno.env.get('MAX_BOT_TOKEN') ?? '';
const DEV_ALLOW_UNSIGNED = (Deno.env.get('FYL_DEV_ALLOW_UNSIGNED') ?? '') === '1';
// Публичное имя бота: из него собирается ссылка-приглашение в мини-приложение.
const BOT_USERNAME = (Deno.env.get('FYL_BOT_USERNAME') ?? 'id540552561205_1_bot').trim();

const db = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false },
  db: { schema: 'fyl' },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' },
  });

/* ================================================================
 * Подпись MAX
 * ================================================================ */

const enc = new TextEncoder();

async function hmac(keyData: ArrayBuffer | Uint8Array, message: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyData as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return await crypto.subtle.sign('HMAC', key, enc.encode(message));
}

function toHex(buf: ArrayBuffer) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Постоянное по времени сравнение — чтобы подпись нельзя было подобрать по таймингу. */
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type MaxUser = { user_id: number; name?: string; username?: string; photo_url?: string; start_param?: string };

/*
 * Почему подпись не сошлась — самая частая причина молчаливого 401.
 * Здесь остаётся разбор последней неудачной проверки: сам токен и
 * значения параметров сюда не попадают, только форма запроса.
 */
let lastAuthDiag: Record<string, unknown> = {};

async function verifyLaunchParams(raw: string): Promise<MaxUser | null> {
  lastAuthDiag = { token_set: !!BOT_TOKEN, raw_len: raw ? raw.length : 0 };
  if (!raw || typeof raw !== 'string' || raw.length > 4096) {
    lastAuthDiag.reason = 'нет параметров запуска';
    return null;
  }
  if (!BOT_TOKEN) {
    lastAuthDiag.reason = 'не задан секрет MAX_BOT_TOKEN';
    return null;
  }

  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  lastAuthDiag.keys = [...params.keys()].sort();
  if (!hash) {
    lastAuthDiag.reason = 'в параметрах нет hash';
    return null;
  }

  const pairs: string[] = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const checkString = pairs.join('\n');

  const secretKey = await hmac(enc.encode('WebAppData'), BOT_TOKEN);
  const signature = toHex(await hmac(new Uint8Array(secretKey), checkString));
  if (!safeEqual(signature, hash.toLowerCase())) {
    lastAuthDiag.reason = 'подпись не совпала';
    lastAuthDiag.got = hash.slice(0, 10);
    lastAuthDiag.want = signature.slice(0, 10);
    return null;
  }

  // Просроченный запуск не принимаем: перехваченные параметры не должны
  // работать вечно.
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate) {
    lastAuthDiag.reason = 'нет auth_date';
    return null;
  }
  const ageSec = Math.abs(Date.now() / 1000 - (authDate > 1e11 ? authDate / 1000 : authDate));
  if (ageSec > 60 * 60 * 24) {
    lastAuthDiag.reason = 'параметры запуска просрочены';
    lastAuthDiag.age_hours = Math.round(ageSec / 360) / 10;
    return null;
  }

  let raw_user: any;
  try {
    raw_user = JSON.parse(params.get('user') || 'null');
  } catch {
    lastAuthDiag.reason = 'user не разбирается как JSON';
    return null;
  }
  const user = normalizeUser(raw_user);
  if (!user) {
    lastAuthDiag.reason = 'в параметрах нет user.id';
    lastAuthDiag.user_keys = raw_user && typeof raw_user === 'object' ? Object.keys(raw_user).sort() : null;
    return null;
  }
  // start_param тоже подписан MAX — по нему честно видно, по чьей ссылке
  // пришёл игрок. Подделать приглашение, не зная токена бота, нельзя.
  const startParam = params.get('start_param');
  if (startParam) user.start_param = startParam.slice(0, 128);
  lastAuthDiag = {};
  return user;
}

/*
 * В мини-приложении MAX (initData) пользователь приходит в формате
 * { id, first_name, last_name, username, ... } — как в Telegram.
 * А в Bot API (вебхуки бота) тот же человек выглядит как { user_id, name }.
 * Раньше здесь ждали только user_id, поэтому каждый честный запуск из MAX
 * отбивался с 401. Теперь принимаем оба формата и приводим к одному.
 */
function normalizeUser(u: any): MaxUser | null {
  if (!u || typeof u !== 'object') return null;
  const rawId = u.id ?? u.user_id;
  const id = typeof rawId === 'string' && /^\d+$/.test(rawId) ? Number(rawId) : rawId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  const fullName = [u.first_name, u.last_name]
    .filter((x) => typeof x === 'string' && x.trim())
    .join(' ')
    .trim();
  // Аватарка: только https-ссылка разумной длины, иначе не храним вовсе.
  const photo = typeof u.photo_url === 'string' && /^https:\/\/[^\s"'<>]{1,300}$/.test(u.photo_url) ? u.photo_url : undefined;
  return {
    user_id: id,
    name: fullName || (typeof u.name === 'string' ? u.name : '') || (u.username ? String(u.username) : ''),
    username: typeof u.username === 'string' && u.username ? u.username : undefined,
    photo_url: photo,
  };
}

/* ================================================================
 * Движок: тот же код, что и у игрока
 *
 * Файлы игры тянутся с её же хостинга и проверяются по sha256 из таблицы
 * engine_builds. Подменённый на хостинге движок сервер исполнять откажется,
 * а значит и накрутить через него ничего нельзя.
 * ================================================================ */

type EngineBundle = { Engine: any; Content: any };
let bundle: EngineBundle | null = null;
let bundleAt = 0;

async function sha256Hex(text: string) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function loadEngine(): Promise<EngineBundle> {
  // Держим движок в памяти инстанса: пересчёт партии не должен каждый раз
  // ходить в сеть.
  if (bundle && Date.now() - bundleAt < 60 * 60 * 1000) return bundle;

  const { data: build, error } = await db
    .from('engine_builds')
    .select('base_url, files')
    .eq('active', true)
    .maybeSingle();
  if (error) throw new Error('engine_builds: ' + error.message);
  if (!build) throw new Error('нет активной сборки движка (fyl.engine_builds)');

  const files: Record<string, string> = build.files;
  const order = ['engine.js', 'events.js', 'content.js'];
  const g = globalThis as any;

  for (const name of order) {
    const expected = files[name];
    if (!expected) throw new Error('в сборке нет файла ' + name);
    const url = String(build.base_url).replace(/\/+$/, '') + '/' + name;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`не скачался ${name}: HTTP ${res.status}`);
    const src = await res.text();
    const got = await sha256Hex(src);
    if (got !== expected) {
      throw new Error(`${name}: sha256 не совпал (ожидалось ${expected.slice(0, 12)}…, получено ${got.slice(0, 12)}…)`);
    }
    // Файлы игры — обычные скрипты, они кладут себя в globalThis.
    new Function(src)();
  }

  const Engine = g.Engine;
  const Content = g.Content;
  if (!Engine || !Content) throw new Error('движок не инициализировался');
  Engine.setPool(Content.pool);
  if (Engine.setMarket) Engine.setMarket(Content.instruments || []);

  bundle = { Engine, Content };
  bundleAt = Date.now();
  return bundle;
}

/* ================================================================
 * Балл. Формула ровно та же, что на экране итогов у игрока.
 * ================================================================ */

function clamp(v: number, a: number, b: number) {
  return Math.max(a, Math.min(b, v));
}

function resultScore(E: any, st: any, evaluation: any) {
  const goals = evaluation.total ? evaluation.met / evaluation.total : 0;
  const life = (clamp(st.calm, 0, 100) + clamp(st.quality, 0, 100) + clamp(st.energy, 0, 100)) / 300;
  const reserve = clamp(E.reserveMonths(st) / 3, 0, 1);
  return Math.round(clamp(100 * (goals * 0.55 + life * 0.28 + reserve * 0.17), 0, 100));
}

/* ================================================================
 * Приём партии
 * ================================================================ */

const MAX_ACTIONS = 600;

function actionsLookSane(actions: unknown): actions is any[] {
  if (!Array.isArray(actions) || actions.length > MAX_ACTIONS) return false;
  for (const a of actions) {
    if (!a || typeof a !== 'object') return false;
    const keys = Object.keys(a);
    if (keys.length > 8) return false;
    for (const k of keys) {
      const v = (a as any)[k];
      const t = typeof v;
      if (t !== 'string' && t !== 'number' && t !== 'boolean' && v !== null) return false;
      if (t === 'string' && (v as string).length > 128) return false;
      if (t === 'number' && !Number.isFinite(v)) return false;
    }
  }
  return true;
}

/*
 * Журнал подозрительных запросов. Адрес функции публичный, поэтому без
 * ограничения любой мог бы забить базу поддельными запросами: каждый
 * писал строку. Теперь не больше 20 записей в минуту на инстанс, а
 * одинаковые подряд (тот же вид и тот же игрок) склеиваются. Старые
 * записи база чистит сама (триггер fyl.trim_security_log).
 */
const LOG_PER_MINUTE = 20;
let logWindow = { at: 0, n: 0, last: '' };

async function logSecurity(maxUserId: number | null, kind: string, detail: unknown) {
  const now = Date.now();
  if (now - logWindow.at > 60_000) logWindow = { at: now, n: 0, last: '' };
  const key = kind + '|' + (maxUserId ?? '-');
  if (logWindow.n >= LOG_PER_MINUTE || logWindow.last === key) return;
  logWindow.n++;
  logWindow.last = key;
  await db.from('security_log').insert({ max_user_id: maxUserId, kind, detail });
}

async function getPlayer(user: MaxUser) {
  const { data, error } = await db
    .from('players')
    .upsert(
      {
        max_user_id: user.user_id,
        name: String(user.name ?? '').slice(0, 64),
        username: user.username ? String(user.username).slice(0, 64) : null,
        photo_url: user.photo_url ?? null,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: 'max_user_id' },
    )
    .select('id, banned, name, anonymous, ref_code, referred_by, referral_qualified_at')
    .single();
  if (error) throw new Error('player: ' + error.message);
  return data;
}

/* ================================================================
 * Приглашения друзей
 *
 * Ссылка: https://max.ru/<бот>?startapp=ref_<код>. MAX кладёт ref_<код>
 * в подписанный start_param, поэтому сервер сам видит, кто кого позвал.
 *
 * Привязка — только для новичка: у игрока ещё нет ни одной доигранной
 * партии и его никто раньше не приглашал. Засчитывается приглашение
 * после первой доигранной партии — пустые заходы по ссылке не считаются.
 * ================================================================ */

const REF_RE = /^ref_([a-z0-9]{6,16})$/;

async function attachReferral(player: any, user: MaxUser) {
  const m = REF_RE.exec(String(user.start_param ?? ''));
  if (!m || player.referred_by) return;
  const code = m[1];
  if (code === player.ref_code) return; // по своей ссылке — не считается

  const { count } = await db.from('runs').select('id', { count: 'exact', head: true }).eq('player_id', player.id);
  if ((count ?? 0) > 0) return; // уже играл — не новичок

  const { data: inviter } = await db.from('players').select('id, referred_by').eq('ref_code', code).maybeSingle();
  if (!inviter || inviter.id === player.id) return;
  if (inviter.referred_by === player.id) return; // «пригласили друг друга» не засчитываем

  const { error } = await db.from('players')
    .update({ referred_by: inviter.id, referred_at: new Date().toISOString() })
    .eq('id', player.id)
    .is('referred_by', null);
  if (error) {
    await logSecurity(user.user_id, 'referral_failed', { message: error.message.slice(0, 200) });
    return;
  }
  player.referred_by = inviter.id;
}

async function qualifyReferral(player: any) {
  if (!player.referred_by || player.referral_qualified_at) return;
  const now = new Date().toISOString();
  await db.from('players')
    .update({ referral_qualified_at: now })
    .eq('id', player.id)
    .is('referral_qualified_at', null);
  player.referral_qualified_at = now;
}

async function referralInfo(player: any) {
  const { data: friends } = await db.from('players')
    .select('name, referred_at, referral_qualified_at')
    .eq('referred_by', player.id)
    .order('referred_at', { ascending: false })
    .limit(50);
  const list = friends ?? [];
  const invited = list.filter((f: any) => f.referral_qualified_at).length;
  let invitedBy: string | null = null;
  if (player.referred_by) {
    const { data: inv } = await db.from('players').select('name').eq('id', player.referred_by).maybeSingle();
    invitedBy = inv?.name || 'Игрок';
  }
  return {
    code: player.ref_code,
    link: BOT_USERNAME ? `https://max.ru/${BOT_USERNAME}?startapp=ref_${player.ref_code}` : null,
    invited,
    pending: list.length - invited,
    friends: list.slice(0, 20).map((f: any) => ({
      name: String(f.name || 'Игрок').slice(0, 64),
      qualified: !!f.referral_qualified_at,
    })),
    invited_by: invitedBy,
  };
}

async function tooManyRuns(playerId: number) {
  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const [{ count: perMinute }, { count: perDay }] = await Promise.all([
    db.from('runs').select('id', { count: 'exact', head: true })
      .eq('player_id', playerId).gte('created_at', minuteAgo),
    db.from('runs').select('id', { count: 'exact', head: true })
      .eq('player_id', playerId).gte('created_at', dayAgo),
  ]);
  return (perMinute ?? 0) >= 5 || (perDay ?? 0) >= 300;
}

async function submitRun(user: MaxUser, body: any) {
  const player = await getPlayer(user);
  if (player.banned) return json({ error: 'banned' }, 403);
  await attachReferral(player, user);

  const scenarioId = String(body.scenario_id ?? '').slice(0, 64);
  const seed = String(body.seed ?? '').slice(0, 64);
  const actions = body.actions;

  if (!scenarioId || !seed) return json({ error: 'bad_request' }, 400);
  if (!actionsLookSane(actions)) {
    await logSecurity(user.user_id, 'actions_malformed', { scenarioId, count: Array.isArray(actions) ? actions.length : null });
    return json({ error: 'bad_actions' }, 400);
  }
  if (await tooManyRuns(player.id)) {
    await logSecurity(user.user_id, 'rate_limited', { scenarioId });
    return json({ error: 'rate_limited' }, 429);
  }

  const { Engine, Content } = await loadEngine();
  const scenario = (Content.scenarios || []).find((s: any) => s.id === scenarioId);
  if (!scenario) return json({ error: 'unknown_scenario' }, 400);

  // Пересчёт. Всё, что было в партии, восстанавливается из seed и журнала:
  // события, цены, жеребьёвки. Ничего из присланного клиентом не участвует
  // в подсчёте, кроме самих действий.
  const built = Engine.resolveScenario(scenario, Content.pool, seed);
  let run: any;
  try {
    run = Engine.simulate(built, seed, actions);
  } catch (e) {
    await logSecurity(user.user_id, 'replay_crashed', { scenarioId, message: String(e) });
    return json({ error: 'replay_failed' }, 400);
  }

  // Партия обязана быть доигранной: если движок всё ещё ждёт решения,
  // значит журнал оборван или в нём есть ход, которого игроку не предлагали.
  if (!run.finished) {
    await logSecurity(user.user_id, 'replay_unfinished', {
      scenarioId, awaiting: run.awaiting?.id ?? null, count: actions.length,
    });
    return json({ error: 'run_unfinished' }, 400);
  }

  // Каждый ход обязан быть из того списка, который движок реально предлагал
  // в этот момент партии. Сам simulate это не проверяет: там достаточно, что
  // вариант существует у события. Поэтому «купить машину без денег» ловится
  // здесь — сверкой с offered.
  const offered: Record<string, string[]> = run.offered || {};
  for (const a of actions) {
    if (!a || a.type === 'trade' || !a.eventId) continue;
    const list = offered[a.eventId];
    if (!list || list.indexOf(a.choiceId) < 0) {
      await logSecurity(user.user_id, 'illegal_choice', {
        scenarioId, eventId: a.eventId, choiceId: a.choiceId,
      });
      return json({ error: 'illegal_choice' }, 400);
    }
  }

  const st = run.state;
  const evaluation = Engine.evaluate(built, st);
  const score = resultScore(Engine, st, evaluation);
  const netWorth = Math.round(Engine.netWorth(st));
  const clientScore = Number.isFinite(body.client_score) ? Math.round(body.client_score) : null;
  const mismatch = clientScore !== null && clientScore !== score;
  if (mismatch) {
    await logSecurity(user.user_id, 'score_mismatch', { scenarioId, clientScore, score });
  }

  const { data: saved, error: runErr } = await db
    .from('runs')
    .upsert({
      player_id: player.id,
      scenario_id: scenarioId,
      scenario_level: scenario.level ?? null,
      cup: !!scenario.cup,
      seed,
      actions,
      action_count: actions.length,
      score,
      grade: evaluation.grade ?? null,
      met: evaluation.met ?? null,
      total: evaluation.total ?? null,
      net_worth: netWorth,
      months: st.month ?? null,
      game_over: !!st.gameOver,
      client_score: clientScore,
      mismatch,
      duration_ms: Number.isFinite(body.duration_ms) ? Math.min(86_400_000, Math.round(body.duration_ms)) : null,
    }, { onConflict: 'player_id,scenario_id,seed,actions_hash', ignoreDuplicates: true })
    .select('id')
    .maybeSingle();

  if (runErr && runErr.code !== '23505') throw new Error('run: ' + runErr.message);

  const runId = saved?.id ?? null;

  if (runId) {
    // Лучший результат по сценарию.
    const { data: best } = await db.from('best_scores')
      .select('score').eq('player_id', player.id).eq('scenario_id', scenarioId).maybeSingle();
    if (!best || score > best.score) {
      await db.from('best_scores').upsert({
        player_id: player.id,
        scenario_id: scenarioId,
        level: scenario.level ?? null,
        score,
        net_worth: netWorth,
        grade: evaluation.grade ?? null,
        cup: !!scenario.cup,
        run_id: runId,
        achieved_at: new Date().toISOString(),
      }, { onConflict: 'player_id,scenario_id' });
    }

    // Прогресс и аналитика.
    await bumpProgress(player.id, scenarioId, st);
    await bumpEventStats(scenarioId, actions);
    // Первая доигранная партия приглашённого — приглашение засчитано.
    await qualifyReferral(player);
  }

  return json({
    ok: true,
    run_id: runId,
    score,
    grade: evaluation.grade ?? null,
    met: evaluation.met ?? null,
    total: evaluation.total ?? null,
    net_worth: netWorth,
    name: player.name,
    duplicate: !runId,
  });
}

async function bumpProgress(playerId: number, scenarioId: string, st: any) {
  const { data: prev } = await db.from('progress').select('*').eq('player_id', playerId).maybeSingle();
  const concepts = new Set<string>([...(prev?.concepts ?? []), ...((st.concepts ?? []) as string[])]);
  const played = new Set<string>([...(prev?.scenarios_played ?? []), scenarioId]);
  await db.from('progress').upsert({
    player_id: playerId,
    concepts: [...concepts].slice(0, 500),
    scenarios_played: [...played].slice(0, 200),
    runs_count: (prev?.runs_count ?? 0) + 1,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'player_id' });
}

async function bumpEventStats(scenarioId: string, actions: any[]) {
  const picks = actions
    .filter((a) => a && !a.type && a.eventId && a.choiceId)
    .slice(0, 300)
    .map((a) => ({ eventId: String(a.eventId), choiceId: String(a.choiceId) }));
  if (!picks.length) return;
  await db.rpc('bump_choices', { p_scenario: scenarioId, p_picks: picks });
}

/* ================================================================
 * Таблица лидеров и прогресс
 * ================================================================ */

/*
 * Таблица лидеров.
 *
 * Раньше «Все партии» были одним списком: у игрока по строке на каждый
 * сценарий (один человек занимал полтаблицы), а баллы «Начала» и
 * «Адской жизни» стояли рядом, хотя сравнивать их нельзя. Теперь таблица
 * делится по уровням, и в каждой у игрока одна строка — его лучший
 * результат на этом уровне.
 */
const LEVELS = [1, 2, 3, 4];

function boardRow(r: any, viewer: MaxUser | null) {
  const anon = !!r.players?.anonymous;
  const me = !!viewer && Number(r.players?.max_user_id) === viewer.user_id;
  return {
    id: r.run_id,
    playerId: me ? 'me' : '',
    me,
    anonymous: anon,
    name: anon ? 'Аноним' : (r.players?.name || 'Игрок'),
    avatar: anon ? null : (r.players?.photo_url || null),
    scenarioId: r.scenario_id,
    level: r.level ?? null,
    cup: r.cup,
    score: r.score,
    netWorth: r.net_worth == null ? null : Number(r.net_worth),
    grade: r.grade,
    at: r.achieved_at,
  };
}

/** Лучшая строка каждого игрока: список уже отсортирован по баллу. */
function bestPerPlayer(rows: any[], limit: number) {
  const seen = new Set<number>();
  const out: any[] = [];
  for (const r of rows) {
    if (seen.has(r.player_id)) continue;
    seen.add(r.player_id);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

async function leaderboard(body: any) {
  const limit = Math.min(100, Math.max(1, Number(body.limit) || 50));
  // Подпись необязательна: таблица публичная. Но если игрок подписан,
  // помечаем его строки флагом me — без того, чтобы раздавать всем
  // настоящие id пользователей MAX.
  let viewer: MaxUser | null = null;
  if (body.launch_params) {
    try { viewer = await verifyLaunchParams(String(body.launch_params)); } catch { viewer = null; }
  }
  const cols = 'player_id, score, net_worth, grade, cup, level, scenario_id, achieved_at, run_id, players(max_user_id, name, photo_url, anonymous)';
  const [cup, rest] = await Promise.all([
    db.from('best_scores').select(cols).eq('cup', true)
      .order('score', { ascending: false }).order('achieved_at', { ascending: true }).limit(500),
    db.from('best_scores').select(cols).eq('cup', false)
      .order('score', { ascending: false }).order('achieved_at', { ascending: true }).limit(2000),
  ]);
  if (cup.error) throw new Error('leaderboard: ' + cup.error.message);
  if (rest.error) throw new Error('leaderboard: ' + rest.error.message);

  let rows = bestPerPlayer(cup.data ?? [], limit).map((r) => boardRow(r, viewer));
  for (const lv of LEVELS) {
    const byLevel = (rest.data ?? []).filter((r: any) => r.level === lv);
    rows = rows.concat(bestPerPlayer(byLevel, limit).map((r) => boardRow(r, viewer)));
  }
  return json({ ok: true, rows, grouped: true });
}

async function getProgress(user: MaxUser) {
  const player = await getPlayer(user);
  await attachReferral(player, user);
  const [{ data: progress }, { data: best }, { data: stats }, referral] = await Promise.all([
    db.from('progress').select('concepts, scenarios_played, runs_count').eq('player_id', player.id).maybeSingle(),
    db.from('best_scores').select('scenario_id, score, grade').eq('player_id', player.id).order('score', { ascending: false }),
    db.rpc('player_stats', { p_player: player.id }),
    referralInfo(player),
  ]);
  return json({
    ok: true,
    player: { id: String(user.user_id), name: player.name, anonymous: !!player.anonymous },
    progress: progress ?? { concepts: [], scenarios_played: [], runs_count: 0 },
    best: best ?? [],
    stats: stats ?? null,
    referral,
  });
}

/* ================================================================
 * Синхронизация прогресса между устройствами
 *
 * История партий восстанавливается из таблицы runs: это те самые партии,
 * которые сервер пересчитал сам, с seed и журналом ходов — по ним экран
 * итогов собирается заново на любом телефоне. Награды хранятся списком
 * в progress.achievements и только объединяются: снять награду клиент
 * не может.
 * ================================================================ */

const ACH_RE = /^[a-z0-9-]{1,40}$/;
const SYNC_RUNS = 60;
const SYNC_REPLAYS = 20;

async function syncProgress(user: MaxUser, body: any) {
  const player = await getPlayer(user);
  await attachReferral(player, user);

  const incoming: string[] = Array.isArray(body.achievements)
    ? body.achievements.filter((x: unknown) => typeof x === 'string' && ACH_RE.test(x)).slice(0, 100)
    : [];

  const { data: prev, error: prevErr } = await db.from('progress')
    .select('concepts, scenarios_played, runs_count, achievements')
    .eq('player_id', player.id).maybeSingle();
  if (prevErr) throw new Error('progress: ' + prevErr.message);

  const had: string[] = prev?.achievements ?? [];
  const achievements = [...new Set([...had, ...incoming])].slice(0, 200);
  if (achievements.length !== had.length) {
    const now = new Date().toISOString();
    const { error } = prev
      ? await db.from('progress').update({ achievements, updated_at: now }).eq('player_id', player.id)
      : await db.from('progress').insert({ player_id: player.id, concepts: [], scenarios_played: [], runs_count: 0, achievements, updated_at: now });
    if (error) throw new Error('achievements: ' + error.message);
  }

  const [{ data: runs, error: runsErr }, referral] = await Promise.all([
    db.from('runs')
      .select('id, scenario_id, scenario_level, seed, actions, score, grade, met, total, net_worth, game_over, created_at')
      .eq('player_id', player.id)
      .order('created_at', { ascending: false })
      .limit(SYNC_RUNS),
    referralInfo(player),
  ]);
  if (runsErr) throw new Error('runs: ' + runsErr.message);

  return json({
    ok: true,
    player: { id: String(user.user_id), name: player.name, anonymous: !!player.anonymous },
    progress: { concepts: prev?.concepts ?? [], scenarios_played: prev?.scenarios_played ?? [], runs_count: prev?.runs_count ?? 0 },
    achievements,
    // Журнал ходов — только у последних партий: их итоги открываются целиком,
    // у старых остаётся строка, как и в памяти телефона.
    runs: (runs ?? []).map((r: any, i: number) => ({
      id: r.id,
      scenario_id: r.scenario_id,
      scenario_level: r.scenario_level,
      score: r.score,
      grade: r.grade,
      met: r.met,
      total: r.total,
      net_worth: r.net_worth == null ? null : Number(r.net_worth),
      game_over: r.game_over,
      created_at: r.created_at,
      seed: i < SYNC_REPLAYS ? r.seed : null,
      actions: i < SYNC_REPLAYS ? r.actions : null,
    })),
    referral,
  });
}

/** «Удалить мой прогресс»: партии, рекорды, места в таблице и награды игрока. */
/* ================================================================
 * Ссылка на результат
 *
 * Игрок делится партией: сервер выдаёт короткий код, ссылка ведёт в бота
 * https://max.ru/<бот>?startapp=r_<код>, и друг видит итог и разбор
 * каждого решения. Что важно для безопасности:
 *   - код — 12 случайных символов [a-z0-9] из crypto (36^12 вариантов),
 *     перебором его не угадать, и по нему нельзя ничего вычислить;
 *   - создать ссылку можно только на СВОЮ партию и только с подписью MAX;
 *     партия при этом проходит ту же проверку движком, что и обычная;
 *   - по коду отдаётся только то, что нужно для показа: сценарий, seed,
 *     ходы, балл и имя (если игрок не скрыл его «Анонимно»). Ни id
 *     игрока, ни id MAX наружу не уходят;
 *   - любой ввод проверяется регуляркой до запроса к базе, а запросы
 *     строятся клиентом Supabase — SQL из строки здесь нет;
 *   - картинка принимается только как PNG (сигнатура файла и размеры
 *     проверяются), не больше ~350 КБ, одна на партию, кладётся в
 *     публичную корзину, писать в которую может только этот сервер.
 * ================================================================ */

const SHARE_RE = /^[a-z0-9]{12}$/;
const CARD_BUCKET = 'fyl-cards';

function newShareCode(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < 12) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      // 252 = 36 * 7: отбрасываем хвост, чтобы буквы выпадали равновероятно
      if (b < 252 && out.length < 12) out += abc[b % 36];
    }
  }
  return out;
}

/** Картинка итога → публичная ссылка. Всё, что не похоже на нашу PNG, отбрасывается. */
async function storeCard(code: string, dataUrl: unknown): Promise<string | null> {
  const PREFIX = 'data:image/png;base64,';
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PREFIX) || dataUrl.length > 480_000) return null;
  let bytes: Uint8Array;
  try {
    const bin = atob(dataUrl.slice(PREFIX.length));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return null;
  }
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33 || SIG.some((b, i) => bytes[i] !== b)) return null;
  // Заголовок IHDR: ширина и высота — по 4 байта начиная с 16-го
  const dv = new DataView(bytes.buffer);
  const w = dv.getUint32(16), h = dv.getUint32(20);
  if (w !== 1080 || h < 600 || h > 3000) return null;
  const { error } = await db.storage.from(CARD_BUCKET)
    .upload(code + '.png', bytes, { contentType: 'image/png', upsert: true, cacheControl: '3600' });
  if (error) { console.error('card upload', error.message); return null; }
  return `${SUPABASE_URL}/storage/v1/object/public/${CARD_BUCKET}/${code}.png`;
}

async function shareRun(user: MaxUser, body: any) {
  const player = await getPlayer(user);
  if (player.banned) return json({ error: 'banned' }, 403);
  const scenarioId = String(body.scenario_id ?? '').slice(0, 64);
  const seed = String(body.seed ?? '').slice(0, 64);
  if (!scenarioId || !seed) return json({ error: 'bad_request' }, 400);

  // seed у каждой партии свой, поэтому игрок + сценарий + seed — это одна партия
  const find = async () => {
    const { data, error } = await db.from('runs').select('id, share_code')
      .eq('player_id', player.id).eq('scenario_id', scenarioId).eq('seed', seed)
      .order('created_at', { ascending: false }).limit(1);
    if (error) throw new Error('share find: ' + error.message);
    return data && data[0] ? data[0] : null;
  };
  let run = await find();
  if (!run) {
    // Партия ещё не дошла до сервера — проверяем её тем же путём, что и обычную
    const res = await submitRun(user, { ...body, action: 'submit' });
    if (!res.ok) return res;
    run = await find();
    if (!run) return json({ error: 'run_not_found' }, 404);
  }

  let code: string | null = run.share_code ?? null;
  for (let i = 0; !code && i < 4; i++) {
    const c = newShareCode();
    const { error } = await db.from('runs').update({ share_code: c }).eq('id', run.id).is('share_code', null);
    if (error && error.code !== '23505') throw new Error('share: ' + error.message);
    const { data: again } = await db.from('runs').select('share_code').eq('id', run.id).maybeSingle();
    code = again?.share_code ?? null;
  }
  if (!code) return json({ error: 'share_failed' }, 500);

  const image_url = body.image ? await storeCard(code, body.image) : null;
  return json({
    ok: true,
    code,
    link: BOT_USERNAME ? `https://max.ru/${BOT_USERNAME}?startapp=r_${code}` : null,
    image_url,
  });
}

/** Публичный просмотр партии по коду: подпись не нужна, писать нечего. */
async function sharedRun(body: any) {
  const code = String(body.code ?? '');
  if (!SHARE_RE.test(code)) return json({ error: 'bad_code' }, 400);
  const { data: run, error } = await db.from('runs')
    .select('scenario_id, seed, actions, score, grade, created_at, player_id')
    .eq('share_code', code).maybeSingle();
  if (error) throw new Error('shared: ' + error.message);
  if (!run) return json({ error: 'not_found' }, 404);
  const { data: p } = await db.from('players').select('name, anonymous, banned').eq('id', run.player_id).maybeSingle();
  if (!p || p.banned) return json({ error: 'not_found' }, 404);
  return json({
    ok: true,
    scenario_id: run.scenario_id,
    seed: run.seed,
    actions: run.actions,
    score: run.score,
    grade: run.grade,
    at: run.created_at,
    name: p.anonymous ? null : String(p.name ?? '').slice(0, 40),
  });
}

async function resetProgress(user: MaxUser) {
  const player = await getPlayer(user);
  // Рекорды ссылаются на партии, поэтому удаляются первыми.
  for (const table of ['best_scores', 'runs', 'progress']) {
    const { error } = await db.from(table).delete().eq('player_id', player.id);
    if (error) throw new Error(table + ': ' + error.message);
  }
  return json({ ok: true });
}

/* ================================================================
 * Точка входа
 * ================================================================ */

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  let body: any;
  try {
    const text = await req.text();
    // Самый крупный запрос — ссылка с картинкой итога (~250 КБ)
    if (text.length > 900_000) return json({ error: 'payload_too_large' }, 413);
    body = JSON.parse(text || '{}');
  } catch {
    return json({ error: 'bad_json' }, 400);
  }

  const action = String(body.action ?? '');

  try {
    // Публичное чтение таблицы лидеров: подпись не нужна, писать нечего.
    if (action === 'leaderboard') return await leaderboard(body);
    // Чужая партия по ссылке — тоже только чтение
    if (action === 'shared') return await sharedRun(body);

    let user = await verifyLaunchParams(String(body.launch_params ?? ''));
    if (!user && DEV_ALLOW_UNSIGNED && body.dev_user_id) {
      // Только для отладки вне MAX; включается секретом FYL_DEV_ALLOW_UNSIGNED.
      user = { user_id: Number(body.dev_user_id), name: String(body.dev_name ?? 'Тестер') };
    }
    if (!user) {
      await logSecurity(null, 'bad_signature', { action, ...lastAuthDiag });
      return json({ error: 'unauthorized' }, 401);
    }

    if (action === 'submit') return await submitRun(user, body);
    if (action === 'share') return await shareRun(user, body);
    if (action === 'privacy') {
      // «Анонимно»: имя и аватарка не показываются в таблице лидеров.
      const player = await getPlayer(user);
      const anonymous = !!body.anonymous;
      const { error } = await db.from('players').update({ anonymous }).eq('id', player.id);
      if (error) throw new Error('privacy: ' + error.message);
      return json({ ok: true, anonymous });
    }
    if (action === 'progress') return await getProgress(user);
    if (action === 'sync') return await syncProgress(user, body);
    if (action === 'reset') return await resetProgress(user);
    return json({ error: 'unknown_action' }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: 'server_error', detail: String(e).slice(0, 300) }, 500);
  }
});
