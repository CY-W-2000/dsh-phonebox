# dsh-phonebox

中文 · [English](README.md)

把 DeepSeek Harness 的运行状态放到平板上（[PhoneBox](https://github.com/ersinkoc/phonebox)）：
账户余额、今日花费与 token 用量、以及 Harness 里的会话状态。支持整页面板、小尺寸组件和 PhoneBox 原生卡片。

![面板](docs/dashboard.png)

## 功能

- **账户余额**：读取 DSH 账号（登录态）；没有登录时回退到 `DEEPSEEK_API_KEY` 凭据。
- **今日花费按余额记账**：插件在当天开始时记下账户余额，之后把观察到的每次余额下降累加起来（记账方式参考 `dsh-whale-widget`），
  所以数字跟着账户走，而不是按 token 价目表推算。安装/升级的第一天从第一次读到余额时开始记，卡片上会标出起始时刻。
- **会话列表**：标题、工作区、模型、运行中 / 空闲 / 已结束、累计 token、最后活动时间；运行中的排在最前，
  卡片背景以暗橙色缓慢闪烁；已结束但还没看过的会话以暗绿色闪烁，点一下该行（或它重新开始运行）即视为已读。
- **今日花费卡片**：大字右侧用小字显示正在运行的会话分到的余额差（`本次会话 +¥1.00`），不能精确归属时只是近似值。
- **弹窗同步**：Harness 里的选项/授权等待时，页面弹出同样的内容。加载了 DSH 页面半插件后，
  问题在电脑原生卡片和平板弹窗上是**同一个请求**：点任意一边都会结算同一张卡片，另一边随即消失。
  授权仍保留平板优先 15 秒（仅当最近一分钟打开过面板）；页面半插件未加载时，问题也回退到这套逻辑。
  多选/多题仍在电脑上回答。
- **两种排版随组件大小自动切换**：完整页面，以及从 2 格高度起自动适配的紧凑组件。

| 紧凑 · 4 格 | 紧凑 · 6 格 |
|---|---|
| ![](docs/compact-220.png) | ![](docs/compact-330.png) |

![从 Harness 同步的选项弹窗](docs/prompt.png)

- **推送到 PhoneBox**：同一份摘要写入 `POST /api/push/dsh`（会话列表）与 `POST /api/push/dsh-quota`（今日用量），
  不打开网页也能用 `Pushed value` 组件看到；可选在每轮结束时发通知。
- **只发元数据**：提示词、回复、工具参数不离开电脑；在平板上回答时只把选中的选项文字发回去。

## 环境要求

- DeepSeek Harness（桌面版），需要 `sessionQuery` 服务（当前版本自带）；余额需要 `deepseekAccount` 服务，没有则回退到 `DEEPSEEK_API_KEY` 凭据。
- 同一台电脑上的 [PhoneBox](https://github.com/ersinkoc/phonebox) 代理 0.10.x（Windows / macOS / Linux），平板安装 Android 应用（Android 7+）。
- 平板与电脑在同一局域网，或使用 USB 调试连接。

## 安装

```sh
git clone https://github.com/CY-W-2000/dsh-phonebox.git
```

在 DSH 里作为本地 bundle 安装：**Plugins › Add plugin** 选择该目录，或用 `plugin_manager` 工具、
`action: install_bundle`、`target` 填绝对路径。插件行 id 为 `phonebox`，随 DSH 启动加载，可像其他插件一样禁用。

插件激活后页面监听 `http://127.0.0.1:8799/`，用 `/api/health` 可以确认。

## 快速开始

1. **先在电脑上打开** <http://127.0.0.1:8799/>（本机回环不需要令牌；局域网访问需要页面令牌，见下）。
2. **在平板上打开**（同一 Wi-Fi）：

   ```sh
   node scripts/make-page.mjs            # 会打印带令牌的 URL
   ```

   令牌保存在 `$DSH_HOME/dsh-phonebox/state.json`。
3. **添加 PhoneBox 页面**：生成 `phonebox-page.json`，在 PhoneBox 设置 → **Pages → Import** 导入并保存。
   会得到完整面板页、6×4 的 “DSH 小组件”页，以及用原生卡片的 “DSH 状态”页。
   想要“只有卡片”的效果，在组件选项里勾上 **No card background**（无卡片背景）。
4. **改用 USB**：插线并开启 USB 调试，先运行一次 `scripts\adb-reverse.ps1`（每次重新插拔后都要运行），
   再 `node scripts/make-page.mjs --host 127.0.0.1 --out phonebox-page-usb.json` 并导入该文件。
   `adb reverse` 会把 8799 转发到电脑，不经过防火墙。

### Windows 防火墙

DSH 自带的防火墙规则只覆盖 **公用网络**，而家里的 Wi-Fi 通常是 **专用网络**，于是平板访问会超时。
运行一次（会弹 UAC）：

```powershell
scripts\allow-firewall.ps1
```

之后从平板浏览器打开 `http://<电脑IP>:8799/api/health` 应返回 JSON（该接口不需要令牌）。macOS / Linux 没有这一步。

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
| `DSH_PHONEBOX_ANSWER_WAIT_MS` | `15000` | 平板优先作答时间；仅当最近一分钟打开过页面，超时才交给电脑 |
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

- 离开电脑的只有元数据：会话标题、工作区文件夹名、模型名、token 计数、时间和账户余额。
- 提示词、回复、工具参数与输出从不读取、保存或发送。
- 静态页面文件在配置端口上公开；`/api/state` 与 `/api/refresh` 在非回环请求下需要 48 位页面令牌。
  令牌保存在 `$DSH_HOME/dsh-phonebox/state.json`（仅属主可读）。
- 绑定 `0.0.0.0` 会把页面（和令牌）暴露到局域网；设置 `DSH_PHONEBOX_BIND=127.0.0.1` 可只留本机（平板仍可用 USB 转发）。

## 限制

- **花费跟余额走**，不按会话拆分：账户的每次下降都会计入（包括 DSH 之外的用量），充值不会被当成负花费。
  每天的账单从当天第一次读到余额时开始（第一天是安装/升级后首次运行；之后 DSH 一直运行时约为 0 点后第一分钟），
  之前的用量不计入，卡片上会显示起点；读不到余额时显示 `—`。
- **作答范围有意收窄**：单选题和“允许/拒绝”类授权可以在平板上回答；多选、多题以及其他交互仍在电脑上完成。
  同步问题依赖 `client.js` 页面半插件，它随 DSH 窗口打开/刷新而加载；如果在电脑上把原生卡片手动收起了，
  平板就找不到它，这种情况请在电脑上回答。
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
