// ChatflowsAI 签到脚本测试：覆盖捕获、刷新、签到成功、409 冲突、已签到、401 重试、clear 等分支。
// 全部为本地 mock，不发起真实网络请求，不含真实凭据。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'chatflows.egern.js'), 'utf8');
const tmp = mkdtempSync(join(tmpdir(), 'cf-'));
const modPath = join(tmp, 'mod.mjs');
writeFileSync(modPath, src);
const { default: entry } = await import(pathToFileURL(modPath).href);

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const nowSec = Math.floor(Date.now() / 1000);
const mkToken = (sub, exp) => [b64({ alg: 'HS256' }), b64({ sub, exp }), 'sig'].join('.');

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
    return { status: r.status, text: async () => JSON.stringify(r.body) };
  }
  return { ctx, store, notes, calls };
}

const ok = data => ({ status: 200, body: { code: 0, message: 'success', data } });
const loginBody = (sub = 'u1', access, refresh) => ({
  access_token: access || mkToken(sub, nowSec + 3600),
  refresh_token: refresh || 'rt-1',
  expires_in: 3600,
  user: { id: sub, balance: 12.5 }
});
const saved = (over = {}) => JSON.stringify({
  access: mkToken('u1', nowSec + 3600), refresh: 'rt-1', subject: 'u1',
  expiresAt: Date.now() + 3600000, generation: 'g1', seed: '', ...over
});
const text = notes => notes.map(n => n.subtitle + ' | ' + n.body).join('\n');
const AUTH = 'chatflows.auth.v1';

function captureCtx(body, url = 'https://ai.chatflowsai.com/api/v1/auth/login', auth = '') {
  const { ctx, store, notes } = makeCtx({});
  ctx.request = { url, headers: { get: h => (h === 'authorization' ? auth : null) } };
  if (body !== null) ctx.response = { status: 200, text: async () => JSON.stringify(body) };
  return { ctx, store, notes };
}

test('捕获登录响应并保存令牌', async () => {
  const { ctx, store, notes } = captureCtx({ code: 0, message: 'ok', data: loginBody() });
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
  const { ctx, store } = captureCtx(null, 'https://ai.chatflowsai.com/api/v1/auth/me', 'Bearer ' + at);
  await entry(ctx);
  const s = JSON.parse(store.get(AUTH));
  assert.equal(s.access, at);
  assert.equal(s.refresh, '');
});

test('签到成功并显示奖励、余额与时间', async () => {
  let status = { balance: 12.5, period_key: '2026-12-13', can_checkin: true, checked_in_at: null, next_reset_at: '2026-12-14T04:00:00Z' };
  const { ctx, notes, calls } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': () => ok(status),
    'POST https://ai.chatflowsai.com/api/checkin': () => {
      status = { ...status, can_checkin: false, checked_in_at: '2026-12-13T04:10:00Z', balance: 62.5 };
      return ok({ amount: 50 });
    }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  const t = text(notes);
  assert.equal(notes[0].subtitle, '签到成功');
  assert.match(t, /本次奖励：\+50 额度/);
  assert.match(t, /当前余额：62\.50 额度/);
  assert.match(t, /签到时间：2026-12-13 12:10/);
  assert.match(t, /下次可签：2026-12-14 12:00/);
  assert.ok(calls.every(c => c.auth.startsWith('Bearer ')));
});

test('本轮已签到时不重复领取', async () => {
  const { ctx, notes, calls } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 62.5, period_key: 'p', can_checkin: false, checked_in_at: '2026-12-13T04:10:00Z', next_reset_at: null })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '本轮已签到');
  assert.ok(!calls.some(c => c.method === 'POST'));
});

test('领取返回 409 时以状态查询确认', async () => {
  let n = 0;
  const { ctx, notes } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': () => ok(n++ === 0
      ? { balance: 12.5, period_key: 'p', can_checkin: true, next_reset_at: null }
      : { balance: 62.5, period_key: 'p', can_checkin: false, checked_in_at: null, next_reset_at: null }),
    'POST https://ai.chatflowsai.com/api/checkin': { status: 409, body: { code: 409, message: '本轮已签到' } }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '本轮已签到（状态已确认）');
  assert.ok(!text(notes).includes('本次奖励'));
});

test('领取后状态仍未确认时不谎报成功', async () => {
  const { ctx, notes } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 12.5, period_key: 'p', can_checkin: true, next_reset_at: null }),
    'POST https://ai.chatflowsai.com/api/checkin': ok({ amount: 50 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '运行未完成');
  assert.match(notes[0].body, /未确认/);
});

test('access 过期时自动刷新并轮换 refresh_token', async () => {
  let status = { balance: 12.5, period_key: 'p', can_checkin: true, next_reset_at: null };
  let sentRefresh = null;
  const { ctx, notes, store, calls } = makeCtx({
    'POST https://ai.chatflowsai.com/api/v1/auth/refresh': o => {
      sentRefresh = JSON.parse(o.body).refresh_token;
      return ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-new', expires_in: 3600 });
    },
    'GET https://ai.chatflowsai.com/api/checkin/status': () => ok(status),
    'POST https://ai.chatflowsai.com/api/checkin': () => { status = { ...status, can_checkin: false, balance: 62.5 }; return ok({ amount: 50 }); }
  });
  const stale = mkToken('u1', nowSec - 10);
  ctx.storage.set(AUTH, saved({ access: stale, expiresAt: Date.now() - 10000 }));
  await entry(ctx);
  assert.equal(sentRefresh, 'rt-1');
  assert.equal(notes[0].subtitle, '签到成功');
  assert.equal(JSON.parse(store.get(AUTH)).refresh, 'rt-new');
  assert.ok(calls.filter(c => c.url.includes('/api/checkin')).every(c => c.auth !== 'Bearer ' + stale));
});

test('请求体按 JSON 字符串发送', async () => {
  let raw = null;
  const { ctx } = makeCtx({
    'POST https://ai.chatflowsai.com/api/v1/auth/refresh': o => {
      raw = o.body;
      return ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-2', expires_in: 3600 });
    },
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 1, period_key: 'p', can_checkin: false, next_reset_at: null })
  });
  ctx.storage.set(AUTH, saved({ access: mkToken('u1', nowSec - 10), expiresAt: Date.now() - 10000 }));
  await entry(ctx);
  assert.equal(typeof raw, 'string');
  assert.deepEqual(JSON.parse(raw), { refresh_token: 'rt-1' });
});

test('401 触发一次刷新重试', async () => {
  let first = true;
  const { ctx, notes } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': () => {
      if (first) { first = false; return { status: 401, body: { code: 401, message: '未登录或登录已过期' } }; }
      return ok({ balance: 62.5, period_key: 'p', can_checkin: false, next_reset_at: null });
    },
    'POST https://ai.chatflowsai.com/api/v1/auth/refresh': ok({ access_token: mkToken('u1', nowSec + 3600), refresh_token: 'rt-2', expires_in: 3600 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '本轮已签到');
});

test('refresh 被拒绝时清除失效凭据', async () => {
  const { ctx, notes, store } = makeCtx({
    'POST https://ai.chatflowsai.com/api/v1/auth/refresh': { status: 401, body: { code: 'UNAUTHORIZED', message: 'invalid' } }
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

test('login 动作只验证会话', async () => {
  const { ctx, notes, calls } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 12.5, period_key: 'p', can_checkin: true, next_reset_at: null })
  });
  ctx.storage.set(AUTH, saved());
  ctx.env = { action: 'login' };
  await entry(ctx);
  assert.equal(notes[0].subtitle, '登录状态有效');
  assert.ok(!calls.some(c => c.method === 'POST'));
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
  assert.match(notes[0].body, /checkin、login 或 clear/);
});

test('运行中会话被替换时中止', async () => {
  const { ctx, notes } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': () => {
      ctx.storage.set(AUTH, JSON.stringify({ access: 'other', generation: 'changed' }));
      return ok({ balance: 1, period_key: 'p', can_checkin: false });
    }
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(notes[0].body, /运行中发生变化/);
});

test('并发锁阻止重复运行', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.storage.set('chatflows.run.lock.v1', String(Date.now()));
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.equal(notes[0].subtitle, '已有任务运行中');
});

test('手动令牌导入', async () => {
  const { ctx, notes, store } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 5, period_key: 'p', can_checkin: false, next_reset_at: null })
  });
  ctx.env = { access_token: 'manual-at', refresh_token: 'manual-rt' };
  await entry(ctx);
  const s = JSON.parse(store.get(AUTH));
  assert.equal(s.access, 'manual-at');
  assert.equal(s.refresh, 'manual-rt');
  assert.equal(notes[0].subtitle, '本轮已签到');
});

test('拒绝格式非法的手动令牌', async () => {
  const { ctx, notes } = makeCtx({});
  ctx.env = { access_token: 'bad\nvalue' };
  await entry(ctx);
  assert.match(notes[0].body, /格式无效/);
});

test('签到状态字段缺失时报错', async () => {
  const { ctx, notes } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 1 })
  });
  ctx.storage.set(AUTH, saved());
  await entry(ctx);
  assert.match(notes[0].body, /格式与预期不符/);
});

test('通知不包含令牌', async () => {
  const { ctx, notes } = makeCtx({
    'GET https://ai.chatflowsai.com/api/checkin/status': ok({ balance: 12.5, period_key: 'p', can_checkin: false, next_reset_at: null })
  });
  const at = mkToken('u1', nowSec + 3600);
  ctx.storage.set(AUTH, saved({ access: at }));
  await entry(ctx);
  const t = text(notes);
  assert.ok(!t.includes(at) && !t.includes('rt-1'));
});
