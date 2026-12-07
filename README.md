# dsh-phonebox

[中文文档](README.zh-CN.md) · English

A DeepSeek Harness dashboard for a tablet running
[PhoneBox](https://github.com/ersinkoc/phonebox): account balance, today's spend
and token usage, and the sessions the Harness knows about — on the wall, in a
small widget, and as native PhoneBox cards.

![Dashboard](docs/dashboard.png)

## What you get

- **Balance** from the signed-in DSH account, with a `DEEPSEEK_API_KEY` fallback.
- **Today's spend** from the balance drops seen since the day started, starting at the first sample on day one.
- **Sessions** with title, workspace, model, status, token totals and last activity.
- **Running and unread states**: the running session is pinned and pulses dark orange; a finished, unviewed one pulses dark green until tapped.
- **Session spend**: the running session's approximate share of the balance drops, shown next to today's spend.
- **Question mirror**: the tablet shows the same options or approval and can answer them; clicking either side clears the other.
- **Size-adaptive layouts** for a full page and a compact widget.
- **PhoneBox push**: the same summary as `Pushed value` cards, with optional turn-end notifications.
- **Only what is needed**: session metadata and pending questions are mirrored; model conversations, replies and tool output are not read or stored.

| Compact, 4 cells | Compact, 6 cells |
|---|---|
| ![](docs/compact-220.png) | ![](docs/compact-330.png) |

![A question mirrored from the Harness](docs/prompt.png)

## Requirements

DeepSeek Harness Desktop, and the [PhoneBox](https://github.com/ersinkoc/phonebox) agent 0.10.x on the same computer plus the Android app on the tablet.

## Install and start

1. Install **dsh-phonebox** from the DSH **Plugins › Plugin Market** and enable it.
2. Open <http://127.0.0.1:8799/> on the computer and check the balance and sessions.
3. In the plugin directory, run `node scripts/make-page.mjs` to generate `phonebox-page.json` with the page token.
4. Import it through PhoneBox **Pages › Import**, then open the `DeepSeek Harness` page on the tablet.

Tick **No card background** in the widget options for the "cards only" look.

## Connecting

- **Wi-Fi**: same network; open `http://<pc-ip>:8799/?k=<token>` (token in `$DSH_HOME/dsh-phonebox/state.json`) or the URL printed by `make-page.mjs`.
- **USB**: enable USB debugging, run `scripts\adb-reverse.ps1`, then `node scripts/make-page.mjs --host 127.0.0.1 --out phonebox-page-usb.json` and import that file.
- **Windows Firewall**: if Wi-Fi requests time out, run `scripts\allow-firewall.ps1` once (UAC).

## Configuration

Defaults are chosen so no configuration is needed. Override them with
environment variables for the DSH process, or with the bundle row's `config` in
the profile patch:

| Variable | Default | Meaning |
|---|---|---|
| `DSH_PHONEBOX_PORT` | `8799` | page port |
| `DSH_PHONEBOX_BIND` | `0.0.0.0` | `127.0.0.1` keeps the page local (USB reverse only) |
| `DSH_PHONEBOX_URL` | `http://127.0.0.1:8765` | PhoneBox agent address |
| `DSH_PHONEBOX_PUSH` | `true` | push into PhoneBox |
| `DSH_PHONEBOX_PUSH_KEY` | `dsh` | session card key |
| `DSH_PHONEBOX_QUOTA_KEY` | `dsh-quota` | spend card key |
| `DSH_PHONEBOX_NOTIFY` | `false` | toast on every finished turn |
| `DSH_PHONEBOX_ANSWERS` | `true` | allow answering single-choice prompts from the page |
| `DSH_PHONEBOX_ANSWER_WAIT_MS` | `15000` | phone head start when the Web UI half is not loaded, ms |
| `DSH_PHONEBOX_SESSIONS` | `16` | sessions kept on the page and in the card |
| `DSH_PHONEBOX_DAYS` | `7` | how far back sessions are read |
| `DSH_PHONEBOX_INTERVAL` | `20` | push cadence, seconds |
| `DSH_PHONEBOX_REFRESH` | `300` | full session/balance rescan, seconds |

The row `config` accepts the same keys as camelCase fields
(`port`, `bind`, `phoneboxUrl`, `pushEnabled`, `pushKey`, `quotaKey`,
`notifyTurns`, `sessionsShown`, `historyDays`, `intervalSec`, `refreshSec`).

## Layouts

The page picks a layout from its own size: below 330 px of height (or 640 px of
width) it switches to the compact one — no logo, the run state and the plugin
name in the top-right pill, 2×2 big-number cards — and keeps adapting
to the height:

| Height | Shows |
|---|---|
| ≤149 px (2 cells) | four cards in one row, no second line, no sessions |
| 150–259 px (3 cells) | 2×2 cards with the small second line (recharge, spend window, token split) |
| from ~220 px (4 cells) | the session list, with as many rows as fit — up to `sessionsShown` |

`?compact=1` / `?compact=0` in the widget URL forces one layout. The full layout
is used at normal page sizes.

## PhoneBox cards

The plugin writes two values to the PhoneBox agent on every push:

- `dsh` — `{ title, value, sub, items }` with one item per session;
- `dsh-quota` — `{ title, value, sub }` with today's spend.

Add a **Pushed value** widget with either key, or use a **Notifications** widget
for the optional turn-end toasts.

## Privacy

- Only session metadata (titles, workspace folder names, model names, token counters, timestamps, balance) and the pending question/options leave the host.
- Model conversations, replies and tool output are not read, stored or sent.
- Static page files are public on the configured port; `/api/state` and
  `/api/refresh` need the 48-character page token when the request does not come
  from loopback. The page token is stored in `$DSH_HOME/dsh-phonebox/state.json`
  (owner-only file).
- Binding `0.0.0.0` puts the page — and the token — on the local network; set
  `DSH_PHONEBOX_BIND=127.0.0.1` to keep it loopback-only (USB reverse still
  works on the tablet).

## Limitations

- **Spend follows the account balance**, including usage outside DSH; it cannot be split per session, and the card shows `—` when the balance is unreadable. A day's ledger starts at its first balance sample, so earlier usage is not included.
- **Answering is deliberately narrow**: the page only handles single-choice questions and yes/no approvals; multi-select, multi-question and a card collapsed on the computer stay on the computer.
- The session token totals come from the host's own counters; sessions whose
  logs are unavailable show `0 tok`.
- Inside a PhoneBox widget the page cannot be truly transparent: Android WebView
  paints the iframe canvas, so the page keeps a near-black `#121212` backdrop
  that blends with dark wallpapers. On a bright or photographic wallpaper the
  widget area is visible.
- Sessions untouched for `historyDays` are dropped from the page; their totals
  stay in the state file.

## Troubleshooting

| Symptom | Try |
|---|---|
| Tablet times out | Windows Firewall rule (above); same subnet; `/api/health` from the tablet's browser |
| Page opens but the widget stays empty | The URL needs the page token when the tablet is not loopback-mapped; re-run `make-page.mjs` |
| White sheet inside the widget | The page was loaded before the current CSS; reload the widget (switch pages or reopen PhoneBox) |
| Balance shows `—` | Sign in to the DeepSeek account in DSH, or store a `DEEPSEEK_API_KEY` credential |
| Spend stays `¥0.00` | The balance has not dropped yet; on the first day the ledger starts at the first sample — usage before it is not counted |
| No sessions | The host has no `sessionQuery`, or all logs are older than `DSH_PHONEBOX_DAYS` |
| Push cards stay empty | PhoneBox agent not running, or `DSH_PHONEBOX_PUSH=0`; check `dsh-phonebox: PhoneBox push failed` in the DSH log |
| Popup does not appear | The page polls every 2 seconds; reload the DSH window after install/update and check `clientSync.live` in `/api/health`; try `POST /api/prompt/test` first |
| Computer card stays after a tablet click | Reload the DSH window (the Web UI half may not have loaded, so the old 15-second head start is active); if you collapsed the card, answer on the computer |

## Development

- `index.js` — host plugin: web server, collectors, PhoneBox push.
- `client.js` — DSH Web UI half: applies a tablet answer to the native question card.
- `public/` — the page (`index.html`, `style.css`, `app.js`), plain ES modules.
- `scripts/` — page generation, firewall and adb helpers.
- `locale/`, `icon.svg`, `docs/DETAIL.md` — plugin-manager metadata and docs.

Page endpoints:

| Endpoint | Meaning |
|---|---|
| `GET /api/state` | the snapshot the page renders: `balance`, `today` (incl. `spent`, `sessionSpend`), `sessions` (incl. `workspace`, `unseen`), `prompts` and `clientSync` |
| `POST /api/seen/<sessionId>` | clears a session's unseen mark (the page does it when you tap a green row) |
| `POST /api/answer/<promptId>?option=<n>` | answers a mirrored prompt from the page (option index) |
| `POST /api/refresh` | rescan sessions and balance, push to PhoneBox |
| `POST /api/prompt/test` | loopback only: shows a demo question popup for two minutes (for testing the mirror) |
| `GET /phonebox-client/wait`, `POST /phonebox-client/ack` | internal to the DSH page half: long-poll tablet answers and report whether the native card accepted them |

Check the JavaScript with `node --check index.js client.js public/app.js`. The
plugin reads its files on every request, so page edits show up on reload; host
changes need the row to be reloaded (disable/enable in the plugin list), and
`client.js` changes need the DSH window to be reloaded.

## License

MIT — see [LICENSE](LICENSE).
