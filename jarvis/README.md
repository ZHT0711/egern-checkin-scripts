# JarvisAI 签到与补给箱 · Egern 模块

适配 [贾维斯公益站](https://jarvisai.to)（后端 Sub2API 0.2.29）的每日签到与补给箱自动开启。

## 与本仓库其他脚本的差异

签到页 `/perks/` 是站点自建的独立页面，接口在 `/perks/api/*`，**不在 Sub2API 的 `/api/v1` 体系内**。同时它的响应格式也和其他站点不同：

| 项目 | chatflows / xingchi | JarvisAI |
|---|---|---|
| 签到接口 | `/api/checkin`、`/api/v1/user/checkin` | `/perks/api/status`、`/perks/api/checkin` |
| 成功响应 | `{code:0, message, data}` 包络 | 裸对象，无包络 |
| 错误响应 | `{code, message}` | `{error: "..."}` |
| 已签到 | HTTP 409 或 `claimed_today` | `checkin.done === true` |
| 周期 | 自然日 / 12:00 重置 | 自然日，`server_timezone` 为 `Asia/Shanghai` |

所以脚本维护两套接口根和两套解析，不能只替换域名。

## 已核对的接口

| 功能 | 接口 | 未登录响应 |
|---|---|---|
| 页面状态 | `GET /perks/api/status` | 401 `{"error":"请先登录"}` |
| 签到领取 | `POST /perks/api/checkin` | 401 |
| 开启补给箱 | `POST /perks/api/open/{tier}` | 401 |
| 绑定 Telegram | `POST /perks/api/tg/bind` | 401 |
| 刷新令牌 | `POST /api/v1/auth/refresh` | 400（校验 RefreshToken） |
| 账户信息 | `GET /api/v1/auth/me` | 401 |

鉴权只认 `Authorization: Bearer <token>`，token 与主站共用 `localStorage.auth_token`。签到页本身从同域 localStorage 读取，脚本则从 MITM 捕获的主站登录/刷新响应里取。

## 签到规则

- 金额随连签递增。`checkin.ladder` 是 7 天档位，**当前为 `$300` 起、每天 `+$20`、第 7 天 `$420` 封顶**：

  | 第 1 天 | 第 2 天 | 第 3 天 | 第 4 天 | 第 5 天 | 第 6 天 | 第 7 天 |
  |---|---|---|---|---|---|---|
  | $300 | $320 | $340 | $360 | $380 | $400 | $420 |

  第 7 天起固定为最后一档。**脚本不写死金额**，全部以服务端返回的 `ladder` 为准；通知里的「签到阶梯」一行由 `ladder` 实时算出，站点调价后无需改脚本。
- 断签从第 1 档（`ladder[0]`）重来。
- 签到攒下的额度有累计上限 `cap`（邀请、补给箱等其他奖励不算在内）。到上限后当天签到**不加额度，但连签照算**——用掉一些后再签会补上。
- 响应 `capped === true` 且 `amount` 不是正数（`0` / `null` / 字段缺失）时就是这种情况，通知标题会显示「已到签到上限」。
- `user.banned === true` 表示账号被停用（同一人多账号），脚本直接跳过签到和开箱。

## 补给箱

- 三档：Mark I（当天消费满 $50）、Mark II（$200）、Mark III（$500）。
- `boxes[tier]` 是当前可用箱数，当天有效，不开就浪费。
- 开启 `POST /perks/api/open/{tier}`，结果是随机的：普通 / 稀有 / 传说，金额在 `box_table` 的区间内。
- 响应 `left` 是这一档开完后的剩余数量，脚本以它为准继续循环，直到该档为 0。
- 开箱无成本，纯收益，所以默认动作会在签到后把三档开完。
- 单档单次运行最多开 20 箱，超出会提示剩余数量，避免异常循环。

**开箱是写操作**：超时或 5xx 时不重发，避免不确定的重复提交；只有 401（明确未执行）才会刷新令牌后重试。

## 运行模式

| `ACTION` | 行为 |
|---|---|
| `checkin`（默认） | 签到 + 开完三档补给箱 |
| `open` | 只开箱，不签到 |
| `status` | 只查询状态，不做任何写操作 |
| `clear` | 清除本地保存的会话 |

通过 Egern 本机环境变量传入 `ACTION`、`ACCESS_TOKEN`、`REFRESH_TOKEN`（高级用法，一般留空走自动捕获）。

## 安装

1. 导入远程模块地址并启用：
   `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/jarvis/jarvis.egern.yaml`
2. 开启 HTTPS 解密并信任本机证书，解密域名仅 `jarvisai.to`。
3. 手机浏览器正常登录 <https://jarvisai.to> 一次，打开控制台；首次可退出再登录以捕获完整会话。
4. 收到「登录信息已获取」通知后，运行「JarvisAI 手动签到」。此后每天本地时间 09:05 自动执行。

**登录开启了 Turnstile 验证码**，脚本不会自动登录，也不解验证码。必须靠 MITM 捕获浏览器正常登录产生的会话。

## 结果判定

- 签到后**再查一次** `/perks/api/status`，只有服务端明确 `checkin.done === true` 才报成功。
- 签到请求超时或 5xx 时回到状态查询确认，不把未确认结果当成功。
- 签到成功但状态仍是未签到 → 报「未确认」，不显示奖励。
- 开箱失败记录到通知，不影响其他档位。
- 日志与通知不输出 Token、密码、原始请求或原始响应。

## 验证范围

- **已核对**：站点公开设置、`/perks/` 页面完整源码（含 demo 模式的状态结构）、全部相关接口的未登录响应、主站登录/刷新调用与 token 存储逻辑。
- **已跑通**：33 项 mock 测试（令牌捕获、2FA 拒绝、请求头兜底、跨域拒绝、签到成功、已签到、上限、上限响应省略 `amount`、阶梯行、阶梯字段异常、非等差阶梯、未确认、5xx 确认、400 不重查、开箱失败不重发、`left` 驱动循环、封禁账号、四个 action、过期刷新、401 重试、刷新被拒、非 JSON、并发锁、会话被替换、手动令牌导入与校验、通知不含令牌）。
- **未验证**：真实账户的签到与开箱、iPhone 上 Egern 真机运行、`boxes` 的真实数量上限、access_token 是否为 JWT（非 JWT 已降级：不做主动过期判断，靠 401 触发刷新）。
