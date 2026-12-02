/**
 * dsh-phonebox — a read-only DeepSeek Harness dashboard for PhoneBox.
 *
 * The plugin collects what the DSH host already knows about its sessions
 * (status, models, token usage) and the DeepSeek account balance, serves a
 * small tablet-friendly page on a local port, and pushes the same summary to
 * the PhoneBox agent's webhook API (`POST /api/push/<key>`, `POST /api/notify`).
 *
 * Nothing here reads prompts or replies: only event metadata, model names and
 * token counters leave the host.
 */
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-phonebox'

const HERE = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(HERE, 'public')

const DEFAULTS = {
  port: 8799,
  bind: '0.0.0.0',
  phoneboxUrl: 'http://127.0.0.1:8765',
  pushEnabled: true,
  pushKey: 'dsh',
  quotaKey: 'dsh-quota',
  notifyTurns: false,
  sessionsShown: 16,
  historyDays: 7,
  intervalSec: 20,
  refreshSec: 300,
}

const DAY_MS = 24 * 60 * 60 * 1000

// DeepSeek CNY prices per million tokens, [valley, peak] — the official table,
// applied the way DeepSeek bills: cache hits at the input price, everything
// else at the miss price, output at its own price.
const PRICING = {
  'deepseek-v4-pro': { hit: [0.15, 0.3], miss: [4.5, 9], out: [13.5, 27] },
  'deepseek-flash': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  'deepseek-v4-flash': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
}
const DEFAULT_PRICE = PRICING['deepseek-flash']
// Beijing peak windows: Monday–Friday (not a public holiday) 09:00–12:00 and
// 14:00–18:00. Weekends and public holidays bill at the valley price.
const PEAK_HOURS = [[9, 12], [14, 18]]
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
  '2026-10-06', '2026-10-07',
])

function dayKey (ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function dayStart (ts) {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function beijing (ts) {
  const d = new Date(ts + 8 * 3600 * 1000)
  return { day: d.toISOString().slice(0, 10), dow: d.getUTCDay(), hour: d.getUTCHours() }
}

function isPeak (ts) {
  const bj = beijing(ts)
  if (bj.dow === 0 || bj.dow === 6) return false
  if (HOLIDAYS.has(bj.day)) return false
  return PEAK_HOURS.some(([from, to]) => bj.hour >= from && bj.hour < to)
}

function priceFor (model) {
  const m = String(model || '').toLowerCase()
  for (const key of Object.keys(PRICING)) if (m.includes(key)) return PRICING[key]
  return DEFAULT_PRICE
}

function partsOf (usage) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  return {
    input: num(usage?.inputTokens),
    cache: num(usage?.cacheReadTokens),
    output: num(usage?.outputTokens),
  }
}

function costOf (model, usage, ts) {
  const p = priceFor(model)
  const k = isPeak(ts) ? 1 : 0
  const { input, cache, output } = partsOf(usage)
  return (cache / 1e6) * p.hit[k] + (input / 1e6) * p.miss[k] + (output / 1e6) * p.out[k]
}

function money (n) {
  return Number.isFinite(n) ? '¥' + n.toFixed(2) : '—'
}

function tokens (n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
  return String(Math.round(n))
}

function loopback (address) {
  if (typeof address !== 'string') return false
  const a = address.replace(/^::ffff:/i, '')
  return a === '::1' || a === '127.0.0.1' || a.startsWith('127.')
}

function json (res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function messageOf (error) {
  return error instanceof Error ? error.message : String(error)
}

function emptyToday (day) {
  return { day, input: 0, cache: 0, output: 0, tokens: 0, cost: 0 }
}

export function apply (ctx, config = {}) {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  const stateDir = join(home, 'dsh-phonebox')
  const statePath = join(stateDir, 'state.json')
  const sessionsRoot = join(home, 'sessions')

  const settings = { ...DEFAULTS }
  for (const key of Object.keys(DEFAULTS)) {
    const value = config?.[key]
    if (value !== undefined && value !== null && typeof value === typeof DEFAULTS[key]) settings[key] = value
  }
  // Environment overrides keep the plugin configurable without a Config schema.
  const bool = (raw) => /^(1|true|on|yes)$/i.test(raw)
  const ENV_SETTINGS = {
    port: ['DSH_PHONEBOX_PORT', Number],
    bind: ['DSH_PHONEBOX_BIND', String],
    phoneboxUrl: ['DSH_PHONEBOX_URL', String],
    pushEnabled: ['DSH_PHONEBOX_PUSH', bool],
    pushKey: ['DSH_PHONEBOX_PUSH_KEY', String],
    quotaKey: ['DSH_PHONEBOX_QUOTA_KEY', String],
    notifyTurns: ['DSH_PHONEBOX_NOTIFY', bool],
    sessionsShown: ['DSH_PHONEBOX_SESSIONS', Number],
    historyDays: ['DSH_PHONEBOX_DAYS', Number],
    intervalSec: ['DSH_PHONEBOX_INTERVAL', Number],
    refreshSec: ['DSH_PHONEBOX_REFRESH', Number],
  }
  for (const [key, [env, parse]] of Object.entries(ENV_SETTINGS)) {
    const raw = process.env[env]
    if (raw === undefined || raw === '') continue
    const value = parse(raw)
    if (typeof value === typeof DEFAULTS[key] && (typeof value !== 'number' || Number.isFinite(value))) {
      settings[key] = value
    }
  }
  const intervalMs = Math.max(5, Number(settings.intervalSec) || 20) * 1000
  const refreshMs = Math.max(60, Number(settings.refreshSec) || 300) * 1000
  const shownCount = Math.max(4, Number(settings.sessionsShown) || 16)

  /** @type {{version:number, token:string, cache:Record<string, any>}} */
  const state = { version: 1, token: '', cache: {} }
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.token === 'string' && parsed.token.length >= 32) state.token = parsed.token
      if (parsed.cache && typeof parsed.cache === 'object') state.cache = parsed.cache
    }
  } catch { /* first run */ }
  if (!state.token) state.token = randomBytes(24).toString('hex')

  let saveTimer = 0
  function saveState () {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = 0
      try {
        mkdirSync(stateDir, { recursive: true })
        const temporary = `${statePath}.tmp`
        writeFileSync(temporary, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
        renameSync(temporary, statePath)
      } catch (error) {
        ctx.logger?.warn?.(`dsh-phonebox: cannot save state: ${messageOf(error)}`)
      }
    }, 3000)
    saveTimer.unref?.()
  }

  // ── collected model ────────────────────────────────────────────────────
  const sessions = new Map()
  const files = new Map()
  const statuses = new Map()
  let startedAt = Date.now()
  let lastPushAt = 0
  let lastPushHash = ''
  let pushError = null
  let balance = { amount: null, currency: 'CNY', recharge: null, bonus: null, at: 0, error: null }
  let scanBusy = false

  function shortId (id) {
    return String(id).replace(/^session-/, '').slice(0, 8)
  }

  function nowDay () {
    return dayKey(Date.now())
  }

  function ensure (id) {
    let record = sessions.get(id)
    if (record) return record
    const cached = state.cache[id]
    record = {
      id,
      title: typeof cached?.title === 'string' ? cached.title : '',
      model: typeof cached?.model === 'string' ? cached.model : '',
      status: 'idle',
      live: false,
      lastAt: Number(cached?.lastAt) || 0,
      total: Number(cached?.total) || 0,
      cost: Number(cached?.cost) || 0,
      readKey: '',
      today: emptyToday(nowDay()),
    }
    sessions.set(id, record)
    return record
  }

  function rollDay () {
    const key = nowDay()
    for (const record of sessions.values()) {
      if (record.today.day !== key) record.today = emptyToday(key)
    }
  }

  function remember (record) {
    state.cache[record.id] = {
      title: record.title,
      model: record.model,
      total: record.total,
      cost: record.cost,
      lastAt: record.lastAt,
    }
  }

  function addUsage (record, usage, ts, model) {
    const parts = partsOf(usage)
    const cost = costOf(model, usage, ts)
    const total = parts.input + parts.cache + parts.output
    record.model = model || record.model
    record.total += total
    record.cost += cost
    const key = nowDay()
    if (ts >= dayStart(Date.now()) && ts < dayStart(Date.now()) + DAY_MS) {
      if (record.today.day !== key) record.today = emptyToday(key)
      record.today.input += parts.input
      record.today.cache += parts.cache
      record.today.output += parts.output
      record.today.tokens += total
      record.today.cost += cost
    }
    remember(record)
    saveState()
  }

  function noteTitle (record, event) {
    const data = event?.data
    if (!data || typeof data !== 'object') return
    if (typeof data.title === 'string' && data.title.trim()) record.title = data.title.trim().slice(0, 120)
  }

  function onSessionEvent (session, event) {
    if (!session || !event) return
    const id = typeof session.id === 'string' ? session.id : ''
    if (!id) return
    rollDay()
    const record = ensure(id)
    record.live = true
    const time = Number(event.time) || Date.now()
    if (time > record.lastAt) record.lastAt = time
    const type = String(event.type || '')
    if (type === 'assistant/message') {
      if (event.data?.usage) {
        addUsage(record, event.data.usage, time, event.data?.message?.source?.model || record.model)
      }
      return
    }
    if (type === 'turn/start') {
      record.status = 'working'
      return
    }
    if (type === 'turn/end') {
      record.status = 'idle'
      if (settings.notifyTurns && event.data?.reason?.kind === 'completed') {
        void notify(`会话结束：${record.title || shortId(id)}`, 'ok')
      }
      return
    }
    if (type === 'session/title' || type === 'title') {
      noteTitle(record, event)
      remember(record)
      saveState()
      return
    }
    if (type === 'session/start' || type === 'thread/start') record.lastAt = time
  }

  // ── host reads ─────────────────────────────────────────────────────────
  function service (key) {
    try { return typeof ctx.get === 'function' ? ctx.get(key) : null } catch { return null }
  }

  function liveSession (id) {
    try { return ctx.sessions?.get?.(id) ?? null } catch { return null }
  }

  async function readEvents (id) {
    const live = liveSession(id)
    if (live && typeof live.snapshotEvents === 'function') {
      try { return live.snapshotEvents() } catch { /* fall through */ }
    }
    const query = service('sessionQuery')
    if (query && typeof query.readSession === 'function') {
      try {
        const snapshot = await query.readSession(id)
        return Array.isArray(snapshot?.events) ? snapshot.events : null
      } catch { return null }
    }
    return null
  }

  async function readTitle (id) {
    const live = liveSession(id)
    const title = service('sessionTitle')
    if (live && title && typeof title.get === 'function') {
      try {
        const snapshot = title.get(live)
        const text = typeof snapshot === 'string' ? snapshot : (snapshot?.title || snapshot?.text)
        if (text && String(text).trim()) return String(text).trim().slice(0, 120)
      } catch { /* ignore */ }
    }
    const query = service('sessionQuery')
    if (query && typeof query.readTitle === 'function') {
      try {
        const snapshot = await query.readTitle(id)
        const text = snapshot?.title || snapshot?.text
        if (text && String(text).trim()) return String(text).trim().slice(0, 120)
      } catch { /* ignore */ }
    }
    return ''
  }

  function withinToday (ts) {
    const start = dayStart(Date.now())
    return ts >= start && ts < start + DAY_MS
  }

  /** Recompute one session from its full event list (no double counting). */
  async function recount (id, record) {
    const events = await readEvents(id)
    if (!events) return false
    const today = emptyToday(nowDay())
    let total = 0
    let cost = 0
    let model = record.model
    let lastAt = record.lastAt
    let status = record.status
    let title = record.title
    for (const event of events) {
      if (!event) continue
      const time = Number(event.time) || 0
      if (time > lastAt) lastAt = time
      const type = String(event.type || '')
      if (type === 'assistant/message' && event.data?.usage) {
        const eventModel = event.data?.message?.source?.model || model
        if (eventModel) model = eventModel
        const parts = partsOf(event.data.usage)
        const usageCost = costOf(eventModel, event.data.usage, time)
        const usageTokens = parts.input + parts.cache + parts.output
        total += usageTokens
        cost += usageCost
        if (withinToday(time)) {
          today.input += parts.input
          today.cache += parts.cache
          today.output += parts.output
          today.tokens += usageTokens
          today.cost += usageCost
        }
      } else if (type === 'turn/start') {
        status = 'working'
      } else if (type === 'turn/end') {
        status = 'idle'
      } else if (type === 'session/title' || type === 'title') {
        const data = event.data
        if (data && typeof data.title === 'string' && data.title.trim()) title = data.title.trim().slice(0, 120)
      }
    }
    record.total = total
    record.cost = cost
    record.model = model
    record.lastAt = lastAt
    record.title = title
    record.today = today
    if (!record.live) record.status = status
    remember(record)
    return true
  }

  // ── session file index (activity times) ────────────────────────────────
  async function scanFiles () {
    const found = new Map()
    let days
    try { days = await readdir(sessionsRoot, { withFileTypes: true }) } catch { return found }
    for (const day of days) {
      if (!day.isDirectory()) continue
      let entries
      try { entries = await readdir(join(sessionsRoot, day.name), { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const dir = join(sessionsRoot, day.name, entry.name)
        let names
        try { names = await readdir(dir) } catch { continue }
        const log = names.find((n) => n.startsWith('session.') && n.includes('.jsonl'))
        if (!log) continue
        try {
          const info = await stat(join(dir, log))
          found.set(entry.name, { mtime: info.mtimeMs, size: info.size })
        } catch { /* vanished */ }
      }
    }
    return found
  }

  async function refreshSessions () {
    if (scanBusy) return
    scanBusy = true
    try {
      const scanned = await scanFiles()
      files.clear()
      for (const [id, info] of scanned) files.set(id, info)
      const query = service('sessionQuery')
      let records = []
      if (query && typeof query.listSessions === 'function') {
        try { records = await query.listSessions() } catch { records = [] }
      }
      const live = (() => { try { return ctx.sessions?.list?.() ?? [] } catch { return [] } })()
      const liveIds = new Set(live.map((s) => s?.id).filter(Boolean))
      const now = Date.now()
      const since = now - Math.max(1, Number(settings.historyDays) || 3) * DAY_MS
      const ids = [...liveIds]
      for (const record of records) {
        const id = record?.header?.id
        if (id) ids.push(id)
      }
      const ranked = [...new Set(ids)].sort((a, b) => (files.get(b)?.mtime ?? 0) - (files.get(a)?.mtime ?? 0))
      const keep = ranked
        .filter((id) => liveIds.has(id) || (files.get(id)?.mtime ?? 0) >= since)
        .slice(0, shownCount + 8)
      for (const id of keep) {
        const record = ensure(id)
        record.live = liveIds.has(id)
        const info = files.get(id)
        if (info && info.mtime > record.lastAt) record.lastAt = info.mtime
        if (record.live) {
          const status = statuses.get(id)
          if (status === 'running' || status === 'idle') record.status = status === 'running' ? 'working' : 'idle'
        }
        if (!record.title) record.title = await readTitle(id)
        const key = info ? `${Math.round(info.mtime)}:${info.size}` : ''
        // Read a session's log when it is live, when it was touched today, or
        // when this process has not read it yet (so older rows show real totals).
        const needsRead = record.live ||
          (info && (info.mtime >= dayStart(now) || record.readKey === '' || record.readKey !== key))
        if (needsRead) {
          const ok = await recount(id, record)
          if (ok) record.readKey = key || 'live'
        }
      }
      for (const [id, record] of sessions) {
        if (keep.includes(id) || record.live) continue
        sessions.delete(id)
      }
      saveState()
    } catch (error) {
      ctx.logger?.warn?.(`dsh-phonebox: session scan failed: ${messageOf(error)}`)
    } finally {
      scanBusy = false
    }
  }

  // ── balance ────────────────────────────────────────────────────────────
  function numOf (value) {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }

  function currencyOf (wallet) {
    return String(wallet?.currency || 'CNY').toUpperCase()
  }

  async function balanceFromAccount () {
    const account = service('deepseekAccount')
    if (!account || typeof account.getBalance !== 'function') return null
    const result = await account.getBalance({
      version: String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || '') || 'unknown',
      locale: String(process.env.DSH_LOCALE || '') || 'zh_CN',
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    })
    if (!result || result.status !== 'ready') return null
    const recharge = Array.isArray(result.value) ? result.value : []
    const bonus = Array.isArray(result.bonusWallets) ? result.bonusWallets : []
    const wallets = recharge.concat(bonus).filter((w) => w && numOf(w.balance) !== null)
    if (wallets.length === 0) return null
    const nonzero = wallets.filter((w) => Number(w.balance) > 0)
    const pick = nonzero.find((w) => currencyOf(w) === 'CNY') || nonzero[0] ||
      wallets.find((w) => currencyOf(w) === 'CNY') || wallets[0]
    const currency = currencyOf(pick)
    const sum = (list) => list
      .filter((w) => w && currencyOf(w) === currency && numOf(w.balance) !== null)
      .reduce((total, w) => total + Number(w.balance), 0)
    const rechargeSum = sum(recharge)
    const bonusSum = sum(bonus)
    return {
      amount: Number((rechargeSum + bonusSum).toFixed(6)),
      currency,
      recharge: Number(rechargeSum.toFixed(6)),
      bonus: Number(bonusSum.toFixed(6)),
      at: Date.now(),
      error: null,
    }
  }

  async function balanceFromApiKey () {
    const credentials = service('credentials')
    if (!credentials || typeof credentials.resolve !== 'function') return null
    const credential = await credentials.resolve('DEEPSEEK_API_KEY')
    const key = credential?.value
    if (!key) return null
    const response = await fetch('https://api.deepseek.com/user/balance', {
      headers: { authorization: 'Bearer ' + key },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const data = await response.json()
    const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : []
    if (infos.length === 0) return null
    const pick = infos.find((i) => i?.currency === 'CNY' && Number(i.total_balance) > 0) ||
      infos.find((i) => Number(i.total_balance) > 0) ||
      infos.find((i) => i?.currency === 'CNY') || infos[0]
    const amount = numOf(pick?.total_balance)
    if (amount === null) return null
    return {
      amount,
      currency: String(pick.currency || 'CNY'),
      recharge: numOf(pick.topped_up_balance),
      bonus: numOf(pick.granted_balance),
      at: Date.now(),
      error: null,
    }
  }

  let balanceBusy = false
  async function refreshBalance () {
    if (balanceBusy) return
    balanceBusy = true
    try {
      let next = null
      let error = null
      try {
        next = await balanceFromAccount()
      } catch (err) {
        error = messageOf(err)
      }
      if (!next) {
        try {
          next = await balanceFromApiKey()
          if (!next && !error) error = '没有可用的 DeepSeek 账户登录或 API key'
        } catch (err) {
          error = error ? `${error}; ${messageOf(err)}` : messageOf(err)
        }
      }
      if (next) balance = next
      else balance = { ...balance, error }
    } finally {
      balanceBusy = false
    }
  }

  // ── PhoneBox webhooks ──────────────────────────────────────────────────
  async function post (path, body) {
    if (!settings.pushEnabled) return
    const base = String(settings.phoneboxUrl || '').replace(/\/+$/, '')
    if (!/^https?:\/\//i.test(base)) return
    try {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      pushError = null
    } catch (error) {
      const message = messageOf(error)
      if (message !== pushError) {
        pushError = message
        ctx.logger?.warn?.(`dsh-phonebox: PhoneBox push failed: ${message}`)
      }
    }
  }

  function statusText (record) {
    if (record.status === 'working') return '运行中'
    return record.live ? '空闲' : '已结束'
  }

  function topSessions () {
    const list = [...sessions.values()].filter((r) => r.total > 0 || r.title || r.live)
    list.sort((a, b) => {
      const aw = a.status === 'working' ? 1 : 0
      const bw = b.status === 'working' ? 1 : 0
      if (aw !== bw) return bw - aw
      return (b.lastAt || 0) - (a.lastAt || 0)
    })
    return list.slice(0, shownCount)
  }

  function todayTotals () {
    rollDay()
    const totals = emptyToday(nowDay())
    for (const record of sessions.values()) {
      if (record.today.day !== totals.day) continue
      totals.input += record.today.input
      totals.cache += record.today.cache
      totals.output += record.today.output
      totals.tokens += record.today.tokens
      totals.cost += record.today.cost
    }
    return totals
  }

  function workingCount () {
    return [...sessions.values()].filter((r) => r.live && r.status === 'working').length
  }

  async function pushNow (force = false) {
    if (!settings.pushEnabled) return
    const today = todayTotals()
    const shown = topSessions()
    const working = workingCount()
    const hash = createHash('sha1').update(JSON.stringify({
      working,
      cost: Math.round(today.cost * 1000),
      balance: balance.amount,
      ids: shown.map((r) => `${r.id}:${r.status}:${Math.round(r.total)}`),
    })).digest('hex')
    if (!force && hash === lastPushHash && Date.now() - lastPushAt < 5 * 60_000) return
    lastPushHash = hash
    lastPushAt = Date.now()
    await post(`/api/push/${encodeURIComponent(settings.pushKey)}`, {
      title: 'DeepSeek Harness',
      value: working > 0 ? `运行中 ${working}` : '空闲',
      sub: `余额 ${money(balance.amount)} · 今日 ${money(today.cost)}`,
      items: shown.map((record) => ({
        label: record.title || shortId(record.id),
        value: `${statusText(record)} · ${tokens(record.total)} tok`,
        level: record.status === 'working' ? 'warn' : 'ok',
      })),
      level: working > 0 ? 'warn' : 'ok',
    })
    await post(`/api/push/${encodeURIComponent(settings.quotaKey)}`, {
      title: '今日用量',
      value: money(today.cost),
      sub: `余额 ${money(balance.amount)} · ${tokens(today.tokens)} tok`,
      level: 'ok',
    })
  }

  async function notify (text, level = 'ok') {
    await post('/api/notify', { title: 'DeepSeek Harness', text, level, seconds: 6 })
  }

  // ── HTTP surface ───────────────────────────────────────────────────────
  function snapshot () {
    const today = todayTotals()
    const list = topSessions()
    return {
      ok: true,
      at: Date.now(),
      startedAt,
      balance: { ...balance },
      today: {
        day: today.day,
        cost: Number(today.cost.toFixed(6)),
        input: today.input,
        cache: today.cache,
        output: today.output,
        tokens: today.tokens,
        sessions: [...sessions.values()].filter((r) => r.today.day === today.day && (r.today.tokens > 0 || r.today.cost > 0)).length,
        peak: isPeak(Date.now()),
      },
      counts: { working: workingCount(), live: [...sessions.values()].filter((r) => r.live).length, shown: list.length },
      push: { enabled: settings.pushEnabled, error: pushError, at: lastPushAt },
      sessions: list.map((record) => ({
        id: record.id,
        short: shortId(record.id),
        title: record.title || shortId(record.id),
        model: record.model,
        status: record.status,
        live: record.live,
        lastAt: record.lastAt,
        tokens: record.total,
        cost: Number(record.cost.toFixed(6)),
        todayTokens: record.today.tokens,
        todayCost: Number(record.today.cost.toFixed(6)),
      })),
    }
  }

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
  }

  function allowed (req, url) {
    if (loopback(req.socket?.remoteAddress)) return true
    const provided = url.searchParams.get('k') || req.headers['x-dsh-phonebox-token']
    if (typeof provided !== 'string' || provided.length === 0) return false
    const a = Buffer.from(provided)
    const b = Buffer.from(state.token)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  async function handle (req, res) {
    const url = new URL(req.url || '/', 'http://localhost')
    try {
      if (url.pathname === '/api/health') {
        json(res, 200, {
          ok: true,
          name,
          at: Date.now(),
          port: Number(settings.port),
          bind: settings.bind,
          phonebox: settings.phoneboxUrl,
          tokenRequired: !loopback(req.socket?.remoteAddress),
          push: pushError,
        })
        return
      }
      // Static assets are public (they carry no data); the state endpoints need
      // the page token when the request arrives from another machine.
      const isStatic = url.pathname === '/' || /\.(?:html|css|js|svg|png|ico)$/i.test(url.pathname)
      if (!isStatic && !allowed(req, url)) {
        json(res, 401, { ok: false, error: 'token required' })
        return
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204)
        res.end()
        return
      }
      if (url.pathname === '/api/state') {
        json(res, 200, snapshot())
        return
      }
      if (url.pathname === '/api/refresh') {
        await Promise.all([refreshSessions(), refreshBalance()])
        await pushNow(true)
        json(res, 200, snapshot())
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        json(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      const file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
      if (!/^[\w.-]+$/.test(file)) {
        json(res, 404, { ok: false, error: 'not found' })
        return
      }
      let content
      try {
        content = await readFile(join(PUBLIC_DIR, file))
      } catch {
        json(res, 404, { ok: false, error: 'not found' })
        return
      }
      const ext = file.slice(file.lastIndexOf('.'))
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'cache-control': 'no-cache',
      })
      res.end(content)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-phonebox: request failed: ${messageOf(error)}`)
      if (!res.headersSent) json(res, 500, { ok: false, error: messageOf(error) })
      else res.end()
    }
  }

  let server = null
  let boundPort = 0
  function startServer () {
    return new Promise((resolve) => {
      const created = createServer(handle)
      let settled = false
      created.on('error', (error) => {
        if (!settled) {
          settled = true
          ctx.logger?.warn?.(`dsh-phonebox: cannot listen on ${settings.bind}:${settings.port}: ${messageOf(error)}`)
          try { created.close() } catch { /* ignore */ }
          resolve(false)
          return
        }
        ctx.logger?.warn?.(`dsh-phonebox: server error: ${messageOf(error)}`)
      })
      created.listen(Number(settings.port) || DEFAULTS.port, settings.bind, () => {
        settled = true
        server = created
        const address = created.address()
        boundPort = address && typeof address === 'object' ? address.port : Number(settings.port)
        resolve(true)
      })
    })
  }

  async function stopServer () {
    const current = server
    server = null
    if (!current) return
    await new Promise((resolve) => {
      let done = false
      const finish = () => { if (!done) { done = true; resolve() } }
      current.close(finish)
      setTimeout(finish, 500)
    })
  }

  // ── lifecycle ──────────────────────────────────────────────────────────
  let disposed = false
  const timers = []
  const disposers = []

  function every (ms, run) {
    const timer = setInterval(() => {
      if (disposed) return
      try { void run() } catch (error) { ctx.logger?.warn?.(`dsh-phonebox: ${messageOf(error)}`) }
    }, ms)
    timer.unref?.()
    timers.push(timer)
  }

  function subscribe () {
    const listen = (event, handler) => {
      try { disposers.push(ctx.on(event, handler)) } catch { /* not available */ }
    }
    listen('session/event', (session, event) => {
      try { onSessionEvent(session, event) } catch (error) {
        ctx.logger?.warn?.(`dsh-phonebox: event failed: ${messageOf(error)}`)
      }
    })
    listen('agent/status', (payload) => {
      const id = payload?.agent?.id
      if (typeof id !== 'string') return
      statuses.set(id, payload.status)
      const record = sessions.get(id)
      if (record) record.status = payload.status === 'running' ? 'working' : 'idle'
    })
    listen('agent/created', () => { void refreshSessions() })
    listen('agent/disposed', () => { void refreshSessions() })
  }

  ctx.effect(() => {
    void (async () => {
      startedAt = Date.now()
      subscribe()
      await refreshBalance()
      await refreshSessions()
      const ok = await startServer()
      if (ok) {
        ctx.logger?.info?.(`dsh-phonebox: dashboard listening on ${settings.bind}:${boundPort}`)
        void pushNow(true)
      }
      every(Math.max(3000, intervalMs / 2), () => { void pushNow(false) })
      every(refreshMs, async () => {
        await refreshSessions()
        await refreshBalance()
      })
      every(60_000, () => { void refreshBalance() })
      every(30_000, () => saveState())
    })()
    return () => {
      disposed = true
      for (const timer of timers) clearInterval(timer)
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore */ }
      }
      saveState()
      void stopServer()
    }
  }, 'dsh-phonebox: dashboard')

  ctx.on('dispose', () => { void stopServer() })
}
