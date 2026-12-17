# 轻享 AI 每日签到 · Egern 模块

适配 [轻享 AI](https://gogo.aiqingxiang.xyz)（`gogo.aiqingxiang.xyz`）的每日签到。签到奖励直接发放到余额，签到成功后可能抽中「每日锦鲤」。

## 与本仓库其他脚本的差异

| 项目 | chatflows | jarvis | 轻享 AI |
|---|---|---|---|
| 签到接口 | `/api/checkin/*`（站点自建） | `/perks/api/*`（站点自建） | `/api/v1/check-in/*`（主站体系） |
| 成功响应 | `{code:0, data}` | 裸对象 | `{code:0, message, data}` |
| 失败 code | 数字 | `{error}` | 数字 **或字符串**（`UNAUTHORIZED` / `INVALID_TOKEN`） |
| 已签到 | HTTP 409 | `checkin.done` | 200 + `already_checked_in === true` |
| 额外玩法 | 无 | 三档补给箱 | 每日锦鲤 + 补签 |

失败时 `code` 既可能是数字（`400`）也可能是字符串，所以脚本只认 `code === 0`，不做类型假设。

## 已核对的接口

| 功能 | 接口 | 未登录响应 |
|---|---|---|
| 签到状态 | `GET /api/v1/check-in/status` | 401 `{"code":"UNAUTHORIZED","message":"Authorization header is required"}` |
| 签到领取 | `POST /api/v1/check-in` | 401 |
| 补签 | `POST /api/v1/check-in/makeup` | 401 |
| 签到历史 | `GET /api/v1/check-in/history` | 401 |
| 签到日历 | `GET /api/v1/check-in/calendar` | 401 |
| 补签卡 | `GET /api/v1/check-in/makeup-cards` | 401 |
| 刷新令牌 | `POST /api/v1/auth/refresh` | 400（校验 `RefreshToken` 必填） |
| 账户信息 | `GET /api/v1/auth/me` | 401 |

鉴权只认 `Authorization: Bearer <token>`，token 与主站共用 `localStorage.auth_token`。前端 axios 拦截器在 `code !== 0` 时直接 reject，脚本同样处理。

## 签到规则

- 奖励公式：`base_reward × (100 + (连签天数 - 1) × streak_bonus_percent) / 100`，直接发放到余额。
- **脚本不写死金额**，全部取服务端返回的 `base_reward` / `streak_bonus_percent`；`status` 动作会按公式预告明日可得。
- `streak_broken === true` 表示连签已中断，今日从第 1 天重新开始。
- `enabled === false` 表示站点关闭了签到功能，脚本不做任何写操作。

## 每日锦鲤

- 签到成功后按概率抽「每日锦鲤」，**补签不参与**。
- 中奖响应在 `koi_win` 里：`won` / `amount` / `day_seq` / `quota` / `biz_date`，金额自动入账余额。
- `payout_pending === true` 时通知标注「待入账」。
- 锦鲤奖励不计入充值或返利。

## 补签（默认不执行）

**补签只补日历与连签，不发放当日奖励**，且要消耗补签卡或扣余额。所以脚本默认不做，只有显式传 `ACTION=makeup` 才执行。

| 环境变量 | 说明 |
|---|---|
| `ACTION=makeup` | 启用补签 |
| `DATE` | 必填，`YYYY-MM-DD`，只能补漏签日 |
| `METHOD` | `card`（默认，消耗 1 张补签卡）或 `balance`（扣 `makeup_balance_cost`） |

**没有补签卡时脚本不会静默改用余额**——会直接报错。要用余额必须显式写 `METHOD=balance`。

## 运行模式

| `ACTION` | 行为 |
|---|---|
| `checkin`（默认） | 签到，不补签 |
| `status` | 只查询状态，不做任何写操作 |
| `makeup` | 补签指定日期（需配 `DATE`） |
| `clear` | 清除本地保存的会话 |

通过 Egern 本机环境变量传入 `ACTION`、`DATE`、`METHOD`、`ACCESS_TOKEN`、`REFRESH_TOKEN`（后两个是高级用法，一般留空走自动捕获）。

## 安装

1. 导入远程模块地址并启用：
   `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/gogo/gogo.egern.yaml`
2. 开启 HTTPS 解密并信任本机证书，解密域名仅 `gogo.aiqingxiang.xyz`。
3. 手机浏览器正常登录 <https://gogo.aiqingxiang.xyz> 一次，打开控制台；首次可退出再登录以捕获完整会话。
4. 收到「登录信息已获取」通知后，运行「轻享 AI 手动签到」。此后每天本地时间 09:15 自动执行。

站点当前**未开启 Turnstile**（`turnstile_enabled = false`），但脚本仍不自动登录——只靠 MITM 捕获浏览器正常登录产生的会话。

## 结果判定

- 签到后**再查一次** `/check-in/status`，只有服务端明确 `checked_in_today === true` 才报成功。
- 签到请求超时或 5xx 时回到状态查询确认，不把未确认结果当成功。
- 签到成功但状态仍是未签到 → 报「未确认」，不显示奖励。
- 接口返回 `already_checked_in === true` → 报「今日已签到」，不显示奖励金额。
- 补签是写操作，失败不重发。
- 日志与通知不输出 Token、密码、原始请求或原始响应。

## 通知可靠性

签到已经成功执行时，**通知失败绝不能让整个运行静默结束**。脚本做了三层保护：

1. `ctx.notify` 三级降级：完整 payload → 去掉 `action`（`openUrl` 最容易被系统拒绝）→ 只留 `title` + `body`。全部失败只记日志，不抛错。
2. 每次运行结果都落盘到 `gogo.last.v1`（标题、正文、时间）。通知被系统吞掉时，`ACTION=status` 会在末尾回放「上次运行」，含时间与结果。
3. `status` 回放与令牌捕获通知**不覆盖**上次签到记录（`keepLast`）。

如果出现「签到成功但没收到通知」，先跑 `ACTION=status` 看「上次运行」那一行——结果一定在。

> 已知触发原因之一：Egern 的 `generic` 脚本类型要求返回 Widget DSL JSON 对象。若你把「手动签到」建成了 generic 任务，脚本会正常执行并签到成功，但通知可能不显示。定时任务走 `schedule` 类型，不受影响。

## 验证范围

- **已核对**：`/check-in` 页面完整前端源码（含 `CheckInView` 与 `checkIn` API 模块）、中英文文案、站点公开设置（`server_timezone = Asia/Shanghai`）、全部相关接口的未登录响应、主站登录/刷新调用与 token 存储逻辑。
- **已跑通**：44 项 mock 测试（通知三级降级、通知全失败仍落盘、status 回放、捕获不覆盖记录、签到后不重复查状态、令牌捕获、2FA 拒绝、请求头兜底、跨域拒绝、签到成功、锦鲤中奖/待入账/未中、已签到、`already_checked_in`、未确认、5xx 确认、400 不重查、功能关闭、连签中断、奖励预告、补签三种方式与五种拒绝、access 过期刷新、401 重试、刷新被拒、非 JSON、并发锁、会话被替换、手动令牌导入与校验、通知不含令牌）。
- **未验证**：真实账户的签到与锦鲤、iPhone 上 Egern 真机运行、`base_reward` 与 `streak_bonus_percent` 的真实值、access_token 是否为 JWT（非 JWT 已降级：不做主动过期判断，靠 401 触发刷新）。
