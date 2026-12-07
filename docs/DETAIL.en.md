# PhoneBox dashboard

DeepSeek Harness status on a tablet, without touching the work on the computer.

## What it shows

- **Account balance** from the DSH account (`deepseekAccount.getBalance`), with a
  `DEEPSEEK_API_KEY` fallback that calls the official balance endpoint.
- **Today's spend from the balance ledger**: the balance is read when the day
  starts and every observed drop is added up (the way `dsh-whale-widget` books
  costs); a top-up is not negative spend. On the first day the ledger starts at
  the first balance sample, and the card shows that start time. A small line next
  to the big number shows the running session's share of the drops
  (`本次会话 +¥1.00`, approximate — the balance has no per-session detail).
- **Today's tokens** from the session event counters (input / cache hit /
  output), for reference only — the spend no longer uses a price table.
- **Sessions** seen in the last days: title, workspace, model, working / idle /
  ended, token totals and last activity; the running session comes first with a
  faint dark-orange pulse, a finished-but-unviewed one pulses dark green until
  tapped, polled every two seconds.
- **Prompt mirror**: when the Harness waits for a question answer or an
  approval, the page shows the same options. With the DSH Web UI half
  (`client.js`) loaded, a question is one request seen twice: the native
  computer card and the tablet popup both settle that card, the tablet answer is
  applied through `pending.answer()`, and whichever side is clicked first makes
  the other disappear. Approvals keep the 15-second phone head start; without
  the Web UI half questions use that fallback too. Multi-select and
  multi-question prompts stay on the computer; a card you collapsed on the
  computer cannot be reached from the tablet.
- **PhoneBox push**: the same summary goes to the `dsh` and `dsh-quota` pushed
  values, so native cards and notifications work without the page.

## Using it

1. The plugin listens on `0.0.0.0:8799`. On the same network open
   `http://<pc-ip>:8799/?k=<token>`; the token is in
   `$DSH_HOME/dsh-phonebox/state.json`. Generate the page file with
   `node scripts/make-page.mjs`.
2. On USB, run `scripts/adb-reverse.ps1` and generate the USB page file with
   `node scripts/make-page.mjs --host 127.0.0.1 --out phonebox-page-usb.json`.
3. Import the generated `phonebox-page.json` through PhoneBox **Pages ›
   Import**. You get a full page, a 6×4 compact widget page and a native-card
   page.
4. A widget added by hand only needs the URL (plus the page token when the
   tablet does not go through loopback) and **No card background** for the
   "cards only" look.

The layout follows the widget size: at two cells high it is one row of four
cards; three cells adds the small second line under each value; four cells and
taller fill the rest with session rows (up to `sessionsShown`). `?compact=1` and
`?compact=0` force one layout.

## Privacy and limits

- Only metadata is read: session titles, workspace folder names, model names,
  token counters, times and the balance. Prompts, replies and tool arguments are
  never read, stored or sent.
- The page is not fully read-only: questions and approvals can be answered from
  it; everything else stays on the computer. Synchronized questions use the DSH
  Web UI half `client.js`, which loads with the DSH window, so reload that window
  once after installing or updating the plugin.
- Spend follows the whole account balance (including usage outside DSH) and
  cannot be split per session; without a readable balance the card stays `—`.
- Static page files are public on the configured port; `/api/state` needs the
  page token for non-loopback requests.
- Inside a PhoneBox widget the WebView paints the iframe canvas, so the page
  keeps a near-black backdrop instead of being truly transparent.
