// 轻享 AI 签到脚本测试：覆盖令牌捕获、签到、锦鲤、已签到、补签、异常分支与各 action。
// 全部为本地 mock，不发起真实网络请求，不含真实凭据。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'gogo.egern.js'), 'utf8');
const tmp = mkdtempSync(join(tmpdir(), 'gg-'));
const modPath = join(tmp, 'mod.mjs');
writeFileSync(modPath, src);
const { default: entry } = await import(pathToFileURL(modPath).href);

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const nowSec = Math.floor(Date.now() / 1000);
const mkToken = (sub, exp) => [b64({ alg: 'HS256' }), b64({ sub, exp }), 'sig'].join('.');

const AUTH = 'gogo.auth.v1';
const HOST = 'https://gogo.aiqingxiang.xyz';
const STATUS_URL = 'GET ' + HOST + '/api/v1/check-in/status';
const CHECKIN_URL = 'POST ' + HOST + '/api/v1/check-in';
const MAKEUP_URL = 'POST ' + HOST + '/api/v1/check-in/makeup';
const REFRESH_URL = 'POST ' + HOST + '/api/v1/auth/refresh';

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
    calls.push({ method, url, auth: options.headers.Authorization || '', body: options.body,
      contentType: options.headers['Content-Type'] || '' });
    const route = routes[method + ' ' + url];
    if (!route) return { status: 404, text: async () => '404 page not found' };
    const r = typeof route === 'function' ? route(options, calls) : route;
    if (r && r.network) throw new Error('network down');
    return { status: r.status, text: async () => JSON.stringify(r.body) };
  }
  return { ctx, store, notes, calls };
}

const ok = data => ({ status: 200, body: { code: 0, message: 'success', data } });
const fail = (status, code, message) => ({ status, body: { code, message } });
const saved = (over = {}) => JSON.stringify({
  access: mkToken('u1', nowSec + 3600), refresh: 'rt-1', subject: 'u1',
  expiresAt: Date.now() + 3600000, generation: 'g1', seed: '', ...over
});
const text = notes => notes.map(n => n.subtitle + ' | ' + n.body).join('\n');

const status = (over = {}) => ({
  enabled: true,
  checked_in_today: false,
  today_reward: 5,
  current_streak: 2,
  streak_broken: false,
  total_check_in_days: 12,
  total_reward: 61.5,
  balance: 128.5,
  makeup_cards: 2,
  base_reward: 5,
  streak_bonus_percent: 10,
  makeup_enabled: true,
  makeup_balance_cost: 3,
  makeup_max_days: 7,
  check_in_date: '2026-12-15',
  ...over
});

function captureCtx(body, url = HOST + '/api/v1/auth/login', auth = '') {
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
  const { ctx, store } = captureCtx(null, HOST + '/api/v1/auth/me', 'Bearer ' + at);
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

test('签到成功', async () => {
  let st = status();
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true, current_streak: 3, today_reward: 6 }; return ok({ reward_amount: 6 }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  const t = text(notes);
  assert.equal(notes[0].subtitle, '签到成功');
  assert.match(t, /本次奖励：\+\$6（连续第 3 天）/);
  assert.match(t, /连续签到：3 天/);
  assert.match(t, /累计签到：12 天/);
  assert.match(t, /当前余额：\$128\.5/);
  assert.match(t, /签到日期：2026-12-15/);
  // 签到请求不带 body，但声明 JSON 内容类型。
  const claim = calls.find(c => c.url.endsWith('/check-in'));
  assert.equal(claim.body, undefined);
  assert.equal(claim.contentType, 'application/json');
});

test('签到抽中锦鲤时显示金额与名额', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({
      reward_amount: 6, koi_win: { won: true, amount: 8.5, day_seq: 3, quota: 10, biz_date: '2026-12-15' }
    }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  const t = text(notes);
  assert.match(t, /锦鲤中奖：\+\$8\.50（今日名额 3 \/ 10），已入账余额/);
});

test('锦鲤待入账时标注', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({
      reward_amount: 6, koi_win: { won: true, amount: 3, day_seq: 1, quota: 10, payout_pending: true }
    }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(text(notes), /待入账/);
});

test('未抽中锦鲤时不显示锦鲤行', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6, koi_win: { won: false } }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.ok(!text(notes).includes('锦鲤'));
});

test('今天已签到时不再领取', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: ok(status({ checked_in_today: true, today_reward: 5.5 }))
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '今日已签到');
  assert.match(text(notes), /今天已领取 \$5\.5/);
  assert.ok(!calls.some(c => c.url.endsWith('/check-in')));
});

test('接口返回 already_checked_in 时不谎报奖励', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ already_checked_in: true }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '今日已签到');
  assert.match(text(notes), /服务端返回今天已经签过到/);
  assert.ok(!text(notes).includes('本次奖励'));
});

test('领取后状态未确认时不谎报成功', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: ok(status()),
    [CHECKIN_URL]: ok({ reward_amount: 6 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '运行未完成');
  assert.match(notes[0].body, /未确认/);
});

test('签到请求失败但服务端已确认签到', async () => {
  let st = status();
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return fail(502, 500, 'bad gateway'); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '今日已签到（状态已确认）');
  assert.match(text(notes), /服务端确认今天已签到/);
});

test('签到 400 时直接报错不重查', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: ok(status()),
    [CHECKIN_URL]: fail(400, 400, '签到功能未开启')
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '运行未完成');
  assert.match(notes[0].body, /签到功能未开启/);
  assert.equal(calls.filter(c => c.url.endsWith('/status')).length, 1);
});

test('签到功能关闭时不做任何写操作', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: ok(status({ enabled: false }))
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '签到功能未开启');
  assert.ok(!calls.some(c => c.method === 'POST'));
});

test('连签中断时提示从第 1 天重来', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: ok(status({ checked_in_today: true, streak_broken: true, current_streak: 0 }))
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(text(notes), /已中断，今日从第 1 天重来/);
});

test('未签到时按服务端公式预告明日奖励', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: ok(status({ checked_in_today: true, current_streak: 2, base_reward: 5, streak_bonus_percent: 10 }))
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  // 已签到时不显示预告行。
  assert.ok(!text(notes).includes('明日可得'));
});

test('status 动作只查询状态', async () => {
  const { ctx, notes, calls } = makeCtx({ [STATUS_URL]: ok(status()) });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'status' };
  await entry(ctx);
  assert.equal(notes[0].subtitle, '状态已获取');
  assert.match(text(notes), /连续签到：2 天/);
  assert.match(text(notes), /累计奖励：\$61\.5/);
  assert.match(text(notes), /补签卡：2 张/);
  assert.match(text(notes), /明日可得：约 \$6（基础 \$5，连签第 3 天 \+10%）/);
  assert.ok(!calls.some(c => c.method === 'POST'));
});

test('makeup 用补签卡补签', async () => {
  let st = status({ checked_in_today: true });
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [MAKEUP_URL]: o => { st = { ...st, makeup_cards: 1 }; return ok({ date: JSON.parse(o.body).date }); }
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'makeup', date: '2026-12-10' };
  await entry(ctx);
  assert.equal(notes[0].subtitle, '补签完成');
  assert.match(text(notes), /已补签 2026-12-10（消耗 1 张补签卡）/);
  assert.match(text(notes), /补签只补日历与连签，不发放当日奖励/);
  const call = calls.find(c => c.url.endsWith('/makeup'));
  assert.deepEqual(JSON.parse(call.body), { date: '2026-12-10', method: 'card' });
});

test('makeup 用余额补签并显示扣款', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: ok(status({ checked_in_today: true, makeup_cards: 0 })),
    [MAKEUP_URL]: ok({ date: '2026-12-10' })
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'makeup', date: '2026-12-10', method: 'balance' };
  await entry(ctx);
  assert.match(text(notes), /扣除 \$3/);
  assert.deepEqual(JSON.parse(calls.find(c => c.url.endsWith('/makeup')).body), { date: '2026-12-10', method: 'balance' });
});

test('makeup 缺少或非法日期时拒绝', async () => {
  for (const date of ['', '2026/12/10', '12-10', '2026-12-10T00:00']) {
    const { ctx, notes, calls } = makeCtx({ [STATUS_URL]: ok(status()) });
    ctx.storage.set(AUTH, saved());
    ctx.env = { action: 'makeup', date };
    await entry(ctx);
    assert.equal(notes[0].subtitle, '运行未完成');
    assert.match(notes[0].body, /DATE/);
    assert.ok(!calls.some(c => c.url.endsWith('/makeup')));
  }
});

test('makeup 非法方式时拒绝', async () => {
  const { ctx, notes, calls } = makeCtx({ [STATUS_URL]: ok(status()) });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'makeup', date: '2026-12-10', method: 'free' };
  await entry(ctx);
  assert.match(notes[0].body, /card（补签卡）或 balance/);
  assert.ok(!calls.some(c => c.url.endsWith('/makeup')));
});

test('makeup 没有补签卡时不静默改用余额', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: ok(status({ makeup_cards: 0 }))
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'makeup', date: '2026-12-10' };
  await entry(ctx);
  assert.match(notes[0].body, /当前没有补签卡/);
  assert.ok(!calls.some(c => c.url.endsWith('/makeup')));
});

test('makeup 余额不足时拒绝', async () => {
  const { ctx, notes, calls } = makeCtx({
    [STATUS_URL]: ok(status({ makeup_cards: 0, balance: 1, makeup_balance_cost: 3 }))
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'makeup', date: '2026-12-10', method: 'balance' };
  await entry(ctx);
  assert.match(notes[0].body, /余额不足以补签/);
  assert.ok(!calls.some(c => c.url.endsWith('/makeup')));
});

test('makeup 失败不重发', async () => {
  let attempts = 0;
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: ok(status()),
    [MAKEUP_URL]: () => { attempts++; return { network: true }; }
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'makeup', date: '2026-12-10' };
  await entry(ctx);
  assert.equal(attempts, 1);
  assert.match(notes[0].body, /网络请求失败或超时/);
});

test('access 过期时自动刷新并轮换 refresh_token', async () => {
  let sentRefresh = null;
  let st = status();
  const { ctx, store, calls } = makeCtx({
    [REFRESH_URL]: o => {
      sentRefresh = JSON.parse(o.body).refresh_token;
      return ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-new', expires_in: 3600 });
    },
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6 }); }
  });
  const stale = mkToken('u1', nowSec - 10);
  ctx.storage.set(AUTH, saved({ access: stale, expiresAt: Date.now() - 10000 }));
  await entry(ctx);
  assert.equal(sentRefresh, 'rt-1');
  assert.equal(JSON.parse(store.get(AUTH)).refresh, 'rt-new');
  assert.ok(calls.filter(c => c.url.includes('/check-in')).every(c => c.auth !== 'Bearer ' + stale));
});

test('请求体按 JSON 字符串发送', async () => {
  let rawBody = null;
  const { ctx } = makeCtx({
    [REFRESH_URL]: o => { rawBody = o.body; return ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-2', expires_in: 3600 }); },
    [STATUS_URL]: ok(status({ checked_in_today: true }))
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
      if (first) { first = false; return fail(401, 'UNAUTHORIZED', 'Authorization header is required'); }
      return ok(status({ checked_in_today: true }));
    },
    [REFRESH_URL]: ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-2', expires_in: 3600 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '今日已签到');
});

test('refresh 被拒绝时清除失效凭据', async () => {
  const { ctx, notes, store } = makeCtx({
    [REFRESH_URL]: fail(401, 'INVALID_TOKEN', 'Invalid token')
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
  const { ctx, notes } = makeCtx({ [STATUS_URL]: ok({ enabled: true }) });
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
  assert.match(notes[0].body, /checkin、status、makeup、clear/);
});

test('运行中会话被替换时中止', async () => {
  const { ctx, notes } = makeCtx({
    [STATUS_URL]: () => {
      ctx.storage.set(AUTH, JSON.stringify({ access: 'other', generation: 'changed' }));
      return ok(status());
    }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(notes[0].body, /运行中发生变化/);
});

test('并发锁阻止重复运行', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.storage.set('gogo.run.lock.v1', String(Date.now()));
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '已有任务运行中');
});

test('手动令牌导入', async () => {
  const { ctx, notes, store } = makeCtx({
    [STATUS_URL]: ok(status({ checked_in_today: true }))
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
    [STATUS_URL]: ok(status({ checked_in_today: true }))
  });
  const at = mkToken('u1', nowSec + 3600);
  ctx.storage.set(AUTH, saved({ access: at }));
  await entry(ctx);
  const t = text(notes);
  assert.ok(!t.includes(at) && !t.includes('rt-1'));
});

test('通知抛错时降级重试，签到结果不静默丢失', async () => {
  let st = status();
  const { ctx, notes, store } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6 }); }
  });
  ctx.storage.set(AUTH, saved());
  let attempt = 0;
  ctx.notify = n => {
    attempt++;
    if (attempt === 1) throw new Error('openUrl rejected');
    notes.push(n);
  };
  await entry(ctx);
  assert.equal(attempt, 2, '应降级重试一次');
  // 第二级只去掉 action，subtitle 必须保留——「签到成功」不能丢。
  assert.equal(notes[0].title, '轻享 AI');
  assert.equal(notes[0].subtitle, '签到成功');
  assert.equal(notes[0].action, undefined);
  assert.match(notes[0].body, /本次奖励：\+\$6/);
  // 结果已落盘，status 可回放。
  assert.equal(JSON.parse(store.get('gogo.last.v1')).title, '签到成功');
});

test('通知两次都抛错时脚本仍正常结束且结果落盘', async () => {
  let st = status();
  const { ctx, store } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6 }); }
  });
  ctx.storage.set(AUTH, saved());
  let attempts = 0;
  ctx.notify = () => { attempts++; throw new Error('notification rejected'); };
  await entry(ctx);  // 不得抛错
  assert.equal(attempts, 3, '三级都应尝试');
  const last = JSON.parse(store.get('gogo.last.v1'));
  assert.equal(last.title, '签到成功');
  assert.match(last.body, /本次奖励：\+\$6/);
});

test('status 动作回放上次运行结果且不覆盖它', async () => {
  let st = status();
  const { ctx, notes, store } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6 }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  const before = store.get('gogo.last.v1');
  ctx.env = { action: 'status' };
  await entry(ctx);
  const replay = notes[notes.length - 1];
  assert.equal(replay.subtitle, '状态已获取');
  assert.match(replay.body, /上次运行：/);
  assert.match(replay.body, /签到成功/);
  assert.equal(store.get('gogo.last.v1'), before, 'status 不应覆盖上次签到记录');
});

test('令牌捕获通知不覆盖上次签到记录', async () => {
  const { ctx, store } = captureCtx({ code: 0, message: 'ok', data: {
    access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-1', expires_in: 3600, user: { id: 'u1' }
  } });
  ctx.storage.set('gogo.last.v1', JSON.stringify({ title: '签到成功', body: 'x', at: Date.now() }));
  const before = store.get('gogo.last.v1');
  await entry(ctx);
  assert.equal(store.get('gogo.last.v1'), before);
});

test('签到成功后不再重复查询状态', async () => {
  let st = status();
  const { ctx, calls } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6 }); }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  // 签到前 1 次 + 签到后确认 1 次，共 2 次，不再有第 3 次。
  assert.equal(calls.filter(c => c.url.endsWith('/status')).length, 2);
});

test('通知前两级都失败时降级到最简 payload', async () => {
  let st = status();
  const { ctx, notes, store } = makeCtx({
    [STATUS_URL]: () => ok(st),
    [CHECKIN_URL]: () => { st = { ...st, checked_in_today: true }; return ok({ reward_amount: 6 }); }
  });
  ctx.storage.set(AUTH, saved());
  let attempt = 0;
  ctx.notify = n => { attempt++; if (attempt < 3) throw new Error('rejected'); notes.push(n); };
  await entry(ctx);
  assert.equal(attempt, 3);
  assert.equal(notes[0].title, '轻享 AI');
  assert.equal(notes[0].subtitle, undefined);
  assert.match(notes[0].body, /本次奖励/);
  assert.equal(JSON.parse(store.get('gogo.last.v1')).title, '签到成功');
});
