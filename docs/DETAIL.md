# PhoneBox 面板

把 DeepSeek Harness 的运行状态放到平板上，同时不影响电脑上的工作。

## 功能

- **账户余额**：通过 DSH 账号登录态（`deepseekAccount.getBalance`）读取；没有登录时回退到 `DEEPSEEK_API_KEY` 的官方余额接口。
- **今日用量**：按会话事件里的真实 token 计数汇总，并按 DeepSeek 官方人民币价目表（含峰时/谷时、周末与法定节假日规则）估算花费；同时显示入/命中/出的拆分。
- **会话列表**：最近几天见过的会话，显示运行中 / 空闲 / 已结束、模型、累计 token 与最后活动时间；运行中的会话置顶，每 5 秒刷新。
- **PhoneBox 推送**：同一份摘要写进 PhoneBox 的 `Pushed value` 卡片（`dsh` 会话列表、`dsh-quota` 今日用量），可选在每轮结束时发通知。

## 使用

1. 插件默认监听 `0.0.0.0:8799`。平板与电脑在同一局域网时打开
   `http://<电脑IP>:8799/?k=<token>`；令牌在 `$DSH_HOME/dsh-phonebox/state.json`。
   生成带令牌的页面文件：`node scripts/make-page.mjs`。
2. USB 连接时改用 `scripts/adb-reverse.ps1`，再用
   `node scripts/make-page.mjs --host 127.0.0.1 --out phonebox-page-usb.json`。
3. 在 PhoneBox 的 **Pages → Import** 导入生成的 `phonebox-page.json` 并保存；
   会得到 “DeepSeek Harness” 页面（实时面板）和 “DSH 状态” 页面（原生卡片）。
4. 不用页面也可以：在页面里加 **Pushed value** 组件，key 填 `dsh` 或 `dsh-quota`。
5. 只想保留卡片、不要外层卡片底色：在 Custom HTML 组件的选项里勾选 **No card background**（无卡片背景）。
   页面检测到自己被嵌在组件里时会去掉自身背景与会话面板底色，只留下四张摘要卡和会话行；
   直接用浏览器打开时仍保留深色底。`phonebox-page.json` 已默认带 `transparent: true`。
   ⚠️ Android WebView 对远程 iframe 不会真正让壁纸透出来：页面声明深色配色时画布是近黑色（#121212），
   声明浅色时是白色。因此嵌入模式保留深色配色，看起来与深色壁纸融合；若壁纸是亮色/照片，会在组件区域看到一块近黑底。
6. **小组件排版**：页面按组件自身大小自动切换——高度低于 330px（或宽度低于 640px）时进入紧凑排版：
   去掉 DS 图标，运行状态和“只读”收进右上角胶囊，四张卡片改为 2×2 大数字。随后再按高度変化：
   - 高度 ≤149px（约 2 格）：四张卡片排成一行，不显示第二行小字，不显示会话
   - 高度 150–259px（约 3 格）：2×2 卡片并显示每张卡的第二行小字（充值／峰谷价／入·命中·出／活跃会话）
   - 高度 ≥约 220px（4 格起）：会话列表按可用高度显示，能放几行放几行（组件越高显示越多）
   会话数据取自最近 7 天、最多 16 条（`sessionsShown` / `historyDays`），所以拖高组件会继续显示更早的历史。
   URL 带 `?compact=1` 强制紧凑、`?compact=0` 强制完整排版。PhoneBox 的组件选项不能扩展，
   所以没有做“小组件”勾选框；需要固定某一种排版时改组件 URL 即可。





## 隐私与边界

- 只读取事件元数据：会话标题、模型名、token 计数、时间；不读取、不保存、不推送提示词、回复或工具参数。
- 页面是只读的，手机端不能审批、不能发消息、不能改会话。
- 花费是估算值，不是账单；内置 Flash / Pro 两档价格，自定义模型按 Flash 档计。
- 非回环地址访问 `/api/state` 需要页面令牌；静态文件不含数据。
