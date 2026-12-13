/*
 * ChatflowsAI 每日签到 · Egern 原生脚本
 * 基于 https://github.com/ZHT0711/xingchi-api-loon-egern 的星驰脚本改写（原仓库已归档）。
 *
 * 目标站点 https://ai.chatflowsai.com 是 Sub2API 后端（version 0.2.18），
 * 但「每日签到」是站点自建的独立页面 /checkin/，走 /api/checkin/*，
 * 不在 Sub2API 的 /api/v1 体系内。因此不能只替换域名，需要两套接口根。
 *
 * 鉴权 token 与主站共用：localStorage 的 auth_token，即 /api/v1/auth/login 返回的 access_token。
 * Token 只能通过抓取主站登录/刷新响应获得，签到页本身不产生新令牌。
 *
 * Native API: https://egernapp.com/zh-CN/docs/javascript-api
 * Token 只存 Egern storage，不要随文件发布。
 */
export default async function(ctx) {
  const args = ctx.env || {};
  const io = {
    get: key => ctx.storage.get(key),
    set: (key, value) => ctx.storage.set(key, value),
    now: () => Date.now(),
    debug: args.DEBUG === 'true',
    log: text => console.log('[ChatflowsAI] ' + text),
    notify: (title, subtitle, body, url) => ctx.notify({ title, subtitle, body, action: { type: 'openUrl', url } }),
    http: async (method, url, headers, body) => {
      const options = { headers, timeout: 15000, redirect: 'manual', credentials: 'omit', insecureTls: false };
      // Egern 的 body 必须是字符串；对象请求体在此显式序列化。
      if (body !== undefined) options.body = typeof body === 'string' ? body : JSON.stringify(body);
      const response = await ctx.http[method.toLowerCase()](url, options);
      return { status: response.status, body: await response.text() };
    }
  };
  const app = createChatflows(io);
  if (ctx.request) {
    let raw;
    try {
      if (ctx.response) raw = await ctx.response.text();
      app.capture({ url: ctx.request.url, authorization: ctx.request.headers.get('authorization') || '',
        status: ctx.response ? ctx.response.status : 0, body: ctx.response ? raw : null });
    } catch (_) { console.log('[ChatflowsAI] 登录信息获取失败；原请求继续。'); }
    // 消费过一次 body 流后原样返回，避免破坏原响应。
    if (raw !== undefined) return { body: raw };
    return;
  }
  await app.execute(args);
}

/* 与参考脚本一致的共享实现，嵌入在单个移动端脚本内。 */
function createChatflows(io) {
  const HOST = 'https://ai.chatflowsai.com';
  const V1 = HOST + '/api/v1';      // Sub2API：登录、刷新、账户
  const CHECKIN = HOST + '/api';    // 站点自建：签到状态与领取
  const PAGE = HOST + '/checkin/';
  const KEY = 'chatflows.auth.v1';
  const LOCK = 'chatflows.run.lock.v1';

  const ownError = (message, status, reason) => Object.assign(new Error(message), { safe: true, status, reason });
  const read = () => { try { return JSON.parse(io.get(KEY) || '{}'); } catch (_) { return {}; } };
  const write = value => io.set(KEY, JSON.stringify(value));
  const token = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 16384
    && !/[\r\n\x00]/.test(value) ? value.trim().replace(/^Bearer\s+/i, '') : '';
  const number = value => typeof value === 'number' && Number.isFinite(value);
  const amount = value => number(value) ? value.toFixed(2) : null;
  const notify = (subtitle, body) => io.notify('ChatflowsAI', subtitle, body, PAGE);

  // 服务端固定 Asia/Shanghai（公开设置 server_timezone），这里统一按 UTC+8 格式化，不依赖 Intl。
  function fmtTime(iso) {
    if (!iso) return '';
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return '';
    const d = new Date(at + 8 * 3600 * 1000);
    const p = n => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
      + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  function jwt(value) {
    try {
      const part = value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      let bits = 0, acc = 0, out = '';
      for (const ch of part.replace(/=+$/, '')) {
        const x = alphabet.indexOf(ch); if (x < 0) return {};
        acc = (acc << 6) | x; bits += 6;
        if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 255); }
      }
      const data = JSON.parse(out);
      return { subject: String(data.sub || data.user_id || ''), expiresAt: number(data.exp) ? data.exp * 1000 : 0 };
    } catch (_) { return {}; }
  }
  function stamp() { return String(io.now()) + '.' + Math.random().toString(36).slice(2); }
  function seedID(access, refresh) {
    // 只用于识别手动设置是否变化，不是鉴权哈希。
    let a = 2166136261, b = 5381;
    for (const ch of access + '\n' + refresh) { a = Math.imul(a ^ ch.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ ch.charCodeAt(0); }
    return (a >>> 0).toString(16) + ':' + (b >>> 0).toString(16);
  }
  function authState(access, refresh, expiresIn, userID, previous) {
    const parsed = jwt(access);
    return {
      access, refresh, subject: parsed.subject || (userID ? String(userID) : ''),
      expiresAt: number(expiresIn) && expiresIn > 0 ? io.now() + expiresIn * 1000 : parsed.expiresAt || 0,
      generation: stamp(), seed: previous.seed || '', updatedAt: io.now()
    };
  }
  function path(url) {
    const m = /^https:\/\/ai\.chatflowsai\.com(?::443)?(\/api\/v1\/[^?#]*)(?:[?#]|$)/.exec(url || '');
    return m ? m[1].slice('/api/v1'.length) : '';
  }

  function capture(event) {
    const endpoint = path(event.url);
    if (!endpoint) return;
    const before = read();
    if (event.body != null && endpoint.startsWith('/auth/') && event.status >= 200 && event.status < 300) {
      let envelope; try { envelope = JSON.parse(event.body); } catch (_) { return; }
      // /api/v1 成功包络固定为 {code:0, message, data}。
      if (!envelope || envelope.code !== 0 || !envelope.data) return;
      const data = envelope.data;
      if (data.requires_2fa === true) return;
      const access = token(data.access_token), refresh = token(data.refresh_token);
      if (!access) return;
      // 只接受真正的令牌响应，绝不保存密码或验证码。
      const next = authState(access, refresh, data.expires_in, data.user && data.user.id, before);
      if (endpoint === '/auth/refresh' && before.subject && next.subject && before.subject !== next.subject) return;
      write(next);
      if (!before.refresh || before.subject !== next.subject) {
        notify('登录信息已获取', refresh ? '已保存会话，可手动运行签到；后续会自动刷新登录状态。' : '已获取短期 Token；请等待网页刷新或重新登录，以获取刷新令牌。');
      }
      return;
    }
    if (endpoint !== '/auth/me' || event.body != null) return;
    const access = token(event.authorization);
    if (!access || !/^Bearer\s+/i.test(event.authorization || '')) return;
    const parsed = jwt(access);
    if (parsed.expiresAt && parsed.expiresAt <= io.now()) return;
    if (before.access === access) return;
    const sameAccount = !!before.subject && before.subject === parsed.subject;
    // 请求头捕获只是兜底，保留该账号已知的 refresh 组合。
    if (before.refresh && (sameAccount || !parsed.subject)) return;
    if (!before.refresh && sameAccount && before.expiresAt > (parsed.expiresAt || 0)) return;
    write(authState(access, '', null, null, before));
    if (!before.access || (before.subject && before.subject !== parsed.subject)) {
      notify('已获取临时登录状态', '请重新登录或保持网页打开，等待刷新令牌捕获成功后再运行签到。');
    }
  }

  function authHeaders(state) {
    const headers = { Accept: 'application/json', 'Accept-Language': 'zh' };
    if (state && state.access) headers.Authorization = 'Bearer ' + state.access;
    return headers;
  }
  function describe(status) {
    if (status === 401) return '登录状态已失效，请重新登录以获取会话。';
    if (status === 403) return '网站拒绝请求，请在网页完成验证后重新获取会话。';
    if (status === 429) return '请求过于频繁，请稍后重试。';
    if (status >= 300 && status < 400) return '网站返回重定向，已停止请求；请到网页检查。';
    return '接口返回异常（HTTP ' + status + '）；请到网页核对。';
  }
  async function send(method, url, headers, body) {
    if (io.debug) io.log(method + ' ' + url.split('?')[0]);
    let response;
    try { response = await io.http(method, url, headers, body); }
    catch (_) { throw ownError('网络请求失败或超时；请稍后重试。'); }
    let data;
    try { data = JSON.parse(response.body); }
    catch (_) { throw ownError('网站返回非 JSON 响应；请在网页检查访问验证。', response.status); }
    return { status: response.status, data };
  }

  // Sub2API /api/v1：成功 code===0；失败 code 可能是数字也可能是字符串（如 "UNAUTHORIZED"）。
  async function requestV1(method, endpoint, state, body) {
    const headers = authHeaders(state);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const { status, data } = await send(method, V1 + endpoint, headers, body);
    if (status < 200 || status >= 300 || !data || data.code !== 0) {
      throw ownError(describe(status), status, data && data.reason);
    }
    return data.data;
  }

  // 站点自建 /api/checkin：成功 code===0；未登录 401；本轮已签到 409。
  async function requestCheckin(method, endpoint, state) {
    const headers = authHeaders(state);
    headers['Content-Type'] = 'application/json';
    headers.Origin = HOST;
    headers.Referer = PAGE;
    const { status, data } = await send(method, CHECKIN + endpoint, headers, undefined);
    if (status === 409 || (data && data.code === 409)) {
      throw ownError(data && data.message ? data.message : '本轮已签到', 409, 'CHECKIN_CONFLICT');
    }
    if (status < 200 || status >= 300 || !data || data.code !== 0) {
      throw ownError(describe(status), status, data && data.code);
    }
    return data.data;
  }

  function current(state) {
    const saved = read();
    if (saved.generation !== state.generation) {
      throw ownError('登录信息在运行中发生变化，请重新运行签到。');
    }
  }
  async function refresh(state) {
    current(state);
    if (!state.refresh) throw ownError('缺少刷新令牌，请重新登录并等待“登录信息已获取”通知。');
    let data;
    try { data = await requestV1('POST', '/auth/refresh', null, { refresh_token: state.refresh }); }
    catch (error) {
      // 瞬时网络失败时不覆盖较新的捕获，也不擦除凭据。
      if ((error.status === 400 || error.status === 401) && read().generation === state.generation) {
        write({ seed: state.seed || '', generation: stamp() });
        throw ownError('刷新令牌已失效，请重新登录获取新会话。');
      }
      throw error;
    }
    current(state);
    const access = token(data && data.access_token), nextRefresh = token(data && data.refresh_token);
    if (!access || !nextRefresh) throw ownError('刷新响应缺少令牌；请在网页重新登录。');
    const next = authState(access, nextRefresh, data.expires_in, null, state);
    if (state.subject && next.subject && state.subject !== next.subject) throw ownError('刷新响应账号不匹配，已停止签到。');
    write(next);
    return next;
  }
  function importSettings(settings) {
    for (const name of ['access_token', 'ACCESS_TOKEN', 'refresh_token', 'REFRESH_TOKEN']) {
      if (settings[name] && !token(settings[name])) throw ownError('手动令牌格式无效，请检查输入内容。');
    }
    const access = token(settings.access_token || settings.ACCESS_TOKEN);
    const refreshToken = token(settings.refresh_token || settings.REFRESH_TOKEN);
    const saved = read();
    if (!access && !refreshToken) return saved;
    const seed = seedID(access, refreshToken);
    if (saved.seed === seed) return saved; // 后续运行保留已轮换的 refresh token。
    const state = authState(access, refreshToken, null, null, { seed });
    write(state); return state;
  }

  function validStatus(status) {
    return status && typeof status === 'object' && typeof status.can_checkin === 'boolean';
  }
  function statusLines(status) {
    const lines = [];
    if (amount(status.balance) !== null) lines.push('当前余额：' + amount(status.balance) + ' 额度');
    if (status.period_key) lines.push('本轮周期：' + status.period_key);
    const at = fmtTime(status.checked_in_at);
    if (at) lines.push('签到时间：' + at);
    const next = fmtTime(status.next_reset_at);
    if (next) lines.push('下次可签：' + next);
    return lines;
  }

  async function run(settings) {
    settings = settings || {};
    const action = String(settings.action || settings.ACTION || 'checkin').trim().toLowerCase() || 'checkin';
    if (!['checkin', 'login', 'clear'].includes(action)) throw ownError('action 请填写 checkin、login 或 clear。');
    if (action === 'clear') {
      // 保留设置指纹，避免未变化的手动令牌被静默恢复。
      const state = read();
      const access = token(settings.access_token || settings.ACCESS_TOKEN);
      const refreshToken = token(settings.refresh_token || settings.REFRESH_TOKEN);
      const seed = access || refreshToken ? seedID(access, refreshToken) : state.seed || '';
      write({ seed, generation: stamp() });
      notify('本地会话已清除', '继续使用时请重新捕获登录，或填写一组新的手动令牌。');
      return;
    }
    const lock = Number(io.get(LOCK) || '0');
    if (lock > io.now() - 180000 && lock <= io.now()) { notify('已有任务运行中', '请等待当前任务完成。'); return; }
    const lockValue = String(io.now()); io.set(LOCK, lockValue);
    try {
      let state = importSettings(settings);
      if (!state.access && !state.refresh) throw ownError('尚未获取登录信息，请开启模块后在 ChatflowsAI 网页正常登录一次。');
      let refreshed = false;
      if (!state.access || (state.expiresAt && state.expiresAt <= io.now() + 120000)) {
        if (state.refresh) { state = await refresh(state); refreshed = true; }
        else if (!state.access || state.expiresAt <= io.now()) throw ownError('临时 Token 已到期，请重新登录并获取刷新令牌。');
      }
      const authed = async call => {
        current(state);
        try { const data = await call(state); current(state); return data; }
        catch (error) {
          if (error.status === 401 && !refreshed && state.refresh) {
            state = await refresh(state); refreshed = true;
            const data = await call(state); current(state); return data;
          }
          throw error;
        }
      };
      const getStatus = () => authed(s => requestCheckin('GET', '/checkin/status', s));
      const claim = () => authed(s => requestCheckin('POST', '/checkin', s));

      if (action === 'login') {
        const status = await getStatus();
        if (!validStatus(status)) throw ownError('签到状态响应缺少字段，请到网页核对。');
        notify('登录状态有效', statusLines(status).join('\n') || '当前会话可以正常访问账户。');
        return;
      }

      let status = await getStatus();
      if (!validStatus(status)) throw ownError('签到状态格式与预期不符，请到网页核对。');
      let title = '本轮已签到', reward = null;
      if (status.can_checkin) {
        try {
          const claimed = await claim();
          reward = claimed && number(claimed.amount) ? claimed.amount : null;
          // 领取响应不足以单独采信，再查一次服务端状态确认。
          status = await getStatus();
          if (!validStatus(status) || status.can_checkin !== false) {
            throw ownError('领取接口已返回，但签到状态未确认，请到网页核对。');
          }
          title = '签到成功';
        } catch (error) {
          if (error.reason === 'CHECKIN_CONFLICT') {
            status = await getStatus();
            if (!validStatus(status) || status.can_checkin !== false) throw error;
            title = '本轮已签到（状态已确认）';
          } else if (!error.status || error.status >= 500) {
            // 超时或服务端错误时以状态查询为准，避免把未确认结果当成成功。
            current(state);
            try { status = await getStatus(); } catch (_) { throw error; }
            if (!validStatus(status) || status.can_checkin !== false) throw error;
            title = '本轮已签到（状态已确认）';
          } else throw error;
        }
      }

      const lines = [];
      if (reward !== null) lines.push('本次奖励：+' + reward + ' 额度');
      lines.push(...statusLines(status));
      if (!state.refresh) lines.push('当前仅有短期 Token，请重新登录获取刷新令牌。');
      notify(title, lines.join('\n') || '网站已确认本轮签到。');
    } finally {
      if (io.get(LOCK) === lockValue) io.set(LOCK, '');
    }
  }
  async function execute(settings) {
    try { await run(settings); }
    catch (error) { notify('运行未完成', error && error.safe ? error.message : '脚本运行异常，请检查配置后重试。'); }
  }
  return { capture, execute };
}
