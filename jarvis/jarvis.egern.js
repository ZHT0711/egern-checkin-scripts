/*
 * 贾维斯公益站 JarvisAI 每日签到 + 补给箱 · Egern 原生脚本
 * 站点 https://jarvisai.to ，后端 Sub2API 0.2.29。
 *
 * 与本仓库其他脚本的差异：
 * 1. 签到页 /perks/ 是站点自建独立页，接口在 /perks/api/*，不在 Sub2API 的 /api/v1 内。
 * 2. /perks/api 的成功响应是裸对象，没有 {code, message, data} 包络；错误体是 {error: "..."}。
 * 3. 签到金额随连签递增：checkin.ladder 是 7 天档位，当前为 $300 起、每天 +$20、第 7 天 $420 封顶
 *    （以服务端返回的 ladder 为准，脚本不写死金额）；断签从第 1 档重来。签到额度有累计上限 cap，
 *    到上限后当天不加额度但连签照算。
 * 4. 补给箱三档（Mark I/II/III），当天消费满门槛解锁，boxes[tier] 是可用箱数，结果随机。
 *
 * 鉴权 token 与主站共用：localStorage.auth_token，即 /api/v1/auth/login 的 access_token。
 * 登录开启 Turnstile 验证码，脚本不自动登录，只能靠 MITM 捕获主站登录/刷新响应。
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
    log: text => console.log('[JarvisAI] ' + text),
    notify: (title, subtitle, body, url) => ctx.notify({ title, subtitle, body, action: { type: 'openUrl', url } }),
    http: async (method, url, headers, body) => {
      const options = { headers, timeout: 15000, redirect: 'manual', credentials: 'omit', insecureTls: false };
      // Egern 的 body 支持对象并会自动序列化；这里显式序列化，不依赖隐式行为。
      if (body !== undefined) options.body = typeof body === 'string' ? body : JSON.stringify(body);
      const response = await ctx.http[method.toLowerCase()](url, options);
      return { status: response.status, body: await response.text() };
    }
  };
  const app = createJarvis(io);
  if (ctx.request) {
    let raw;
    try {
      if (ctx.response) raw = await ctx.response.text();
      app.capture({ url: ctx.request.url, authorization: ctx.request.headers.get('authorization') || '',
        status: ctx.response ? ctx.response.status : 0, body: ctx.response ? raw : null });
    } catch (_) { console.log('[JarvisAI] 登录信息获取失败；原请求继续。'); }
    // 消费过一次 body 流后原样返回，避免破坏原响应。
    if (raw !== undefined) return { body: raw };
    return;
  }
  await app.execute(args);
}

/* 与本仓库其他脚本一致的共享实现。 */
function createJarvis(io) {
  const HOST = 'https://jarvisai.to';
  const V1 = HOST + '/api/v1';        // Sub2API：登录、刷新、账户
  const PERKS = HOST + '/perks/api';  // 站点自建：状态、签到、开箱
  const PAGE = HOST + '/perks/';
  const KEY = 'jarvis.auth.v1';
  const LOCK = 'jarvis.run.lock.v1';
  const TIER_NAME = { 1: 'Mark I', 2: 'Mark II', 3: 'Mark III' };
  const RARITY_NAME = { normal: '普通', rare: '稀有', legend: '传说' };
  const TIERS = [1, 2, 3];
  const MAX_OPENS_PER_TIER = 20;

  const ownError = (message, status, reason) => Object.assign(new Error(message), { safe: true, status, reason });
  const read = () => { try { return JSON.parse(io.get(KEY) || '{}'); } catch (_) { return {}; } };
  const write = value => io.set(KEY, JSON.stringify(value));
  const token = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 16384
    && !/[\r\n\x00]/.test(value) ? value.trim().replace(/^Bearer\s+/i, '') : '';
  const number = value => typeof value === 'number' && Number.isFinite(value);
  const money = value => number(value) ? value.toFixed(2).replace(/\.00$/, '') : null;
  const notify = (subtitle, body) => io.notify('JarvisAI', subtitle, body, PAGE);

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
  // checkin.today / checkin.month 用紧凑的 YYYYMMDD。
  function fmtDay(compact) {
    return typeof compact === 'string' && /^\d{8}$/.test(compact)
      ? compact.slice(0, 4) + '-' + compact.slice(4, 6) + '-' + compact.slice(6, 8) : '';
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
    const m = /^https:\/\/jarvisai\.to(?::443)?(\/api\/v1\/[^?#]*)(?:[?#]|$)/.exec(url || '');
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

  // 站点自建 /perks/api：成功是裸对象；失败是 {error: "..."}。
  async function requestPerks(method, endpoint, state) {
    const headers = authHeaders(state);
    headers['Content-Type'] = 'application/json';
    headers.Origin = HOST;
    headers.Referer = PAGE;
    const { status, data } = await send(method, PERKS + endpoint, headers, undefined);
    if (status < 200 || status >= 300) {
      const detail = data && typeof data.error === 'string' ? data.error : '';
      const message = status === 401 ? '登录状态已失效，请重新登录以获取会话。'
        : detail || describe(status);
      throw ownError(message, status, detail);
    }
    if (!data || typeof data !== 'object') throw ownError('签到接口返回格式异常，请到网页核对。', status);
    return data;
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
      && status.user && typeof status.user === 'object'
      && status.checkin && typeof status.checkin === 'object'
      && typeof status.checkin.done === 'boolean';
  }
  function boxCount(status, tier) {
    const boxes = status && status.boxes;
    const n = boxes && number(boxes[tier]) ? boxes[tier] : 0;
    return n > 0 ? Math.floor(n) : 0;
  }
  function statusLines(status) {
    const lines = [];
    const c = status.checkin;
    if (number(c.streak)) lines.push('连续签到：' + c.streak + ' 天');
    if (money(c.tomorrow) !== null) lines.push('明天可领：$' + money(c.tomorrow));
    const ladder = ladderLine(c.ladder);
    if (ladder) lines.push(ladder);
    if (money(status.spend) !== null) lines.push('今日消费：$' + money(status.spend));
    const a = status.astra;
    if (a && money(a.left) !== null && money(a.cap) !== null) lines.push('Astra 额度：$' + money(a.left) + ' / $' + money(a.cap));
    return lines;
  }
  // 阶梯金额完全以服务端返回为准，不写死；结构异常时整行省略。
  function ladderLine(ladder) {
    if (!Array.isArray(ladder) || ladder.length < 2 || !ladder.every(number)) return '';
    const first = ladder[0], last = ladder[ladder.length - 1];
    const step = ladder[1] - ladder[0];
    if (step <= 0) return '签到阶梯：$' + money(first) + ' 起，第 ' + ladder.length + ' 天 $' + money(last);
    return '签到阶梯：$' + money(first) + ' 起，每天 +$' + money(step)
      + '，第 ' + ladder.length + ' 天 $' + money(last) + ' 封顶；断签从 $' + money(first) + ' 重来';
  }

  async function run(settings) {
    settings = settings || {};
    const action = String(settings.action || settings.ACTION || 'checkin').trim().toLowerCase() || 'checkin';
    if (!['checkin', 'open', 'status', 'clear'].includes(action)) {
      throw ownError('action 请填写 checkin、open、status 或 clear。');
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
      if (!state.access && !state.refresh) throw ownError('尚未获取登录信息，请开启模块后在贾维斯网页正常登录一次。');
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
      const getStatus = () => authed(s => requestPerks('GET', '/status', s));
      const claim = () => authed(s => requestPerks('POST', '/checkin', s));
      const openBox = tier => authed(s => requestPerks('POST', '/open/' + tier, s));

      let status = await getStatus();
      if (!validStatus(status)) throw ownError('签到状态格式与预期不符，请到网页核对。');

      if (action === 'status') {
        notify('状态已获取', statusLines(status).join('\n') || '当前会话可以正常访问账户。');
        return;
      }
      if (status.user.banned === true) {
        notify('账号已停用', '网站标记该账号已停用（同一人多账号），签到与开箱均已跳过。');
        return;
      }

      const lines = [];
      let title = '今日已签到';

      if (action === 'checkin') {
        if (status.checkin.done) {
          lines.push('今天已领取 $' + (money(status.checkin.amount) ?? '—'));
        } else {
          let claimed;
          try { claimed = await claim(); }
          catch (error) {
            // 签到是写操作，失败后只查询状态确认，不重发。
            if (!error.status || error.status >= 500) {
              let confirm;
              try { confirm = await getStatus(); } catch (_) { throw error; }
              if (!validStatus(confirm) || confirm.checkin.done !== true) throw error;
              status = confirm;
              title = '今日已签到（状态已确认）';
              lines.push('领取请求未成功返回，但服务端确认今天已签到。');
            } else throw error;
          }
          if (claimed) {
            const amount = money(claimed.amount);
            const streak = number(claimed.streak) ? claimed.streak : null;
            // 与页面一致：capped 且 amount 不是正数（0 / null / 缺字段）都算「到上限」，
            // 不能只判 amount === '0'，否则服务端省略 amount 时会误报「签到成功」。
            const cappedNoGain = !!claimed.capped && !(number(claimed.amount) && claimed.amount > 0);
            if (cappedNoGain) {
              title = '已到签到上限';
              lines.push('签到攒下的额度已到 $' + (money(claimed.cap) ?? '—')
                + ' 上限（邀请、补给箱等其他奖励不算在内），今天签到不加额度'
                + (streak !== null ? '，连签照算（连续第 ' + streak + ' 天）' : '') + '。用掉一些后再签就会补上。');
            } else {
              title = '签到成功';
              lines.push('本次奖励：+$' + (amount ?? '—') + (streak !== null ? '（连续第 ' + streak + ' 天）' : ''));
              if (claimed.capped) lines.push('签到攒下的额度最多 $' + (money(claimed.cap) ?? '—') + '。');
            }
            // 领取响应不足以单独采信，再查一次服务端状态确认。
            const confirm = await getStatus();
            if (!validStatus(confirm)) throw ownError('签到后状态格式异常，请到网页核对。');
            if (confirm.checkin.done !== true) throw ownError('领取接口已返回，但签到状态未确认，请到网页核对。');
            status = confirm;
          }
        }
      }

      if (action === 'checkin' || action === 'open') {
        const opened = [];
        const failures = [];
        for (const tier of TIERS) {
          let left = boxCount(status, tier);
          let guard = 0;
          while (left > 0 && guard++ < MAX_OPENS_PER_TIER) {
            let result;
            try { result = await openBox(tier); }
            catch (error) {
              // 开箱是写操作，超时或报错都不重发，避免不确定的重复提交。
              failures.push(TIER_NAME[tier] + '：' + (error && error.safe ? error.message : '开箱异常'));
              break;
            }
            opened.push({
              tier,
              rarity: typeof result.rarity === 'string' ? result.rarity : 'normal',
              amount: number(result.amount) ? result.amount : null
            });
            left = number(result.left) ? Math.max(0, Math.floor(result.left)) : left - 1;
          }
          if (guard >= MAX_OPENS_PER_TIER && left > 0) {
            failures.push(TIER_NAME[tier] + '：已达单次运行开箱上限，剩余 ' + left + ' 箱');
          }
        }
        if (opened.length) {
          if (title === '今日已签到') title = '开箱完成';
          const gained = opened.reduce((sum, o) => sum + (number(o.amount) ? o.amount : 0), 0);
          lines.push('开箱 ' + opened.length + ' 次，合计 +$' + money(gained));
          for (const tier of TIERS) {
            const mine = opened.filter(o => o.tier === tier);
            if (!mine.length) continue;
            lines.push(TIER_NAME[tier] + '：' + mine.map(o =>
              (RARITY_NAME[o.rarity] || o.rarity) + ' $' + (money(o.amount) ?? '—')).join('、'));
          }
        } else if (action === 'open') {
          title = '无可用补给箱';
          lines.push('三档补给箱当前都没有可用数量。');
        }
        for (const failure of failures) lines.push('⚠️ ' + failure);
      }

      try {
        status = await getStatus();
        lines.push(...statusLines(status));
      } catch (_) { lines.push('状态刷新暂未成功，可到网页查看。'); }
      try {
        const user = await requestV1('GET', '/auth/me', state);
        if (user && money(user.balance) !== null) lines.push('当前余额：$' + money(user.balance));
      } catch (_) { /* 余额查询失败不影响签到结果 */ }
      const day = fmtDay(status && status.checkin && status.checkin.today);
      if (day) lines.push('签到日期：' + day);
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
