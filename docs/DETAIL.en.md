# PhoneBox dashboard

DeepSeek Harness status on a tablet, without touching the work on the computer.

## What it shows

- **Account balance** from the DSH account (`deepseekAccount.getBalance`), with a
  `DEEPSEEK_API_KEY` fallback that calls the official balance endpoint.
- **Today's usage**: token counters from the session event stream, priced with
  DeepSeek's published CNY table (peak/valley windows, weekends, public
  holidays), split into input, cache hits and output.
- **Sessions** seen in the last days: working / idle / ended, model, token
  totals and last activity; the running session comes first and the list
  refreshes every five seconds.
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

- Only metadata is read: session titles, model names, token counters, times and
  the balance. Prompts, replies and tool arguments are never read, stored or
  sent.
- The page is read-only: no approvals, prompts or messages from the tablet.
- Spend is an estimate, not a bill; custom models are priced like Flash.
- Static page files are public on the configured port; `/api/state` needs the
  page token for non-loopback requests.
- Inside a PhoneBox widget the WebView paints the iframe canvas, so the page
  keeps a near-black backdrop instead of being truly transparent.
