/*
 * 轻享 AI（gogo.aiqingxiang.xyz）每日签到 · Egern 原生脚本
 * 后端自研网关（不是 Sub2API），签到模块在 /api/v1/check-in/*。
 *
 * 与本仓库其他脚本的差异：
 * 1. 签到接口在 /api/v1/check-in/*，属于主站体系，不是站点自建独立页。
 * 2. 统一包络 {code, message, data}，成功 code === 0；失败 code 可能是数字（400）
 *    也可能是字符串（"UNAUTHORIZED" / "INVALID_TOKEN"），因此只认 code === 0。
 * 3. 已签到不是 HTTP 409，而是 200 + already_checked_in === true。
 * 4. 奖励 = base_reward × (100 + (连签天数 - 1) × streak_bonus_percent) / 100，
 *    金额完全由服务端返回，脚本不写死。
 * 5. 签到成功后可能抽中「每日锦鲤」，金额自动入账余额，补签不参与。
 * 6. 补签只补日历与连签，不发当日奖励，且要消耗补签卡或扣余额——因此默认不做，
 *    只有显式传 ACTION=makeup 才执行。
 *
 * 鉴权 token 与主站共用：localStorage.auth_token，即 /api/v1/auth/login 的 access_token。
 * 登录未开启 Turnstile，但脚本仍不自动登录，靠 MITM 捕获主站登录/刷新响应。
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
    log: text => console.log('[GogoAI] ' + text),
    // 通知必须永不抛错：签到已经成功执行，通知失败绝不能让整个运行静默结束。
    // 三级降级：完整 → 去掉 action（openUrl 最易被拒）→ 只留 title+body。失败只记日志。
    notify: (title, subtitle, body, url) => {
      const text = body === undefined || body === null ? '' : String(body);
      const full = { title, subtitle, body: text };
      if (url) full.action = { type: 'openUrl', url };
      const attempts = [full, { title, subtitle, body: text }, { title, body: text || subtitle || '' }];
      for (let i = 0; i < attempts.length; i++) {
        try { ctx.notify(attempts[i]); return true; }
        catch (error) {
          console.log('[GogoAI] 通知第 ' + (i + 1) + ' 级发送失败：'
            + (error && error.message ? error.message : error));
        }
      }
      console.log('[GogoAI] 通知全部失败；结果已写入 storage，可用 status 动作查看。');
      return false;
    },
    http: async (method, url, headers, body) => {
      const options = { headers, timeout: 15000, redirect: 'manual', credentials: 'omit', insecureTls: false };
      // Egern 的 body 支持对象并会自动序列化；这里显式序列化，不依赖隐式行为。
      if (body !== undefined) options.body = typeof body === 'string' ? body : JSON.stringify(body);
      const response = await ctx.http[method.toLowerCase()](url, options);
      return { status: response.status, body: await response.text() };
    }
  };
  const app = createGogo(io);
  if (ctx.request) {
    let raw;
    try {
      if (ctx.response) raw = await ctx.response.text();
      app.capture({ url: ctx.request.url, authorization: ctx.request.headers.get('authorization') || '',
        status: ctx.response ? ctx.response.status : 0, body: ctx.response ? raw : null });
    } catch (_) { console.log('[GogoAI] 登录信息获取失败；原请求继续。'); }
    // 消费过一次 body 流后原样返回，避免破坏原响应。
    if (raw !== undefined) return { body: raw };
    return;
  }
  await app.execute(args);
}

/* 与本仓库其他脚本一致的共享实现。 */
function createGogo(io) {
  const HOST = 'https://gogo.aiqingxiang.xyz';
  const V1 = HOST + '/api/v1';
  const PAGE = HOST + '/check-in';
  const KEY = 'gogo.auth.v1';
  const LOCK = 'gogo.run.lock.v1';
  const LAST = 'gogo.last.v1';
  const ACTIONS = ['checkin', 'status', 'makeup', 'clear'];
  const MAKEUP_METHODS = ['card', 'balance'];

  const ownError = (message, status, reason) => Object.assign(new Error(message), { safe: true, status, reason });
  const read = () => { try { return JSON.parse(io.get(KEY) || '{}'); } catch (_) { return {}; } };
  const write = value => io.set(KEY, JSON.stringify(value));
  const token = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 16384
    && !/[\r\n\x00]/.test(value) ? value.trim().replace(/^Bearer\s+/i, '') : '';
  const number = value => typeof value === 'number' && Number.isFinite(value);
  const money = value => number(value) ? value.toFixed(2).replace(/\.00$/, '') : null;
  const notify = (subtitle, body, keepLast) => {
    const text = body === undefined || body === null ? '' : String(body);
    // 通知可能被系统丢弃或抛错，所以每次运行结果都落盘，status 动作可随时回看。
    // keepLast 为真时不覆盖（status 回放与令牌捕获通知不该冲掉上一次签到记录）。
    if (!keepLast) { try { io.set(LAST, JSON.stringify({ title: subtitle, body: text, at: io.now() })); } catch (_) {} }
    io.notify('轻享 AI', subtitle, text, PAGE);
  };

  // 服务端固定 Asia/Shanghai（公开设置 server_timezone），按 UTC+8 格式化，不依赖 Intl。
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
    for (const ch of access + '\n' + refresh) { a = Math.imul(a ^ ch.charCodeAt(0), 16777619); b = Math.imul(b ^ ch.charCodeAt(0), 33); }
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
    const m = /^https:\/\/gogo\.aiqingxiang\.xyz(?::443)?(\/api\/v1\/[^?#]*)(?:[?#]|$)/.exec(url || '');
    return m ? m[1].slice('/api/v1'.length) : '';
  }

  function capture(event) {
    const endpoint = path(event.url);
    if (!endpoint) return;
    const before = read();
    if (event.body != null && endpoint.startsWith('/auth/') && event.status >= 200 && event.status < 300) {
      let envelope; try { envelope = JSON.parse(event.body); } catch (_) { return; }
      // 主站成功包络固定为 {code:0, message, data}。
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
        notify('登录信息已获取', refresh ? '已保存会话，可手动运行签到；后续会自动刷新登录状态。' : '已获取短期 Token；请等待网页刷新或重新登录，以获取刷新令牌。', true);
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
      notify('已获取临时登录状态', '请重新登录或保持网页打开，等待刷新令牌捕获成功后再运行签到。', true);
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

  // 主站统一包络：成功 code === 0；失败 code 可能是数字（400）也可能是字符串（"UNAUTHORIZED"）。
  // json 为 true 时声明 JSON 内容类型但不带请求体，对齐前端 axios 的默认行为。
  async function requestV1(method, endpoint, state, body, json) {
    const headers = authHeaders(state);
    if (body !== undefined || json) headers['Content-Type'] = 'application/json';
    const { status, data } = await send(method, V1 + endpoint, headers, body);
    if (status < 200 || status >= 300 || !data || data.code !== 0) {
      const detail = data && typeof data.message === 'string' ? data.message : '';
      const message = status === 401 ? '登录状态已失效，请重新登录以获取会话。'
        : (status >= 200 && status < 300 && detail) ? detail
        : detail && status >= 400 && status < 500 ? detail : describe(status);
      throw ownError(message, status, data && data.reason);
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
    return status && typeof status === 'object'
      && typeof status.enabled === 'boolean'
      && typeof status.checked_in_today === 'boolean';
  }
  // 奖励公式：base × (100 + (streak - 1) × percent) / 100，全部取服务端字段，不写死金额。
  function rewardLine(status) {
    const base = status.base_reward, percent = status.streak_bonus_percent;
    if (!number(base) || !number(percent)) return '';
    const streak = number(status.current_streak) ? status.current_streak : 0;
    const next = base * (100 + streak * percent) / 100;
    if (!number(next)) return '';
    return '明日可得：约 $' + money(next)
      + '（基础 $' + money(base) + '，连签第 ' + (streak + 1) + ' 天 +' + money(percent) + '%）';
  }
  function statusLines(status) {
    const lines = [];
    if (number(status.current_streak)) lines.push('连续签到：' + status.current_streak + ' 天'
      + (status.streak_broken === true ? '（已中断，今日从第 1 天重来）' : ''));
    if (number(status.total_check_in_days)) lines.push('累计签到：' + status.total_check_in_days + ' 天');
    if (money(status.total_reward) !== null) lines.push('累计奖励：$' + money(status.total_reward));
    if (money(status.balance) !== null) lines.push('当前余额：$' + money(status.balance));
    if (number(status.makeup_cards)) lines.push('补签卡：' + status.makeup_cards + ' 张');
    const reward = rewardLine(status);
    if (reward && status.checked_in_today !== true) lines.push(reward);
    return lines;
  }

  async function run(settings) {
    settings = settings || {};
    const action = String(settings.action || settings.ACTION || 'checkin').trim().toLowerCase() || 'checkin';
    if (!ACTIONS.includes(action)) {
      throw ownError('action 请填写 ' + ACTIONS.join('、') + '。');
    }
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
      if (!state.access && !state.refresh) throw ownError('尚未获取登录信息，请开启模块后在轻享 AI 网页正常登录一次。');
      let refreshed = false;
      if (!state.access || (state.expiresAt && state.expiresAt <= io.now() + 120000)) {
        if (state.refresh) { state = await refresh(state); refreshed = true; }
        else if (!state.access || state.expiresAt <= io.now()) throw ownError('临时 Token 已到期，请重新登录并获取刷新令牌。');
      }
      const authed = async call => {
        current(state);
        try { const data = await call(state); current(state); return data; }
        catch (error) {
          // 401 明确表示请求未被执行，刷新后重试是安全的。
          // 超时或 5xx 无法确认是否已执行，由调用方决定是否重查状态，不在这里重发。
          if (error.status === 401 && !refreshed && state.refresh) {
            state = await refresh(state); refreshed = true;
            const data = await call(state); current(state); return data;
          }
          throw error;
        }
      };
      const getStatus = () => authed(s => requestV1('GET', '/check-in/status', s));
      // 前端签到是 POST 且不带请求体，这里同样不发 body。
      const claim = () => authed(s => requestV1('POST', '/check-in', s, undefined, true));
      const makeup = (date, method) => authed(s => requestV1('POST', '/check-in/makeup', s, { date, method }));

      let status = await getStatus();
      if (!validStatus(status)) throw ownError('签到状态格式与预期不符，请到网页核对。');

      if (action === 'status') {
        const lines = statusLines(status);
        // 通知可能被系统吞掉或抛错，这里回放上一次运行的落盘结果，便于排查「签到成功但没通知」。
        try {
          const last = JSON.parse(io.get(LAST) || 'null');
          if (last && last.title) {
            lines.push('——');
            lines.push('上次运行：' + (fmtTime(new Date(last.at).toISOString()) || '时间未知') + '｜' + last.title);
            if (last.body) lines.push(String(last.body).split('\n')[0]);
          }
        } catch (_) {}
        notify('状态已获取', lines.join('\n') || '当前会话可以正常访问账户。', true);
        return;
      }
      if (status.enabled !== true) {
        notify('签到功能未开启', '网站当前关闭了签到功能，本次未做任何操作。');
        return;
      }

      if (action === 'makeup') {
        const date = String(settings.date || settings.DATE || settings.MAKEUP_DATE || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          throw ownError('补签需要提供 DATE，格式 YYYY-MM-DD（例如 2026-12-10）。');
        }
        const method = String(settings.method || settings.METHOD || 'card').trim().toLowerCase() || 'card';
        if (!MAKEUP_METHODS.includes(method)) {
          throw ownError('METHOD 请填写 card（补签卡）或 balance（扣余额）。');
        }
        if (method === 'card' && !(number(status.makeup_cards) && status.makeup_cards > 0)) {
          throw ownError('当前没有补签卡；如需用余额补签请设 METHOD=balance（会扣余额）。');
        }
        if (method === 'balance' && !(number(status.makeup_balance_cost) && number(status.balance)
          && status.balance >= status.makeup_balance_cost)) {
          throw ownError('余额不足以补签（需 $' + (money(status.makeup_balance_cost) ?? '—') + '）。');
        }
        const result = await makeup(date, method);
        const lines = ['已补签 ' + ((result && result.date) || date)
          + '（' + (method === 'card' ? '消耗 1 张补签卡' : '扣除 $' + (money(status.makeup_balance_cost) ?? '—')) + '）。',
          '补签只补日历与连签，不发放当日奖励。'];
        try { status = await getStatus(); lines.push(...statusLines(status)); }
        catch (_) { lines.push('状态刷新暂未成功，可到网页查看。'); }
        notify('补签完成', lines.join('\n'));
        return;
      }

      const lines = [];
      let title = '今日已签到';

      if (status.checked_in_today === true) {
        if (money(status.today_reward) !== null) lines.push('今天已领取 $' + money(status.today_reward));
      } else {
        let claimed;
        try { claimed = await claim(); }
        catch (error) {
          // 签到是写操作，失败后只查询状态确认，不重发。
          if (!error.status || error.status >= 500) {
            let confirm;
            try { confirm = await getStatus(); } catch (_) { throw error; }
            if (!validStatus(confirm) || confirm.checked_in_today !== true) throw error;
            status = confirm;
            title = '今日已签到（状态已确认）';
            lines.push('领取请求未成功返回，但服务端确认今天已签到。');
          } else throw error;
        }
        if (claimed) {
          if (claimed.already_checked_in === true) {
            title = '今日已签到';
            lines.push('服务端返回今天已经签过到，未重复发放。');
          } else {
            title = '签到成功';
            const amount = money(claimed.reward_amount);
            lines.push('本次奖励：+$' + (amount ?? '—')
              + (number(status.current_streak) ? '（连续第 ' + (status.current_streak + 1) + ' 天）' : ''));
            const koi = claimed.koi_win;
            if (koi && koi.won === true) {
              lines.push('🐟 锦鲤中奖：+$' + (money(koi.amount) ?? '—')
                + (number(koi.day_seq) && number(koi.quota) ? '（今日名额 ' + koi.day_seq + ' / ' + koi.quota + '）' : '')
                + (koi.payout_pending === true ? '，待入账' : '，已入账余额'));
            }
          }
          // 领取响应不足以单独采信，再查一次服务端状态确认。
          const confirm = await getStatus();
          if (!validStatus(confirm)) throw ownError('签到后状态格式异常，请到网页核对。');
          if (confirm.checked_in_today !== true) throw ownError('领取接口已返回，但签到状态未确认，请到网页核对。');
          status = confirm;
        }
      }

      // 上面每条分支都已拿到刚查过的状态，不再重复请求，省一次往返与一次失败点。
      try { lines.push(...statusLines(status)); }
      catch (_) { lines.push('状态明细解析失败，可到网页查看。'); }
      if (status && status.check_in_date) lines.push('签到日期：' + status.check_in_date);
      if (!state.refresh) lines.push('当前仅有短期 Token，请重新登录获取刷新令牌。');
      notify(title, lines.join('\n') || '网站已确认今日签到。');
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
