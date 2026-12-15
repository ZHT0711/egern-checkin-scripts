# Egern / Loon 代理站点签到脚本集合

iOS 端 [Egern](https://egernapp.com/) 与 Loon 的每日签到自动化脚本，统一维护在这里。每个站点一个子目录，导入对应的模块地址即可，App 会自动下载配套 JS。

所有脚本共用同一套思路：**手机端 MITM 捕获登录/刷新响应里的令牌 → 存入 Egern storage → 定时任务自动刷新令牌并领取奖励 → 通知结果**。不需要手填 Token，也不在仓库里保存任何凭据。

## 脚本一览

| 目录 | 站点 | 平台 | 定时（本地时间） | 领取内容 |
|---|---|---|---|---|
| [`chatflows/`](chatflows/) | [ChatflowsAI](https://ai.chatflowsai.com) | Egern | `5 12 * * *` | 每日 +50 额度 |
| [`freegg/`](freegg/) | [FreeGG](https://freegg.app/)（New API 网关） | Egern | `10 9 * * *` | 每日额度发放 |
| [`gogo/`](gogo/) | [轻享 AI](https://gogo.aiqingxiang.xyz) | Egern | `15 9 * * *` | 每日签到 + 每日锦鲤 |
| [`jarvis/`](jarvis/) | [贾维斯公益站](https://jarvisai.to) | Egern | `5 9 * * *` | 每日签到 + 三档补给箱 |
| [`xingchi/`](xingchi/) | 星驰 API（Sub2API） | Egern + Loon | `0 9 * * *` | 每日签到奖励 |
| [`workbuddy/`](workbuddy/) | WorkBuddy / 腾讯 CodeBuddy 中国区 | Egern | `5 9 * * *` | 每日签到 + 成长计划（实验性） |

## 快速安装

在 Egern 的模块管理里添加下面对应的**远程模块地址**并启用，然后开启 HTTPS 解密、信任本机证书，最后在手机浏览器正常登录一次目标站点。

| 站点 | 远程模块地址 |
|---|---|
| ChatflowsAI | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/chatflows/chatflows.egern.yaml` |
| FreeGG | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/freegg/freegg.module.yaml` |
| 轻享 AI | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/gogo/gogo.egern.yaml` |
| JarvisAI | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/jarvis/jarvis.egern.yaml` |
| 星驰（Egern） | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/xingchi/xingchi.egern.yaml` |
| 星驰（Loon） | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/xingchi/xingchi.loon.lpx` |
| WorkBuddy 签到 | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/workbuddy/workbuddy.module.yaml` |
| WorkBuddy 令牌采集 | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/workbuddy/workbuddy.token.module.yaml` |
| WorkBuddy 组合模块 | `https://raw.githubusercontent.com/ZHT0711/egern-checkin-scripts/main/workbuddy/workbuddy.plus.module.yaml` |

各站点的详细步骤、参数和注意事项见对应子目录的 README。

## 通用前置条件

1. Egern 已开启 HTTPS 解密，且本机证书已信任。
2. 模块启用后，在手机浏览器（不是桌面端）正常登录目标站点一次。桌面 Chrome 的登录状态不会传到手机。
3. 收到「登录信息已获取」之类的通知后，先手动跑一次模块里的手动任务确认可用，之后交给定时任务。
4. 登录验证码、Turnstile、第三方登录由浏览器正常完成，定时脚本不会自动解验证码。

## 仓库结构

```
chatflows/   ChatflowsAI 每日签到（Egern）
freegg/      FreeGG 每日额度（Egern）
gogo/        轻享 AI 签到与每日锦鲤（Egern）
jarvis/      贾维斯公益站签到与补给箱（Egern）
xingchi/     星驰 API 签到（Egern + Loon）
workbuddy/   WorkBuddy / CodeBuddy CN 签到与令牌采集（Egern）
```

每个子目录自带 README、模块配置、脚本本体和测试。

## 测试

```bash
npm install
npm test
```

342 项测试全部为本地 mock，不发起真实网络请求，不含真实凭据。

| 子目录 | 测试内容 |
|---|---|
| `chatflows/tests` | 令牌捕获、2FA 拒绝、请求头兜底、签到成功、已签到、409 冲突、状态未确认、过期刷新、401 重试、刷新被拒、非 JSON、并发锁、手动令牌导入与校验 |
| `freegg/tests` | 登录、额度发放日志确认、余额与消耗统计 |
| `gogo/tests` | 令牌捕获、签到、连签加成、锦鲤中奖、已签到、状态未确认、补签手动开关、四个 action、过期刷新、401 重试、刷新被拒、非 JSON、并发锁 |
| `jarvis/tests` | 令牌捕获、签到、连签上限、补给箱开启与失败处理、封禁账号、四个 action |
| `xingchi/tests` | Egern / Loon 双端模块结构、令牌捕获与签到流程 |
| `workbuddy/tests` | 模块结构、签到、令牌采集、成长计划（实验性） |

## 验证状态

**已核对**：各站点公开设置、前端源码、相关接口的未登录响应、模块配置结构。

**未验证**：真实账户的实际领取、iPhone 上的真机运行。测试覆盖的是脚本逻辑，不是线上行为。`workbuddy/` 的成长计划扩展明确标注为实验性，默认 `preview` 模式，不会安装后直接提交领取。

## 目录来源

`freegg/`、`xingchi/`、`workbuddy/` 原为三个独立仓库，现已归档并在此统一维护：

| 原仓库 | 状态 |
|---|---|
| [ZHT0711/egern-freegg-login](https://github.com/ZHT0711/egern-freegg-login) | 已归档 |
| [ZHT0711/xingchi-api-loon-egern](https://github.com/ZHT0711/xingchi-api-loon-egern) | 已归档 |
| [ZHT0711/egern-workbuddy-checkin](https://github.com/ZHT0711/egern-workbuddy-checkin) | 已归档 |

归档仓库的 raw 地址仍可下载，已导入的旧模块不受影响；新安装请用本仓库的地址。

## 安全约定

- 仓库不含任何账号、令牌、Cookie 或抓包原始输出。
- 脚本日志与通知不输出 Token、密码、原始请求或原始响应。
- 令牌只存 Egern 本机 storage。
- `.gitignore` 已屏蔽 `.env`、`token.json`、`*.local.*` 等本地凭据文件。

## 许可

MIT，见 [LICENSE](LICENSE)。参考实现的致谢与第三方许可保留在各子目录内（`xingchi/THIRD_PARTY_LICENSE.txt`、`workbuddy/THIRD-PARTY-NOTICES.txt`）。
