#!/usr/bin/env node
/**
 * Build the PhoneBox page file that shows this dashboard.
 *
 *   node scripts/make-page.mjs [--host <ip|127.0.0.1>] [--port 8799]
 *                             [--out phonebox-page.json] [--push]
 *
 * The token comes from $DSH_HOME/dsh-phonebox/state.json (written by the
 * plugin). Without --host the first non-loopback IPv4 address is used, which is
 * what a tablet on the same Wi-Fi needs. Use --host 127.0.0.1 together with
 * `adb reverse tcp:8799 tcp:8799` when the tablet is on USB.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
function option (name, fallback) {
  const index = args.indexOf('--' + name)
  if (index === -1) return fallback
  const value = args[index + 1]
  return value && !value.startsWith('--') ? value : true
}

const home = process.env.DSH_HOME || join(homedir(), '.dsh')
const statePath = join(home, 'dsh-phonebox', 'state.json')
let token = ''
try {
  token = String(JSON.parse(readFileSync(statePath, 'utf8')).token || '')
} catch {
  console.error(`cannot read ${statePath}; start DSH with the dsh-phonebox plugin first`)
  process.exit(1)
}
if (!token) {
  console.error(`no token in ${statePath}; start DSH with the dsh-phonebox plugin first`)
  process.exit(1)
}

const port = Number(option('port', 8799))
let host = option('host', '')
if (!host) {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list || []) {
      if (entry.family === 'IPv4' && !entry.internal) { host = entry.address; break }
    }
    if (host) break
  }
}
if (!host) host = '127.0.0.1'

const url = `http://${host}:${port}/?k=${encodeURIComponent(token)}`
const out = option('out', 'phonebox-page.json')

const pages = {
  phonebox: 'pages',
  version: 1,
  pages: [
    {
      title: 'DeepSeek Harness',
      icon: '🐋',
      widgets: [
        // transparent: drops the widget's card so only the dashboard's own
        // cards sit on the wallpaper.
        { type: 'html', x: 0, y: 0, w: 12, h: 8, options: { url, transparent: true } },
      ],
    },
    {
      title: 'DSH 小组件',
      icon: '🐋',
      widgets: [
        // 6×4: the page picks the compact layout by itself at this size; enlarge
        // the widget and it goes back to the full layout.
        { type: 'html', x: 0, y: 0, w: 6, h: 4, options: { url, transparent: true } },
      ],
    },
    {
      title: 'DSH 状态',
      icon: '🐋',
      widgets: [
        { type: 'push', x: 0, y: 0, w: 6, h: 4, options: { key: 'dsh', title: 'DeepSeek Harness', style: 'list' } },
        { type: 'push', x: 6, y: 0, w: 6, h: 3, options: { key: 'dsh-quota', title: '今日用量', style: 'auto' } },
        { type: 'inbox', x: 6, y: 3, w: 6, h: 5, options: {} },
      ],
    },
  ],
}

writeFileSync(out, JSON.stringify(pages, null, 2) + '\n', 'utf8')
console.log(`wrote ${out}`)
console.log(`dashboard URL: ${url}`)
if (host === '127.0.0.1') {
  console.log('USB: run  adb reverse tcp:8799 tcp:8799  first (scripts/adb-reverse.ps1)')
}
