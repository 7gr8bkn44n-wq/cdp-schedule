// CDP 일정 알림 서버 (Cloudflare Workers + D1)
// 저장하는 것: 기기의 알림 주소, 관심 과정 코드, 신청한 회차. 이름·사번·메모는 받지 않는다.
// 이 저장소의 main에 합치면 Cloudflare가 자동으로 새 버전을 올린다 (Root directory: server)
import '../../plan.js';
const { CDP } = globalThis, te = new TextEncoder(), S = crypto.subtle;
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length } return o };
const HOST = /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const BATCH = 45, AGAIN = 1, GAP = 290000; // 접수 시작일 알림(slot a)만, 답이 없으면 5분 뒤 한 번 더 보낸다. 나머지는 한 번만 보낸다

let ready;
const init = env => ready ??= env.DB.batch([
  'CREATE TABLE IF NOT EXISTS conf(k TEXT PRIMARY KEY, v TEXT)',
  "CREATE TABLE IF NOT EXISTS sub(id TEXT PRIMARY KEY, ep TEXT NOT NULL, body TEXT NOT NULL, sent TEXT NOT NULL DEFAULT '', tst INTEGER NOT NULL DEFAULT 0, upd INTEGER NOT NULL)",
  'CREATE TABLE IF NOT EXISTS pick(sub TEXT NOT NULL, c TEXT NOT NULL, done TEXT NOT NULL, PRIMARY KEY(sub, c)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS pick_c ON pick(c)',
  // 도착 확인. due: 보낸 알림, got: 휴대폰이 띄웠다고 답한 알림, n: 다시 보낸 횟수, at: 마지막으로 보낸 때, gt: 답이 온 때
  "CREATE TABLE IF NOT EXISTS ack(id TEXT PRIMARY KEY, due TEXT NOT NULL DEFAULT '', got TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0, gt INTEGER NOT NULL DEFAULT 0)",
  // 관리자가 D1 Console에서 휴대폰 한 대에 예약하는 시험 알림. at: 보낼 때, n: 보낸 횟수, last: 마지막으로 보낸 때, got: 휴대폰이 띄운 때
  'CREATE TABLE IF NOT EXISTS demo(id TEXT PRIMARY KEY, at INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0, got INTEGER NOT NULL DEFAULT 0)',
  // 전체 알림. 관리자가 D1 Console에서 한 줄 넣으면 본인 휴대폰에만 시험으로 가고, ok를 1로 바꾸면 모두에게 간다
  // tab: 누르면 열 탭, at: 넣은 때, test·tid·tgot: 시험을 보낸 때·휴대폰·띄운 때, go: 전체 발송을 시작한 때
  "CREATE TABLE IF NOT EXISTS notice(no INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, tab TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT (unixepoch()*1000), ok INTEGER NOT NULL DEFAULT 0, test INTEGER NOT NULL DEFAULT 0, tid TEXT NOT NULL DEFAULT '', tgot INTEGER NOT NULL DEFAULT 0, go INTEGER NOT NULL DEFAULT 0)",
  // 전체 알림을 띄울 줄 아는 휴대폰. body: 암호화해 둔 신호, no: 마지막으로 보낸 알림 번호, got: 띄운 때
  'CREATE TABLE IF NOT EXISTS hear(id TEXT PRIMARY KEY, body TEXT NOT NULL, no INTEGER NOT NULL DEFAULT 0, got INTEGER NOT NULL DEFAULT 0)'
].map(q => env.DB.prepare(q))).catch(e => { ready = null; throw e });

// 알림 서비스에 신분을 밝히는 열쇠. 처음 실행될 때 만들어 데이터베이스에 보관한다
let keys;
const vapid = async env => {
  if (keys) return keys;
  const read = () => env.DB.prepare("SELECT v FROM conf WHERE k='vapid'").first('v');
  let v = await read();
  if (!v) {
    const p = await S.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    await env.DB.prepare("INSERT OR IGNORE INTO conf VALUES('vapid', ?)").bind(JSON.stringify({ pub: b64u(await S.exportKey('raw', p.publicKey)), jwk: await S.exportKey('jwk', p.privateKey) })).run();
    v = await read();
  }
  const o = JSON.parse(v);
  return keys = { pub: o.pub, key: await S.importKey('jwk', o.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
};
const auth = async (env, aud, memo) => memo[aud] ??= (async () => {
  const k = await vapid(env), e = o => b64u(te.encode(JSON.stringify(o)));
  const h = e({ typ: 'JWT', alg: 'ES256' }) + '.' + e({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.APP + '/cdp-schedule/' });
  return `vapid t=${h}.${b64u(await S.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.key, te.encode(h)))}, k=${k.pub}`;
})();

// RFC 8291. 내용은 늘 '1'(깨우기 신호)이라 등록할 때 한 번만 암호화해 두고 다시 쓴다
export const seal = async (p256dh, authKey, text) => {
  const ua = un(p256dh), sec = un(authKey), pair = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const as = new Uint8Array(await S.exportKey('raw', pair.publicKey)), salt = crypto.getRandomValues(new Uint8Array(16));
  const dh = await S.deriveBits({ name: 'ECDH', public: await S.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, pair.privateKey, 256);
  const hk = async (ikm, salt, info, n) => new Uint8Array(await S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await S.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  const ikm = await hk(dh, sec, cat(te.encode('WebPush: info\0'), ua, as), 32);
  const key = await S.importKey('raw', await hk(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv: await hk(ikm, salt, te.encode('Content-Encoding: nonce\0'), 12) }, key, cat(te.encode(text), new Uint8Array([2]))));
  return b64u(cat(salt, new Uint8Array([0, 0, 16, 0, 65]), as, ct));
};
const push = async (env, s, memo, ttl = 28800) => (await fetch(s.ep, { method: 'POST', body: un(s.body), headers: { Authorization: await auth(env, new URL(s.ep).origin, memo), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' } })).status;
const drop = (env, id) => env.DB.batch([env.DB.prepare('DELETE FROM sub WHERE id=?').bind(id), env.DB.prepare('DELETE FROM pick WHERE sub=?').bind(id), env.DB.prepare('DELETE FROM ack WHERE id=?').bind(id), env.DB.prepare('DELETE FROM demo WHERE id=?').bind(id), env.DB.prepare('DELETE FROM hear WHERE id=?').bind(id)]);
const idOf = async ep => b64u(await S.digest('SHA-256', te.encode(ep)));

const run = async (env, now) => {
  const { today, slot } = CDP.kst(now), get = (u, f) => fetch(u + f + '?' + now).then(r => { if (!r.ok) throw Error(f + ' ' + r.status); return r.json() });
  // 저장소 주소가 막히거나 응답하지 않으면 앱 주소에 있는 같은 파일을 읽는다
  const j = f => get(env.DATA, f).catch(e => { console.warn(String(e)); return get(env.DATA2, f) });
  const [base, sched] = await Promise.all([j('base.json'), j('sched.json')]), items = CDP.due(base, sched, today, slot);
  if (!items.length) return { today, slot, items: 0 };
  await init(env);
  const { results } = await env.DB.prepare("SELECT s.id, s.ep, s.body, json_group_array(json_object('c', p.c, 'done', p.done)) AS ps FROM sub s JOIN pick p ON p.sub=s.id WHERE s.sent<>?1 AND p.c IN (SELECT value FROM json_each(?2)) GROUP BY s.id LIMIT " + BATCH)
    .bind(today + slot, JSON.stringify([...new Set(items.map(i => i.c))])).all();
  const memo = {}, ok = [], out = [], count = {}, again = {};
  await Promise.all(results.map(async s => {
    const picks = JSON.parse(s.ps).map(p => ({ c: p.c, done: p.done ? p.done.split(',') : [] }));
    if (!CDP.mine(items, picks).length) return ok.push(s.id);
    const st = await push(env, s, memo).catch(() => 0); count[st] = (count[st] || 0) + 1;
    if (st == 404 || st == 410) await drop(env, s.id); else if (st >= 200 && st < 300) { ok.push(s.id); out.push(s.id) }
  }));
  if (ok.length) await env.DB.prepare('UPDATE sub SET sent=?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(today + slot, JSON.stringify(ok)).run();
  // 도착 확인을 할 줄 아는 휴대폰(ack 줄이 있는 휴대폰)만 기다렸다가 다시 보낸다
  if (out.length) await env.DB.prepare('UPDATE ack SET due=?1, n=0, at=?2 WHERE id IN (SELECT value FROM json_each(?3))').bind(today + slot, now, JSON.stringify(out)).run();
  const late = slot == 'a' && BATCH > results.length ? (await env.DB.prepare('SELECT s.id, s.ep, s.body FROM ack a JOIN sub s ON s.id=a.id WHERE a.due=?1 AND a.got<>?1 AND a.n<?2 AND a.at<=?3 LIMIT ?4').bind(today + slot, AGAIN, now - GAP, BATCH - results.length).all()).results : [];
  if (late.length) await env.DB.prepare('UPDATE ack SET n=n+1, at=?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(now, JSON.stringify(late.map(s => s.id))).run();
  await Promise.all(late.map(async s => { const st = await push(env, s, memo).catch(() => 0); again[st] = (again[st] || 0) + 1; if (st == 404 || st == 410) await drop(env, s.id) }));
  return { today, slot, items: items.length, picked: results.length, status: count, again };
};

// 진짜 알림이 나가는 시간 앞뒤(8:00~9:00, 11:00~12:00)에는 시험 알림을 보내지 않는다
const busy = t => { const m = Math.floor((t + 324e5) / 6e4) % 1440; return m >= 480 && m < 540 || m >= 660 && m < 720 };
const demo = async (env, now) => {
  await init(env); if (busy(now)) return;
  const { results } = await env.DB.prepare('SELECT s.id, s.ep, s.body FROM demo d JOIN sub s ON s.id=d.id WHERE d.got=0 AND d.at<=?1 AND d.at>?1-7200000 AND (d.n=0 OR d.n<=?2 AND d.last<=?3) LIMIT 5').bind(now, AGAIN, now - GAP).all();
  if (!results.length) return;
  await env.DB.prepare('UPDATE demo SET n=n+1, last=?1 WHERE id IN (SELECT value FROM json_each(?2))').bind(now, JSON.stringify(results.map(s => s.id))).run();
  const memo = {}, count = {};
  await Promise.all(results.map(async s => { const st = await push(env, s, memo).catch(() => 0); count[st] = (count[st] || 0) + 1; if (st == 404 || st == 410) await drop(env, s.id) }));
  return { demo: results.length, status: count };
};

// 전체 알림. 가장 최근에 넣은 한 건만 본다. 시험을 보낸 적이 없으면 ok가 1이어도 전체로 보내지 않는다
const DAY = 864e5, calm = t => { const m = Math.floor((t + 324e5) / 6e4) % 1440; return m >= 540 && m < 1260 && !busy(t) }; // 오전 9시~오후 9시
const notice = async (env, now) => {
  await init(env); if (busy(now)) return;
  const q = (s, ...a) => env.DB.prepare(s).bind(...a), n = await env.DB.prepare('SELECT * FROM notice ORDER BY no DESC LIMIT 1').first();
  if (!n) return;
  if (!n.test) { // 넣기 직전 10분 안에 '테스트 알림 보내기'를 마지막으로 누른 휴대폰 한 대에만 보낸다
    if (now - n.at > 6e5) return;
    const s = await q('SELECT s.id, s.ep, h.body FROM sub s LEFT JOIN hear h ON h.id=s.id WHERE s.tst<=?1 AND s.tst>?1-600000 ORDER BY s.tst DESC LIMIT 1', n.at + 999).first();
    if (!s?.body) return;
    await q('UPDATE notice SET test=?, tid=? WHERE no=?', now, s.id, n.no).run();
    return { notice: n.no, test: await push(env, s, {}).catch(() => 0) };
  }
  if (!n.ok || !calm(now)) return;
  if (!n.go) await q('UPDATE notice SET go=? WHERE no=?', n.go = now, n.no).run();
  if (now - n.go > 3 * DAY) return;
  const { results } = await q('SELECT s.id, s.ep, h.body FROM hear h JOIN sub s ON s.id=h.id WHERE h.no<>? LIMIT 40', n.no).all();
  if (!results.length) return;
  // 두 번 가지 않게 보내기 전에 먼저 적는다. 분명히 실패한 것만 처음 30분 동안 다시 보낸다
  await q('UPDATE hear SET no=?1, got=0 WHERE id IN (SELECT value FROM json_each(?2))', n.no, JSON.stringify(results.map(s => s.id))).run();
  const memo = {}, count = {}, bad = [];
  await Promise.all(results.map(async s => { const st = await push(env, s, memo, 86400).catch(() => 0); count[st] = (count[st] || 0) + 1; if (st == 404 || st == 410) await drop(env, s.id); else if (st < 200 || st > 299) bad.push(s.id) }));
  if (bad.length && now - n.go < 18e5) await q('UPDATE hear SET no=0 WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(bad)).run();
  return { notice: n.no, sent: results.length, status: count };
};

const handle = async (req, env) => {
  const url = new URL(req.url), extra = env.TEST_HOST || '';
  if (req.method == 'GET' && url.pathname == '/key') { await init(env); return { key: (await vapid(env)).pub } }
  if (extra && url.pathname == '/run') return run(env, +url.searchParams.get('t')); // 내 컴퓨터에서 시험할 때만
  if (extra && url.pathname == '/demo') return await demo(env, +url.searchParams.get('t')) || {};
  if (extra && url.pathname == '/cast') return await notice(env, +url.searchParams.get('t')) || {};
  if (req.method != 'POST' || req.headers.get('Origin') != env.APP) return [403, 'no'];
  const raw = await req.text(); if (raw.length > 20000) return [413, 'big'];
  let b, ep; try { b = JSON.parse(raw); ep = new URL(b.endpoint) } catch { return [400, 'bad'] }
  if (b.endpoint.length > 1000 || !(ep.protocol == 'https:' && HOST.test(ep.hostname) || extra && ep.host == extra)) return [400, 'endpoint'];
  await init(env); const id = await idOf(b.endpoint), q = (s, ...a) => env.DB.prepare(s).bind(...a);
  if (url.pathname == '/unsub') { await drop(env, id); return { ok: 1 } }
  if (url.pathname == '/ack') { // 휴대폰이 앱을 열 때(got 없음)와 예약 알림을 띄웠을 때(got) 답한다
    if (!await q('SELECT 1 FROM sub WHERE id=?', id).first()) return [404, 'none'];
    if (b.keys && !await q('SELECT 1 FROM hear WHERE id=?', id).first()) try { await q('INSERT OR IGNORE INTO hear(id, body) VALUES(?,?)', id, await seal(b.keys.p256dh, b.keys.auth, 'n')).run() } catch (e) { console.warn(String(e)) }
    if (b.got && !busy(Date.now()) && (await q('UPDATE demo SET got=? WHERE id=? AND n>0 AND got=0 AND last>?', Date.now(), id, Date.now() - 18e5).run()).meta.changes) return { ok: 1 };
    const t = Date.now(), k = CDP.kst(t), m = Math.floor((t + 324e5) / 6e4) % 1440, g = b.got && m >= (k.slot == 'a' ? 510 : 690) ? k.today + k.slot : '';
    await env.DB.batch([q('INSERT OR IGNORE INTO ack(id) VALUES(?)', id), ...g ? [q('UPDATE ack SET got=?, gt=? WHERE id=?', g, t, id)] : []]);
    return { ok: 1 };
  }
  if (url.pathname == '/notice') { // 전체 알림 신호를 받은 휴대폰이 문구를 가져간다. 보낸 적이 없는 휴대폰에는 주지 않는다
    const n = await q('SELECT * FROM notice WHERE no=(SELECT no FROM hear WHERE id=?1) OR tid=?1 ORDER BY no DESC LIMIT 1', id).first(); if (!n) return [404, 'none'];
    const t = Date.now(); await env.DB.batch([q('UPDATE notice SET tgot=? WHERE no=? AND tid=? AND tgot=0', t, n.no, id), q('UPDATE hear SET got=? WHERE id=? AND no=? AND got=0', t, id, n.no)]);
    return { no: n.no, t: n.title, b: n.body, tab: n.tab };
  }
  if (url.pathname == '/test') {
    const s = await q('SELECT * FROM sub WHERE id=?', id).first(); if (!s) return [404, 'none'];
    if (Date.now() - s.tst < 20000) return [429, 'wait'];
    await q('UPDATE sub SET tst=? WHERE id=?', Date.now(), id).run();
    const st = await push(env, s, {}); if (st == 404 || st == 410) await drop(env, id);
    return st < 300 ? { ok: 1 } : [502, 'push ' + st];
  }
  if (url.pathname == '/sub') {
    const picks = b.picks; if (!Array.isArray(picks) || picks.length > 250 || !picks.every(p => /^[a-z0-9]{1,8}$/.test(p?.c) && Array.isArray(p.done) && p.done.length < 20 && p.done.every(d => typeof d == 'string' && d.length < 21 && !d.includes(',')))) return [400, 'picks'];
    const old = await q('SELECT 1 FROM sub WHERE id=?', id).first();
    let body = ''; if (!old) try { if (un(b.keys.p256dh).length != 65 || un(b.keys.auth).length != 16) throw 0; body = await seal(b.keys.p256dh, b.keys.auth, '1') } catch { return [400, 'keys'] }
    await env.DB.batch([old ? q('UPDATE sub SET upd=? WHERE id=?', Date.now(), id) : q('INSERT OR REPLACE INTO sub(id, ep, body, upd) VALUES(?,?,?,?)', id, b.endpoint, body, Date.now()),
      q('DELETE FROM pick WHERE sub=?', id), q("INSERT OR REPLACE INTO pick SELECT ?1, json_extract(value,'$.c'), json_extract(value,'$.d') FROM json_each(?2)", id, JSON.stringify(picks.map(p => ({ c: p.c, d: p.done.join(',') }))))]);
    return { ok: 1 };
  }
  return [404, 'no'];
};
export default {
  async fetch(req, env) {
    const h = { 'Access-Control-Allow-Origin': env.APP, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (req.method == 'OPTIONS') return new Response(null, { headers: h });
    try { const r = await handle(req, env); return Array.isArray(r) ? Response.json({ error: r[1] }, { status: r[0], headers: h }) : Response.json(r, { headers: h }) }
    catch (e) { console.error(e); return Response.json({ error: 'server' }, { status: 500, headers: h }) }
  },
  async scheduled(ev, env) {
    if (ev.cron == '* * * * *') { for (const f of [demo, notice]) { const r = await f(env, ev.scheduledTime).catch(e => { console.error(e) }); if (r) console.log(JSON.stringify(r)) } return }
    console.log(JSON.stringify(await run(env, ev.scheduledTime)));
  }
};
