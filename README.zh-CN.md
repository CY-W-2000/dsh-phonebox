# dsh-phonebox

中文 · [English](README.md)

把 DeepSeek Harness 的运行状态放到平板上（[PhoneBox](https://github.com/ersinkoc/phonebox)）：
账户余额、今日花费与 token 用量、以及 Harness 里的会话状态。支持整页面板、小尺寸组件和 PhoneBox 原生卡片。

![面板](docs/dashboard.png)

## 功能

- **账户余额**：显示 DSH 登录账号的余额，未登录时回退到 `DEEPSEEK_API_KEY`。
- **今日花费**：按当天观察到的余额下降累计，第一天从首次读数开始并标出起点。
- **会话列表**：显示标题、工作区、模型、运行状态、累计 token 和最后活动时间。
- **运行与未读**：运行中的会话置顶并暗橙闪烁，结束未查看的暗绿闪烁，点一下即已读。
- **本次会话花费**：在今日花费旁显示当前会话分到的余额差（近似值）。
- **弹窗同步**：Harness 等待选项或授权时平板同步显示，可直接点选，点任意一边另一边会消失。
- **自适应排版**：按组件大小在完整页面和紧凑布局之间切换。
- **PhoneBox 推送**：同一份摘要推送到 Pushed value，可选在每轮结束时通知。
- **只发必要内容**：只同步会话元数据和待回答问题，不读取或保存模型对话、回复与工具输出。

| 紧凑 · 4 格 | 紧凑 · 6 格 |
|---|---|
| ![](docs/compact-220.png) | ![](docs/compact-330.png) |

![从 Harness 同步的选项弹窗](docs/prompt.png)

## 环境

DSH 桌面版，以及同一台电脑上的 [PhoneBox](https://github.com/ersinkoc/phonebox) 代理 0.10.x 和平板 Android 应用。

## 安装与开始

1. 在 DSH 的 **Plugins › 插件市场** 安装并启用 **dsh-phonebox**。
2. 在电脑上打开 <http://127.0.0.1:8799/>，确认能看到余额和会话。
3. 在插件目录运行 `node scripts/make-page.mjs` 生成带令牌的 `phonebox-page.json`。
4. 在 PhoneBox 设置 → **Pages → Import** 导入它，然后在平板上打开 “DeepSeek Harness” 页面。

想要“只有卡片”的效果，在组件选项里勾选 **No card background**（无卡片背景）。

## 连接

- **Wi-Fi**：平板与电脑在同一局域网，用 `http://<电脑IP>:8799/?k=<token>`（令牌在 `$DSH_HOME/dsh-phonebox/state.json`），或 `make-page.mjs` 打印的地址。
- **USB**：开启 USB 调试，运行 `scripts\adb-reverse.ps1`，再用 `node scripts/make-page.mjs --host 127.0.0.1 --out phonebox-page-usb.json` 导入该文件。
- **Windows 防火墙**：Wi-Fi 访问超时时运行一次 `scripts\allow-firewall.ps1`（会弹 UAC）。

## 配置

默认值开箱即用。需要修改时，可以用环境变量（给 DSH 进程），或在 profile 的补丁里给插件行写 `config`：

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `DSH_PHONEBOX_PORT` | `8799` | 页面端口 |
| `DSH_PHONEBOX_BIND` | `0.0.0.0` | 改成 `127.0.0.1` 只允许本机（配合 USB 转发） |
| `DSH_PHONEBOX_URL` | `http://127.0.0.1:8765` | PhoneBox 代理地址 |
| `DSH_PHONEBOX_PUSH` | `true` | 是否推送到 PhoneBox |
| `DSH_PHONEBOX_PUSH_KEY` | `dsh` | 会话卡片 key |
| `DSH_PHONEBOX_QUOTA_KEY` | `dsh-quota` | 用量卡片 key |
| `DSH_PHONEBOX_NOTIFY` | `false` | 每轮结束发通知 |
| `DSH_PHONEBOX_ANSWERS` | `true` | 允许在平板上回答单选题/授权 |
| `DSH_PHONEBOX_ANSWER_WAIT_MS` | `15000` | 页面半插件未加载时的平板优先作答时间（毫秒） |
| `DSH_PHONEBOX_SESSIONS` | `16` | 页面与卡片保留的会话条数 |
| `DSH_PHONEBOX_DAYS` | `7` | 回溯多少天的会话 |
| `DSH_PHONEBOX_INTERVAL` | `20` | 推送间隔（秒） |
| `DSH_PHONEBOX_REFRESH` | `300` | 会话/余额全量刷新（秒） |

插件行 `config` 接受同样的小驼峰字段：`port`、`bind`、`phoneboxUrl`、`pushEnabled`、`pushKey`、
`quotaKey`、`notifyTurns`、`sessionsShown`、`historyDays`、`intervalSec`、`refreshSec`。

## 排版

页面按自身大小选择排版：高度低于 330px（或宽度低于 640px）进入紧凑模式——去掉图标，运行状态和插件名
收进右上角胶囊，四张卡片改成 2×2 大数字；随后继续按高度变化：

| 高度 | 显示 |
|---|---|
| ≤149px（约 2 格） | 四张卡片排成一行，不显示第二行小字，不显示会话 |
| 150–259px（约 3 格） | 2×2 卡片并显示第二行小字（充值 / 余额差起点 / 入·命中·出 / 活跃会话） |
| 约 220px（4 格）起 | 会话列表按可用高度显示，能放几行放几行，最多 `sessionsShown` 条 |

URL 带 `?compact=1` 强制紧凑、`?compact=0` 强制完整。正常页面尺寸下使用完整排版。

## PhoneBox 卡片

每次推送写入两个值：

- `dsh` — `{ title, value, sub, items }`，每个会话一条；
- `dsh-quota` — `{ title, value, sub }`，今日花费（余额差）。

在 PhoneBox 里加一个 **Pushed value** 组件、key 填上述之一即可；想在每轮结束时收到提醒，再加 **Notifications** 组件并打开 `DSH_PHONEBOX_NOTIFY`。

## 隐私

- 离开电脑的只有会话元数据（标题、工作区、模型、token 计数、时间、余额）和待回答的问题/选项。
- 模型对话、回复和工具输出不被读取、保存或发送。
- 静态页面文件在配置端口上公开；`/api/state` 与 `/api/refresh` 在非回环请求下需要 48 位页面令牌。
  令牌保存在 `$DSH_HOME/dsh-phonebox/state.json`（仅属主可读）。
- 绑定 `0.0.0.0` 会把页面（和令牌）暴露到局域网；设置 `DSH_PHONEBOX_BIND=127.0.0.1` 可只留本机（平板仍可用 USB 转发）。

## 限制

- **花费跟余额走**，包含 DSH 之外的用量；无法按会话精确拆分，读不到余额时显示 `—`。第一天的账单从首次读到余额时开始，之前的用量不计入。
- **作答范围有意收窄**：平板只支持单选题和“允许/拒绝”类授权；多选、多题仍在电脑上，在电脑上收起卡片后也请在电脑上回答。
- 会话 token 来自宿主计数；日志不可用的会话显示 `0 tok`。
- PhoneBox 组件里页面无法真正透明：Android WebView 会绘制 iframe 画布，所以页面保留近黑色 `#121212` 背景，
  与深色壁纸融合；亮色或照片壁纸上会看到组件区域。
- 超过 `historyDays` 没有活动的会话不再显示；其累计数据仍保存在状态文件中。

## 排错

| 现象 | 处理 |
|---|---|
| 平板超时 | 加 Windows 防火墙规则；确认同一网段；用平板浏览器打开 `/api/health` |
| 页面能开、组件空白 | 非回环地址需要令牌，重新运行 `make-page.mjs` |
| 组件里一片白 | 页面还是旧样式，切页或重开 PhoneBox 刷新组件 |
| 余额显示 `—` | 在 DSH 里登录 DeepSeek 账号，或保存 `DEEPSEEK_API_KEY` 凭据 |
| 今日花费一直是 `¥0.00` | 余额还没下降；第一天从首次读数开始记，之前的用量不计入 |
| 没有会话 | 宿主没有 `sessionQuery`，或日志都早于 `DSH_PHONEBOX_DAYS` |
| 推送卡片为空 | PhoneBox 代理没运行，或 `DSH_PHONEBOX_PUSH=0`；查看 DSH 日志里的 `dsh-phonebox: PhoneBox push failed` |
| 弹窗没出现 | 页面每 2 秒拉一次状态；确认 DSH 窗口在安装/更新后刷新过，`/api/health` 里 `clientSync.live=true`；可先 `POST /api/prompt/test` 验证页面 |
| 平板点了，电脑卡片没消失 | 确认 DSH 窗口已刷新；页面半插件未加载时会回退到“平板优先 15 秒”。若卡片被手动收起，请在电脑上回答 |
| 绿色/橙色闪烁不动 | 系统或 WebView 降低了动画帧率；把组件切到前台即可 |

## 开发

- `index.js` — 宿主插件：HTTP 服务、数据采集、PhoneBox 推送。
- `client.js` — DSH Web GUI 页面半插件：把平板答案应用到电脑原生问题卡片。
- `public/` — 页面（`index.html`、`style.css`、`app.js`），原生 ES 模块。
- `scripts/` — 页面生成、防火墙与 adb 辅助脚本。
- `locale/`、`icon.svg`、`docs/DETAIL.md` — 插件管理器元数据与说明。

页面接口：

| 接口 | 作用 |
|---|---|
| `GET /api/state` | 页面渲染用的快照：`balance`、`today`（含 `spent`、`sessionSpend`）、`sessions`（含 `workspace`、`unseen`）、`prompts` 与 `clientSync` |
| `POST /api/seen/<sessionId>` | 清除某个会话的“未查看”状态（点绿色行时页面会调用） |
| `POST /api/answer/<promptId>?option=<n>` | 在平板上回答镜像弹窗（选项序号）；同步模式下交给 DSH 页面半插件应用到原生卡片 |
| `POST /api/refresh` | 重新扫描会话与余额，并推送 PhoneBox |
| `POST /api/prompt/test` | 仅回环可用：弹一个演示选项，两分钟后消失，用于测试弹窗 |
| `GET /phonebox-client/wait`、`POST /phonebox-client/ack` | DSH 页面半插件内部使用：长轮询平板答案并回报应用结果 |

用 `node --check index.js client.js public/app.js` 检查语法。页面文件每次请求都会重新读取，刷新即可生效；
宿主代码改动需要在插件列表里禁用再启用该行；`client.js` 改动后刷新 DSH 窗口。

## 许可

MIT，见 [LICENSE](LICENSE)。
