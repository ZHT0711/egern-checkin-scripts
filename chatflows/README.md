# ChatflowsAI 每日签到 · Egern 模块

基于 [ZHT0711/xingchi-api-loon-egern](https://github.com/ZHT0711/xingchi-api-loon-egern)（已归档，现随本仓库 `xingchi/` 维护）的星驰脚本改写，适配 <https://ai.chatflowsai.com> 的每日签到。

## 与星驰脚本的差异（为什么不能只换域名）

| 项目 | 星驰 | ChatflowsAI |
|---|---|---|
| 签到接口 | `/api/v1/user/checkin`（Sub2API 内置） | `/api/checkin`、`/api/checkin/status`（站点自建） |
| 状态字段 | `enabled` / `claimed_today` / `total_count` / `total_amount` | `can_checkin` / `period_key` / `checked_in_at` / `next_reset_at` / `balance` |
| 已签到响应 | 业务 code + `CHECKIN_ALREADY_CLAIMED` | HTTP 409 |
| 周期 | 按 `Asia/Shanghai` 自然日 | 每天北京时间 **12:00** 重置，跨日周期 |
| 奖励 | 美元余额 | +50 额度 |
| 失败包络 | `code` 数字 | `/api/v1` 可能是字符串（`"UNAUTHORIZED"`），`/api/checkin` 是数字 |

站点后端是 Sub2API 0.2.18，鉴权 token 与主站共用（`localStorage.auth_token`），但签到页是独立的 `/checkin/`，不走 `/api/v1`。所以脚本里维护两套接口根和两套包络解析。

## 已核对的接口

| 功能 | 接口 | 未登录响应 |
|---|---|---|
| 网页登录 | `POST /api/v1/auth/login` | 400（校验 Email/Password） |
| 刷新令牌 | `POST /api/v1/auth/refresh`，体 `{"refresh_token": "..."}` | 400（校验 RefreshToken） |
| 签到状态 | `GET /api/checkin/status` | 401 `请先登录` |
| 签到领取 | `POST /api/checkin`，无请求体 | 401 `请先登录` |
| 站点设置 | `GET /api/v1/settings/public` | 公开 |

前端 `/checkin/` 页面逻辑已逐行读过：签到用 `Authorization: Bearer <auth_token>`，无 Cookie 依赖，`code === 0` 为成功，`409` 为本轮已签到。

## 文件

| 文件 | 用途 |
|---|---|
| `chatflows.egern.js` | 脚本本体（捕获 + 定时签到） |
| `chatflows.egern.yaml` | Egern 模块配置 |
| `tests/run.mjs` | 本地 mock 测试，40 项全通过 |

## 安装

1. 把 `chatflows.egern.yaml` 里的 `OWNER/REPO` 换成你自己的仓库路径，或改成本地文件路径（Egern 支持直接导入模块文件）。
2. Egern 导入该模块并启用。
3. 开启 HTTPS 解密并信任本机证书，解密域名仅 `ai.chatflowsai.com`。
4. 手机浏览器正常登录 <https://ai.chatflowsai.com>，打开控制台；首次可退出再登录一次以捕获完整会话。
5. 收到"登录信息已获取"通知后，运行 Egern 里的"ChatflowsAI 手动签到"。此后每天 12:05 自动执行。

## 运行模式

- `checkin`（默认）：验证会话 → 必要时刷新 Token → 查询并领取。
- `login`：只验证会话并显示余额与周期。
- `clear`：清除本地保存的会话。

通过 Egern 本机环境变量传入 `ACTION`、`ACCESS_TOKEN`、`REFRESH_TOKEN`（高级用法，一般留空走自动捕获）。手动设置令牌时，脚本只在设置变化时导入，后续保留刷新接口轮换后的新令牌。

每份安装保存一个账户。换号会覆盖已保存会话；运行中检测到会话被替换会中止并提示重跑。

## 结果判定

- 领取后**再查一次** `/api/checkin/status` 确认，只有服务端明确 `can_checkin === false` 才报成功。
- 领取返回 409、请求超时或 5xx 时，同样回到状态查询确认，不把未确认结果当成功。
- 领取成功但状态仍是可签到 → 报"未确认"，不显示奖励。
- 网络错误保留现有会话；Refresh Token 被明确拒绝（400/401）才清空并提示重新登录。
- 日志与通知不输出 Token、密码、原始请求或原始响应。

## 验证范围

- 已核对：站点公开设置、前端 `/checkin/` 页面源码、全部相关接口的未登录响应、前端登录/刷新调用与 token 存储逻辑。
- 已跑通：40 项 mock 测试（捕获、2FA 拒绝、请求头兜底、签到成功、已签到、409 冲突、状态未确认、过期刷新、401 重试、刷新被拒、无会话、非 JSON、login/clear、非法 action、会话被替换、并发锁、手动令牌导入与校验、状态字段缺失）。
- **未验证**：真实账户领取（无账号）、iPhone 上 Egern 真机运行、Access Token 是否为 JWT（脚本对非 JWT 已做降级：不做主动过期判断，靠 401 触发刷新）。

## 定时时间

签到周期每天北京时间 12:00 重置，`cron: '5 12 * * *'` 避开整点。Egern 用本机时区，设备不在 UTC+8 时请按本地时间换算。
