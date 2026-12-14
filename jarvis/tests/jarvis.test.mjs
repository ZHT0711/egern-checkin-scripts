// JarvisAI 签到与补给箱脚本测试：覆盖令牌捕获、签到、上限、开箱、封禁、各 action 与异常分支。
// 全部为本地 mock，不发起真实网络请求，不含真实凭据。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'jarvis.egern.js'), 'utf8');
const tmp = mkdtempSync(join(tmpdir(), 'jv-'));
const modPath = join(tmp, 'mod.mjs');
writeFileSync(modPath, src);
const { default: entry } = await import(pathToFileURL(modPath).href);

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const nowSec = Math.floor(Date.now() / 1000);
const mkToken = (sub, exp) => [b64({ alg: 'HS256' }), b64({ sub, exp }), 'sig'].join('.');

const AUTH = 'jarvis.auth.v1';
const STATUS_URL = 'GET https://jarvisai.to/perks/api/status';
const CHECKIN_URL = 'POST https://jarvisai.to/perks/api/checkin';
const REFRESH_URL = 'POST https://jarvisai.to/api/v1/auth/refresh';
const ME_URL = 'GET https://jarvisai.to/api/v1/auth/me';

function makeCtx(routes) {
  const store = new Map();
  const notes = [];
  const calls = [];
  const ctx = {
    env: {},
    storage: { get: k => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, v) },
    notify: n => { notes.push(n); },
    http: {
      get: async (url, o) => handle('GET', url, o),
      post: async (url, o) => handle('POST', url, o)
    }
  };
  async function handle(method, url, options) {
    calls.push({ method, url, auth: options.headers.Authorization || '', body: options.body });
    const route = routes[method + ' ' + url];
    if (!route) return { status: 404, text: async () => '404 page not found' };
    const r = typeof route === 'function' ? route(options, calls) : route;
    if (r && r.network) throw new Error('network down');
    return { status: r.status, text: async () => JSON.stringify(r.body) };
  }
  return { ctx, store, notes, calls };
}

const ok = data => ({ status: 200, body: { code: 0, message: 'success', data } });
const raw = data => ({ status: 200, body: data });
const saved = (over = {}) => JSON.stringify({
  access: mkToken('u1', nowSec + 3600), refresh: 'rt-1', subject: 'u1',
  expiresAt: Date.now() + 3600000, generation: 'g1', seed: '', ...over
});
const text = notes => notes.map(n => n.subtitle + ' | ' + n.body).join('\n');

const status = (over = {}) => ({
  user: { id: 1, name: 'tester', banned: false },
  checkin: { done: false, amount: 340, streak: 2, tomorrow: 360, ladder: [300, 320, 340, 360, 380, 400, 420], month: [], today: '20261214' },
  spend: 236.5,
  rebate: { times: 2, usd: 100, every: 100, pay: 50, max: 10 },
  astra: { cap: 46.2, used: 12.4, left: 33.8, sol_yday: 231, floor: 100, ratio: 0.3, new_days: 3 },
  boxes: { 1: 0, 2: 0, 3: 0 },
  box_at: { 1: 50, 2: 200, 3: 500 },
  recent: [],
  invite: { link: 'https://jarvisai.to/register?aff=X', count: 0, paid: 0, usd: 200, max_people: 500, max_usd: 100000 },
  tg: null,
  ...over
});

function captureCtx(body, url = 'https://jarvisai.to/api/v1/auth/login', auth = '') {
  const { ctx, store, notes } = makeCtx({});
  ctx.request = { url, headers: { get: h => (h === 'authorization' ? auth : null) } };
  if (body !== null) ctx.response = { status: 200, text: async () => JSON.stringify(body) };
  return { ctx, store, notes };
}

test('捕获登录响应并保存令牌', async () => {
  const { ctx, store, notes } = captureCtx({ code: 0, message: 'ok', data: {
    access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-1', expires_in: 3600, user: { id: 'u1' }
  } });
  const out = await entry(ctx);
  const s = JSON.parse(store.get(AUTH));
  assert.equal(s.refresh, 'rt-1');
  assert.equal(s.subject, 'u1');
  assert.ok(s.expiresAt > Date.now());
  assert.equal(JSON.parse(out.body).data.refresh_token, 'rt-1');
  assert.equal(notes[0].subtitle, '登录信息已获取');
});

test('拒绝非令牌响应', async () => {
  for (const body of [
    { code: 0, data: { requires_2fa: true, access_token: mkToken('u1', nowSec + 60) } },
    { code: 'UNAUTHORIZED', message: 'x', data: { access_token: mkToken('u1', nowSec + 60) } },
    { code: 0, message: 'ok' },
    { code: 0, data: { refresh_token: 'rt' } }
  ]) {
    const { ctx, store } = captureCtx(body);
    await entry(ctx);
    assert.equal(store.get(AUTH), undefined);
  }
});

test('/auth/me 请求头兜底捕获', async () => {
  const at = mkToken('u9', nowSec + 3600);
  const { ctx, store } = captureCtx(null, 'https://jarvisai.to/api/v1/auth/me', 'Bearer ' + at);
  await entry(ctx);
  const s = JSON.parse(store.get(AUTH));
  assert.equal(s.access, at);
  assert.equal(s.refresh, '');
});

test('非本域请求不捕获', async () => {
  const { ctx, store } = captureCtx({ code: 0, data: { access_token: mkToken('u1', nowSec + 60), refresh_token: 'rt' } },
    'https://evil.example.com/api/v1/auth/login');
  await entry(ctx);
  assert.equal(store.get(AUTH), undefined);
});

test('签到成功并自动开完三档箱子', async () => {
  let st = status({ boxes: { 1: 2, 2: 1, 3: 1 } });
  const opened = [];
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => raw(st),
    [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true, streak: 3 } }; return raw({ amount: 340, streak: 3 }); },
    'POST https://jarvisai.to/perks/api/open/1': () => { opened.push(1); st = { ...st, boxes: { ...st.boxes, 1: st.boxes[1] - 1 } }; return raw({ box_id: opened.length, tier: 1, rarity: 'normal', amount: 25, left: st.boxes[1] }); },
    'POST https://jarvisai.to/perks/api/open/2': () => { opened.push(2); st = { ...st, boxes: { ...st.boxes, 2: st.boxes[2] - 1 } }; return raw({ box_id: 9, tier: 2, rarity: 'rare', amount: 200, left: 0 }); },
    'POST https://jarvisai.to/perks/api/open/3': () => { opened.push(3); st = { ...st, boxes: { ...st.boxes, 3: st.boxes[3] - 1 } }; return raw({ box_id: 10, tier: 3, rarity: 'legend', amount: 2000, left: 0 }); },
    [ME_URL]: ok({ id: 1, balance: 128.5 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  const t = text(notes);
  assert.equal(notes[0].subtitle, '签到成功');
  assert.match(t, /本次奖励：\+\$340（连续第 3 天）/);
  assert.match(t, /开箱 4 次，合计 \+\$2250/);
  assert.match(t, /Mark I：普通 \$25、普通 \$25/);
  assert.match(t, /Mark II：稀有 \$200/);
  assert.match(t, /Mark III：传说 \$2000/);
  assert.match(t, /当前余额：\$128\.5/);
  assert.match(t, /签到日期：2026-12-14/);
  assert.deepEqual(opened, [1, 1, 2, 3]);
});

test('今天已签到时不再领取但仍开箱', async () => {
  let st = status({ checkin: { ...status().checkin, done: true }, boxes: { 1: 1, 2: 0, 3: 0 } });
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: () => raw(st),
    'POST https://jarvisai.to/perks/api/open/1': () => { st = { ...st, boxes: { ...st.boxes, 1: 0 } }; return raw({ tier: 1, rarity: 'normal', amount: 30, left: 0 }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  // 本次运行的产出是开箱，标题按设计覆盖为「开箱完成」。
  assert.equal(notes[0].subtitle, '开箱完成');
  assert.ok(!calls.some(c => c.url.endsWith('/checkin')));
  assert.match(text(notes), /今天已领取/);
  assert.match(text(notes), /开箱 1 次/);
});

test('签到额度到上限时不加额度但连签照算', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => raw(st),
    [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true } }; return raw({ amount: 0, streak: 5, capped: true, cap: 500 }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '已到签到上限');
  assert.match(text(notes), /已到 \$500 上限（邀请、补给箱等其他奖励不算在内），今天签到不加额度，连签照算（连续第 5 天）/);
});

test('领取后状态未确认时不谎报成功', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => raw(status()),
    [CHECKIN_URL]: raw({ amount: 340, streak: 3 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '运行未完成');
  assert.match(notes[0].body, /未确认/);
});

test('签到请求失败但服务端已确认签到', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => raw(st),
    [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true } }; return { status: 502, body: { error: 'bad gateway' } }; }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '今日已签到（状态已确认）');
  assert.match(text(notes), /服务端确认今天已签到/);
});

test('签到 400 时直接报错不重查', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: raw(status()),
    [CHECKIN_URL]: { status: 400, body: { error: '参数错误' } }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '运行未完成');
  assert.match(notes[0].body, /参数错误/);
  assert.equal(calls.filter(c => c.url.endsWith('/status')).length, 1);
});

test('开箱失败不重发同一档', async () => {
  let st = status({ boxes: { 1: 3, 2: 0, 3: 0 } });
  let attempts = 0;
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => raw(st),
    [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true } }; return raw({ amount: 300, streak: 1 }); },
    'POST https://jarvisai.to/perks/api/open/1': () => { attempts++; return { network: true }; }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(attempts, 1);
  assert.match(text(notes), /⚠️ Mark I：网络请求失败或超时/);
  assert.ok(!text(notes).includes('开箱 1 次'));
});

test('开箱后剩余数量以响应 left 为准', async () => {
  let st = status({ boxes: { 1: 5, 2: 0, 3: 0 } });
  let n = 0;
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => raw(st),
    [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true } }; return raw({ amount: 300, streak: 1 }); },
    'POST https://jarvisai.to/perks/api/open/1': () => { n++; return raw({ tier: 1, rarity: 'normal', amount: 20, left: n === 1 ? 1 : 0 }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(n, 2);
  assert.match(text(notes), /开箱 2 次/);
});

test('账号被停用时跳过签到与开箱', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: raw(status({ user: { id: 1, name: 'x', banned: true }, boxes: { 1: 2, 2: 2, 3: 2 } }))
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '账号已停用');
  assert.equal(calls.length, 1);
});

test('status 动作只查询状态', async () => {
  const { ctx, notes, calls } = makeCtx({ [STATUS_URL]: raw(status({ boxes: { 1: 2, 2: 0, 3: 0 } })) });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'status' };
  await entry(ctx);
  assert.equal(notes[0].subtitle, '状态已获取');
  assert.match(text(notes), /连续签到：2 天/);
  assert.match(text(notes), /签到阶梯：\$300 起，每天 \+\$20，第 7 天 \$420 封顶；断签从 \$300 重来/);
  assert.match(text(notes), /今日消费：\$236\.50/);
  assert.match(text(notes), /Astra 额度：\$33\.80 \/ \$46\.20/);
  assert.ok(!calls.some(c => c.method === 'POST'));
});

test('open 动作只开箱不签到', async () => {
  let st = status({ boxes: { 1: 0, 2: 0, 3: 1 } });
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: () => raw(st),
    'POST https://jarvisai.to/perks/api/open/3': () => { st = { ...st, boxes: { ...st.boxes, 3: 0 } }; return raw({ tier: 3, rarity: 'rare', amount: 700, left: 0 }); }
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'open' };
  await entry(ctx);
  assert.equal(notes[0].subtitle, '开箱完成');
  assert.ok(!calls.some(c => c.url.endsWith('/checkin')));
  assert.match(text(notes), /Mark III：稀有 \$700/);
});

test('open 动作没有可用箱子', async () => {
  const { ctx, notes } = makeCtx({ [STATUS_URL]: raw(status()) });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'open' };
  await entry(ctx);
  assert.equal(notes[0].subtitle, '无可用补给箱');
});

test('access 过期时自动刷新并轮换 refresh_token', async () => {
  let sentRefresh = null;
  let st = status();
  const { ctx, notes, store, calls } = makeCtx({
    [REFRESH_URL]: o => {
      sentRefresh = JSON.parse(o.body).refresh_token;
      return ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-new', expires_in: 3600 });
    },
    [STATUS_URL]: () => raw(st),
    [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true } }; return raw({ amount: 300, streak: 1 }); }
  });
  const stale = mkToken('u1', nowSec - 10);
  ctx.storage.set(AUTH, saved({ access: stale, expiresAt: Date.now() - 10000 }));
  await entry(ctx);
  assert.equal(sentRefresh, 'rt-1');
  assert.equal(JSON.parse(store.get(AUTH)).refresh, 'rt-new');
  assert.ok(calls.filter(c => c.url.includes('/perks/')).every(c => c.auth !== 'Bearer ' + stale));
});

test('请求体按 JSON 字符串发送', async () => {
  let rawBody = null;
  const { ctx } = makeCtx({
    [REFRESH_URL]: o => { rawBody = o.body; return ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-2', expires_in: 3600 }); },
    [STATUS_URL]: raw(status({ checkin: { ...status().checkin, done: true } }))
  });
  ctx.storage.set(AUTH, saved({ access: mkToken('u1', nowSec - 10), expiresAt: Date.now() - 10000 }));
  await entry(ctx);
  assert.equal(typeof rawBody, 'string');
  assert.deepEqual(JSON.parse(rawBody), { refresh_token: 'rt-1' });
});

test('401 触发一次刷新重试', async () => {
  let first = true;
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => {
      if (first) { first = false; return { status: 401, body: { error: '请先登录' } }; }
      return raw(status({ checkin: { ...status().checkin, done: true } }));
    },
    [REFRESH_URL]: ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-2', expires_in: 3600 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '今日已签到');
});

test('refresh 被拒绝时清除失效凭据', async () => {
  const { ctx, notes, store } = makeCtx({
    [REFRESH_URL]: { status: 401, body: { code: 'UNAUTHORIZED', message: 'invalid' } }
  });
  ctx.storage.set(AUTH, saved({ access: mkToken('u1', nowSec - 10), refresh: 'rt-dead', expiresAt: Date.now() - 10000 }));
  await entry(ctx);
  assert.match(notes[0].body, /刷新令牌已失效/);
  const s = JSON.parse(store.get(AUTH));
  assert.ok(!s.access && !s.refresh);
});

test('无登录信息时提示先登录', async () => {
  const { ctx, notes } = makeCtx({});
  await entry(ctx);
  assert.match(notes[0].body, /尚未获取登录信息/);
});

test('非 JSON 响应不崩溃', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.http.get = async () => ({ status: 200, text: async () => '<html>challenge</html>' });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(notes[0].body, /非 JSON/);
});

test('签到状态字段缺失时报错', async () => {
  const { ctx, notes } = makeCtx({ [STATUS_URL]: raw({ user: { id: 1 }, checkin: {} }) });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(notes[0].body, /格式与预期不符/);
});

test('clear 动作清除会话', async () => {
  const { ctx, notes, store } = makeCtx({});
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'clear' };
  await entry(ctx);
  const s = JSON.parse(store.get(AUTH));
  assert.ok(!s.access && !s.refresh);
  assert.equal(notes[0].subtitle, '本地会话已清除');
});

test('拒绝非法 action', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.env = { action: 'hack' };
  await entry(ctx);
  assert.match(notes[0].body, /checkin、open、status 或 clear/);
});

test('运行中会话被替换时中止', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => {
      ctx.storage.set(AUTH, JSON.stringify({ access: 'other', generation: 'changed' }));
      return raw(status());
    }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(notes[0].body, /运行中发生变化/);
});

test('并发锁阻止重复运行', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.storage.set('jarvis.run.lock.v1', String(Date.now()));
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '已有任务运行中');
});

test('手动令牌导入', async () => {
  const { ctx, notes, store } = makeCtx({
    [STATUS_URL]: raw(status({ checkin: { ...status().checkin, done: true } }))
  });
  ctx.env = { access_token: 'manual-at', refresh_token: 'manual-rt' };
  await entry(ctx);
  const s = JSON.parse(store.get(AUTH));
  assert.equal(s.access, 'manual-at');
  assert.equal(s.refresh, 'manual-rt');
  assert.equal(notes[0].subtitle, '今日已签到');
});

test('拒绝格式非法的手动令牌', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.env = { access_token: 'bad\nvalue' };
  await entry(ctx);
  assert.match(notes[0].body, /格式无效/);
});

test('通知不包含令牌', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: raw(status({ checkin: { ...status().checkin, done: true } }))
  });
  const at = mkToken('u1', nowSec + 3600);
  ctx.storage.set(AUTH, saved({ access: at }));
  await entry(ctx);
  const t = text(notes);
  assert.ok(!t.includes(at) && !t.includes('rt-1'));
});

test('上限响应省略 amount 时也判为到上限', async () => {
  for (const body of [{ streak: 5, capped: true, cap: 500 }, { amount: null, streak: 5, capped: true, cap: 500 }]) {
    let st = status();
    const { ctx, notes } = makeCtx({
      [STATUS_URL]: () => raw(st),
      [CHECKIN_URL]: () => { st = { ...st, checkin: { ...st.checkin, done: true } }; return raw(body); }
    });
    ctx.storage.set(AUTH, saved());
    await entry(ctx);
    assert.equal(notes[0].subtitle, '已到签到上限');
    assert.ok(!text(notes).includes('签到成功'));
  }
});

test('阶梯字段异常时整行省略且不崩溃', async () => {
  for (const ladder of [undefined, [], [300], ['300', 320], null]) {
    const { ctx, notes } = makeCtx({
      [STATUS_URL]: raw(status({ checkin: { ...status().checkin, done: true, ladder } }))
    });
    ctx.storage.set(AUTH, saved());
    await entry(ctx);
    assert.equal(notes[0].subtitle, '今日已签到');
    assert.ok(!text(notes).includes('签到阶梯'));
  }
});

test('阶梯为非等差时只报首尾', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: raw(status({ checkin: { ...status().checkin, done: true, ladder: [300, 300, 300] } }))
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(text(notes), /签到阶梯：\$300 起，第 3 天 \$300/);
});
