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
  allowAnswers: true,
  answerWaitMs: 15000,
  sessionsShown: 16,
  historyDays: 7,
  intervalSec: 20,
  refreshSec: 300,
}

const DAY_MS = 24 * 60 * 60 * 1000

function dayKey (ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function dayStart (ts) {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function partsOf (usage) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  return {
    input: num(usage?.inputTokens),
    cache: num(usage?.cacheReadTokens),
    output: num(usage?.outputTokens),
  }
}

/** Last turn boundary in an event list: open turn means running, end means idle. */
function boundaryStatus (events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const type = events[i]?.type
    if (type === 'turn/end') return 'idle'
    if (type === 'turn/start') return 'working'
  }
  return null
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

/** Last path segment of a session's working directory. */
function workspaceName (path) {
  if (typeof path !== 'string' || !path) return ''
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  const name = parts[parts.length - 1] || ''
  return name.length > 28 ? name.slice(0, 27) + '…' : name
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
  return { day, input: 0, cache: 0, output: 0, tokens: 0, spent: 0 }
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
    allowAnswers: ['DSH_PHONEBOX_ANSWERS', bool],
    answerWaitMs: ['DSH_PHONEBOX_ANSWER_WAIT_MS', Number],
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

  /** @type {{version:number, token:string, cache:Record<string, any>, firstSeenAt:number|null, ledger:null|{day:string, opening:number, last:number, spent:number, startedAt:number, source:'day'|'install'}}} */
  const state = { version: 1, token: '', cache: {}, firstSeenAt: null, ledger: null }
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.token === 'string' && parsed.token.length >= 32) state.token = parsed.token
      if (parsed.cache && typeof parsed.cache === 'object') state.cache = parsed.cache
      if (Number.isFinite(Number(parsed.firstSeenAt))) state.firstSeenAt = Number(parsed.firstSeenAt)
      const ledger = parsed.ledger
      if (ledger && typeof ledger === 'object' && typeof ledger.day === 'string' &&
        Number.isFinite(Number(ledger.opening)) && Number.isFinite(Number(ledger.last)) &&
        Number.isFinite(Number(ledger.spent)) && Number.isFinite(Number(ledger.startedAt))) {
        state.ledger = {
          day: ledger.day,
          opening: Number(ledger.opening),
          last: Number(ledger.last),
          spent: Number(ledger.spent),
          startedAt: Number(ledger.startedAt),
          source: ledger.source === 'install' ? 'install' : 'day',
        }
      }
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
  const prompts = new Map()
  const pendingCalls = new Map()
  let promptSeq = 0
  const files = new Map()
  let startedAt = Date.now()
  let lastPushAt = 0
  let lastPushHash = ''
  let pushError = null
  let balance = { amount: null, currency: 'CNY', recharge: null, bonus: null, at: 0, error: null }
  let scanBusy = false
  let lastPageSeen = 0

  // ── desktop client bridge ──────────────────────────────────────────────
  // The Web GUI client half long-polls this route. While it is connected a
  // question stays with the Harness' own answer UI: the desktop card and the
  // tablet popup both settle the same request, so whichever is clicked first
  // wins and the other side disappears.
  let clientSeenAt = 0
  let clientSeq = 0
  const clientAnswers = []
  const clientWaiters = new Set()
  const CLIENT_BASE = '/phonebox-client'

  // ── daily balance ledger ───────────────────────────────────────────────
  // Today's spend is the sum of the drops observed in the account balance
  // since the day started, the way dsh-whale-widget keeps its books: a top-up
  // (a rise) is not negative spend and does not reduce the day's total.
  function ledgerForToday () {
    return state.ledger && state.ledger.day === nowDay() ? state.ledger : null
  }

  function startLedger (amount, at) {
    const first = state.firstSeenAt === null
    if (first) state.firstSeenAt = at
    state.ledger = {
      day: nowDay(),
      opening: amount,
      last: amount,
      spent: 0,
      startedAt: at,
      source: first ? 'install' : 'day',
    }
    saveState()
  }

  function observeBalance (amount, at) {
    if (!Number.isFinite(amount)) return
    const ledger = ledgerForToday()
    if (!ledger) {
      startLedger(amount, at)
      return
    }
    const drop = ledger.last - amount
    if (drop > 0) {
      ledger.spent = Number((ledger.spent + drop).toFixed(6))
      // Attribute the drop to the sessions that were recently active: the
      // agent may report "idle" while a tool runs, and a drop always belongs to
      // whatever kept the account busy. Several sessions split it evenly.
      const day = nowDay()
      const liveAll = [...sessions.values()].filter((r) => r.live)
      const recent = liveAll.filter((r) => r.status === 'working' || Date.now() - (r.lastAt || 0) < 10 * 60_000)
      const running = recent.length > 0 ? recent : liveAll
      if (running.length > 0) {
        const share = drop / running.length
        for (const record of running) {
          if (!record.today || record.today.day !== day) record.today = emptyToday(day)
          record.today.spent = Number(((record.today.spent || 0) + share).toFixed(6))
          remember(record)
        }
      }
    }
    ledger.last = amount
    saveState()
  }

  function todaySpend () {
    const ledger = ledgerForToday()
    if (!ledger) return null
    return Number(ledger.spent.toFixed(6))
  }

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
      cwd: typeof cached?.cwd === 'string' ? cached.cwd : '',
      status: 'idle',
      live: false,
      unseen: false,
      unseenAt: 0,
      lastAt: Number(cached?.lastAt) || 0,
      total: Number(cached?.total) || 0,
      readKey: '',
      today: emptyToday(nowDay()),
    }
    sessions.set(id, record)
    if (cached?.spentDay === nowDay() && Number.isFinite(Number(cached?.spent))) {
      record.today.spent = Number(cached.spent)
    }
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
      cwd: record.cwd,
      total: record.total,
      lastAt: record.lastAt,
      spent: record.today.spent || 0,
      spentDay: record.today.day,
    }
  }

  function addUsage (record, usage, ts, model) {
    const parts = partsOf(usage)
    const total = parts.input + parts.cache + parts.output
    record.model = model || record.model
    record.total += total
    const key = nowDay()
    if (ts >= dayStart(Date.now()) && ts < dayStart(Date.now()) + DAY_MS) {
      if (record.today.day !== key) record.today = emptyToday(key)
      record.today.input += parts.input
      record.today.cache += parts.cache
      record.today.output += parts.output
      record.today.tokens += total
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
      record.unseen = false
      record.unseenAt = 0
      return
    }
    if (type === 'turn/end') {
      const wasWorking = record.status === 'working'
      record.status = 'idle'
      if (wasWorking) {
        record.unseen = true
        record.unseenAt = time
      }
      if (settings.notifyTurns && event.data?.reason?.kind === 'completed') {
        void notify(`会话结束：${record.title || shortId(id)}`, 'ok')
      }
      return
    }
    if (type === 'user/message') {
      // Replying to the session on the computer counts as looking at it.
      record.unseen = false
      record.unseenAt = 0
      return
    }
    if (type === 'session/title' || type === 'title') {
      noteTitle(record, event)
      remember(record)
      saveState()
      return
    }
    if (type === 'tool/call') {
      const callId = event.data?.callId
      if (callId) {
        const map = pendingCalls.get(id) || new Map()
        map.set(callId, { name: String(event.data?.name || ''), at: time })
        pendingCalls.set(id, map)
      }
      return
    }
    if (type === 'tool/result') {
      // The mirrored prompt for this tool call is answered (or cancelled).
      const callId = event.data?.message?.source?.callId
      if (callId) {
        pendingCalls.get(id)?.delete(callId)
        for (const [promptId, prompt] of prompts) {
          if (prompt.callId === callId) prompts.delete(promptId)
        }
      }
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
    // Balance-attributed spend is not in the event log; keep it across recounts.
    const previousSpend = record.today && record.today.day === today.day ? (record.today.spent || 0) : 0
    let total = 0
    let model = record.model
    let lastAt = record.lastAt
    let status = record.status
    let title = record.title
    let cwd = record.cwd
    for (const event of events) {
      if (!event) continue
      const time = Number(event.time) || 0
      if (time > lastAt) lastAt = time
      const type = String(event.type || '')
      if (type === 'assistant/message' && event.data?.usage) {
        const eventModel = event.data?.message?.source?.model || model
        if (eventModel) model = eventModel
        const parts = partsOf(event.data.usage)
        const usageTokens = parts.input + parts.cache + parts.output
        total += usageTokens
        if (withinToday(time)) {
          today.input += parts.input
          today.cache += parts.cache
          today.output += parts.output
          today.tokens += usageTokens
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
    record.model = model
    record.lastAt = lastAt
    record.title = title
    record.cwd = cwd
    // A stale log that ends mid-turn must not read as "running" forever.
    if (status === 'working' && !record.live && Date.now() - lastAt > 60 * 60_000) status = 'idle'
    today.spent = previousSpend
    record.today = today
    // The event log is authoritative only for cold sessions; a live session's
    // status follows its last turn boundary.
    record.status = record.live ? (boundaryStatus(events) || record.status) : 'idle'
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
      let live = []
      let liveKnown = false
      try {
        live = ctx.sessions?.list?.() ?? []
        liveKnown = true
      } catch { liveKnown = false }
      const liveIds = new Set(live.map((s) => s?.id).filter(Boolean))
      const cwds = new Map()
      for (const record of records) {
        const header = record?.header
        if (header?.id && typeof header.cwd === 'string' && header.cwd) cwds.set(header.id, header.cwd)
      }
      for (const session of live) {
        if (session?.id && typeof session?.header?.cwd === 'string' && session.header.cwd) {
          cwds.set(session.id, session.header.cwd)
        }
      }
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
        const cwd = cwds.get(id)
        if (cwd) record.cwd = cwd
        const info = files.get(id)
        if (liveKnown) record.live = liveIds.has(id)
        if (info && info.mtime > record.lastAt) record.lastAt = info.mtime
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
      if (next) {
        balance = next
        observeBalance(next.amount, next.at || Date.now())
      } else {
        balance = { ...balance, error }
      }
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

  // ── prompts mirrored from the Harness ──────────────────────────────────
  // A question or an approval shows up on the page while the Harness waits for
  // the answer; the page cannot answer it, it dismisses itself when the PC does.
  function sessionLabel (sessionId) {
    if (!sessionId) return ''
    return sessions.get(sessionId)?.title || shortId(sessionId)
  }

  /** Newest pending tool call whose name matches, preferring question tools. */
  function pendingToolCall (sessionId, matches) {
    if (!sessionId) return ''
    const map = pendingCalls.get(sessionId)
    if (!map) return ''
    let best = ''
    let bestAt = 0
    for (const [callId, info] of map) {
      if (info.at > bestAt && matches(info.name)) {
        best = callId
        bestAt = info.at
      }
    }
    return best
  }

  function pendingQuestionCall (sessionId) {
    return pendingToolCall(sessionId, (name) => /question|ask/i.test(name)) ||
      pendingToolCall(sessionId, () => true)
  }

  // ── desktop client bridge ──────────────────────────────────────────────
  // The Web GUI client half (`client.js`) keeps one long-poll open. It holds
  // no UI of its own: it only applies a tablet answer to the Harness' own
  // pending question card, so both sides settle through exactly the same
  // channel and the native card removes itself when the tablet wins.
  function clientHalfLive () {
    if (!settings.allowAnswers) return false
    if (clientSeenAt === 0 || Date.now() - clientSeenAt > 90_000) return false
    const gateway = service('typertGateway')
    if (gateway && typeof gateway.hasLiveClient === 'function') {
      try {
        if (!gateway.hasLiveClient()) return false
      } catch { /* treat an unavailable probe as no opinion */ }
    }
    return true
  }

  function finishClientWaiter (waiter, answers) {
    if (waiter.done) return
    waiter.done = true
    clearTimeout(waiter.timer)
    clientWaiters.delete(waiter)
    const body = JSON.stringify({ ok: true, seq: clientSeq, answers })
    try {
      waiter.res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
        'access-control-allow-origin': '*',
      })
      waiter.res.end(body)
    } catch { /* the page went away while the response was being written */ }
  }

  function flushClientWaiters () {
    for (const waiter of [...clientWaiters]) {
      const fresh = clientAnswers.filter((item) => item.seq > waiter.after)
      if (fresh.length === 0) continue
      finishClientWaiter(waiter, fresh)
    }
  }

  function closeClientWaiters () {
    for (const waiter of [...clientWaiters]) finishClientWaiter(waiter, [])
    clientAnswers.length = 0
  }

  function pushClientAnswer (prompt, answers) {
    const item = {
      seq: ++clientSeq,
      promptId: prompt.id,
      sessionId: prompt.sessionId,
      questionId: prompt.questionId,
      answers,
      at: Date.now(),
    }
    clientAnswers.push(item)
    if (clientAnswers.length > 40) clientAnswers.splice(0, clientAnswers.length - 40)
    flushClientWaiters()
    return item.seq
  }

  function readClientBody (req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > limit) {
          reject(new Error('body too large'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  async function handleClientRoute (req, res) {
    const url = new URL(req.url || '/', 'http://localhost')
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', 'content-type, x-phonebox-token')
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const provided = url.searchParams.get('token') || req.headers['x-phonebox-token']
    if (typeof provided !== 'string' || provided.length === 0) {
      json(res, 403, { ok: false, error: 'token required' })
      return
    }
    const a = Buffer.from(provided)
    const b = Buffer.from(state.token)
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      json(res, 403, { ok: false, error: 'token required' })
      return
    }
    clientSeenAt = Date.now()
    if (url.pathname === `${CLIENT_BASE}/ping`) {
      json(res, 200, { ok: true, at: clientSeenAt, live: clientHalfLive() })
      return
    }
    if (url.pathname === `${CLIENT_BASE}/wait` && req.method === 'GET') {
      let after = Number(url.searchParams.get('after')) || 0
      // A Host reload starts a new sequence; a page that kept an older, larger
      // cursor must not wait forever for numbers that will never come back.
      if (after > clientSeq) after = 0
      const fresh = clientAnswers.filter((item) => item.seq > after)
      if (fresh.length > 0) {
        const body = JSON.stringify({ ok: true, seq: clientSeq, answers: fresh })
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
          'access-control-allow-origin': '*',
        })
        res.end(body)
        return
      }
      if (clientWaiters.size >= 8) {
        json(res, 429, { ok: false, error: 'too many client waiters' })
        return
      }
      const waiter = { after, res, done: false, timer: 0 }
      waiter.timer = setTimeout(() => finishClientWaiter(waiter, []), 20_000)
      waiter.timer.unref?.()
      clientWaiters.add(waiter)
      req.on('close', () => {
        if (waiter.done) return
        waiter.done = true
        clearTimeout(waiter.timer)
        clientWaiters.delete(waiter)
      })
      return
    }
    if (url.pathname === `${CLIENT_BASE}/ack` && req.method === 'POST') {
      let payload = {}
      try { payload = JSON.parse((await readClientBody(req)) || '{}') } catch { payload = {} }
      const prompt = typeof payload.promptId === 'string' ? prompts.get(payload.promptId) : null
      if (prompt && prompt.remote) {
        if (payload.ok === true) {
          prompt.state = 'delivered'
          prompt.error = ''
        } else if (prompt.state !== 'delivered') {
          prompt.state = 'failed'
          prompt.error = '电脑端没有找到这个弹窗，请在电脑上回答。'
        }
        saveState()
      }
      json(res, 200, { ok: true })
      return
    }
    json(res, 404, { ok: false, error: 'not found' })
  }

  function attachClientBridge (webCtx) {
    const web = webCtx.webServer
    if (!web) return
    try {
      webCtx.effect(
        () => web.register({ kind: 'prefix', path: CLIENT_BASE, handler: handleClientRoute }),
        'dsh-phonebox: desktop client bridge',
      )
    } catch (error) {
      ctx.logger?.warn?.(`dsh-phonebox: cannot expose the desktop client bridge: ${messageOf(error)}`)
      return
    }
    webCtx.effect(() => webCtx.on('webserver/index-inject', (table) => {
      let origin = ''
      try { origin = web.getOrigin() } catch { /* the listener is not bound yet */ }
      table.push({
        kind: 'global',
        name: '__DSH_PHONEBOX__',
        value: { base: CLIENT_BASE, token: state.token, origin },
      })
    }), 'dsh-phonebox: desktop client config')
    ctx.logger?.info?.('dsh-phonebox: desktop client bridge ready')
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => { attachClientBridge(webCtx) })
  }

  function addPrompt (data) {
    const key = `${data.kind}:${data.sessionId || ''}:${data.callId || data.questionId || data.text}`
    for (const [id, existing] of prompts) {
      if (existing.key === key) return id
    }
    const id = `p${++promptSeq}`
    prompts.set(id, { ...data, id, key, at: Date.now() })
    // Safety net: never leave a mirrored prompt behind forever.
    const timer = setTimeout(() => prompts.delete(id), 10 * 60_000)
    timer.unref?.()
    while (prompts.size > 4) {
      const oldest = [...prompts.values()].sort((a, b) => a.at - b.at)[0]
      prompts.delete(oldest.id)
    }
    return id
  }

  function questionPrompt (request) {
    const item = request?.questions?.[0]
    if (!item) return null
    const sessionId = request?.agent?.id
    // `wait.callId` is not always present; the pending tool call carries it.
    const callId = request?.wait?.callId || pendingQuestionCall(sessionId)
    const options = (item.options || []).map((option) => ({
      label: String(option?.label || '').slice(0, 80),
      description: option?.description ? String(option.description).slice(0, 160) : '',
    })).filter((option) => option.label)
    return {
      kind: 'question',
      sessionId,
      callId,
      questionId: item.id,
      multiSelect: item.multiSelect === true,
      answerable: request.questions.length === 1 &&
        item.multiSelect !== true && options.length > 0,
      remote: false,
      state: 'open',
      error: '',
      session: sessionLabel(sessionId),
      header: item.header ? String(item.header).slice(0, 60) : '需要你选择',
      text: String(item.question || '').slice(0, 400),
      detail: item.detail ? String(item.detail).slice(0, 400) : '',
      options,
    }
  }

  function approvalPrompt (request) {
    if (!request) return null
    const display = request.displayReason
    const text = display
      ? String(display.zh || display.en || Object.values(display)[0] || '').slice(0, 400)
      : String(request.reason || `${request.toolName || '工具'} 需要授权`).slice(0, 400)
    const sessionId = request.agent?.id
    return {
      kind: 'approval',
      sessionId,
      callId: request?.callId || '',
      answerable: true,
      remote: false,
      state: 'open',
      error: '',
      session: sessionLabel(sessionId),
      header: '需要授权',
      text,
      detail: request.toolName ? `工具：${request.toolName}` : '',
      options: [{ label: '允许' }, { label: '拒绝' }],
      multiSelect: false,
    }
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
    }
    return totals
  }

  function workingCount () {
    return [...sessions.values()].filter((r) => r.live && r.status === 'working').length
  }

  /** Correct a missed turn boundary; never guess from unrelated events. */
  function syncLiveStatus () {
    let live = []
    try { live = ctx.sessions?.list?.() ?? [] } catch { return }
    for (const session of live) {
      const record = sessions.get(session.id)
      if (!record) continue
      record.live = true
      try {
        const seq = Number(session.seq)
        if (!Number.isFinite(seq) || seq <= 0) continue
        let status = null
        for (let cursor = seq - 1; cursor >= 0 && cursor > seq - 500; cursor--) {
          const event = session.eventAt(cursor)
          if (event?.type === 'turn/end') { status = 'idle'; break }
          if (event?.type === 'turn/start') { status = 'working'; break }
        }
        if (status) record.status = status
      } catch { /* keep the last known status */ }
    }
  }

  async function pushNow (force = false) {
    if (!settings.pushEnabled) return
    const today = todayTotals()
    const spent = todaySpend()
    const shown = topSessions()
    const working = workingCount()
    const hash = createHash('sha1').update(JSON.stringify({
      working,
      spent: Number.isFinite(spent) ? Math.round(spent * 1000) : null,
      balance: balance.amount,
      ids: shown.map((r) => `${r.id}:${r.status}:${Math.round(r.total)}`),
    })).digest('hex')
    if (!force && hash === lastPushHash && Date.now() - lastPushAt < 5 * 60_000) return
    lastPushHash = hash
    lastPushAt = Date.now()
    await post(`/api/push/${encodeURIComponent(settings.pushKey)}`, {
      title: 'DeepSeek Harness',
      value: working > 0 ? `运行中 ${working}` : '空闲',
      sub: `余额 ${money(balance.amount)} · 今日 ${money(spent)}`,
      items: shown.map((record) => ({
        label: record.title || shortId(record.id),
        value: `${statusText(record)} · ${tokens(record.total)} tok`,
        level: record.status === 'working' ? 'warn' : 'ok',
      })),
      level: working > 0 ? 'warn' : 'ok',
    })
    await post(`/api/push/${encodeURIComponent(settings.quotaKey)}`, {
      title: '今日用量',
      value: money(spent),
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
    const ledger = ledgerForToday()
    const spent = todaySpend()
    const list = topSessions()
    const liveRecords = [...sessions.values()].filter((r) => r.live)
    const current = liveRecords.find((r) => r.status === 'working') ||
      liveRecords.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))[0] || null
    return {
      ok: true,
      at: Date.now(),
      startedAt,
      balance: { ...balance },
      today: {
        day: today.day,
        spent,
        spendStartedAt: ledger ? ledger.startedAt : null,
        spendSource: ledger ? ledger.source : null,
        spendOpening: ledger ? ledger.opening : null,
        sessionSpend: current ? Number(((current.today.spent || 0).toFixed(6))) : 0,
        sessionTitle: current ? (current.title || shortId(current.id)) : '',
        input: today.input,
        cache: today.cache,
        output: today.output,
        tokens: today.tokens,
        sessions: [...sessions.values()].filter((r) => r.today.day === today.day && r.today.tokens > 0).length,
      },
      counts: { working: workingCount(), live: liveRecords.length, shown: list.length },
      push: { enabled: settings.pushEnabled, error: pushError, at: lastPushAt },
      clientSync: { live: clientHalfLive(), seenAt: clientSeenAt, queued: clientAnswers.length },
      prompts: [...prompts.values()].map(({ key, ...prompt }) => prompt),
      sessions: list.map((record) => ({
        id: record.id,
        short: shortId(record.id),
        title: record.title || shortId(record.id),
        model: record.model,
        workspace: workspaceName(record.cwd),
        status: record.status,
        unseen: (() => {
          if (record.unseen !== true) return false
          const fresh = record.unseenAt > 0 && Date.now() - record.unseenAt < 10 * 60_000
          if (!fresh) {
            record.unseen = false
            record.unseenAt = 0
          }
          return fresh
        })(),
        live: record.live,
        lastAt: record.lastAt,
        tokens: record.total,
        todayTokens: record.today.tokens,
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
          clientSync: { live: clientHalfLive(), seenAt: clientSeenAt },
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
        lastPageSeen = Date.now()
        json(res, 200, snapshot())
        return
      }
      if (url.pathname === '/api/refresh') {
        await Promise.all([refreshSessions(), refreshBalance()])
        await pushNow(true)
        json(res, 200, snapshot())
        return
      }
      if (url.pathname.startsWith('/api/seen/')) {
        if (req.method !== 'POST') {
          json(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        const id = decodeURIComponent(url.pathname.slice('/api/seen/'.length))
        const record = sessions.get(id)
        if (record) {
          record.unseen = false
          record.unseenAt = 0
          saveState()
        }
        json(res, 200, { ok: true, seen: id })
        return
      }
      if (url.pathname.startsWith('/api/answer/')) {
        if (req.method !== 'POST') {
          json(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        if (!settings.allowAnswers) {
          json(res, 403, { ok: false, error: 'answers are disabled on the phone' })
          return
        }
        const id = decodeURIComponent(url.pathname.slice('/api/answer/'.length))
        const prompt = prompts.get(id)
        if (!prompt) {
          json(res, 404, { ok: false, error: 'prompt is gone' })
          return
        }
        if (!prompt.answerable || !prompt.sessionId || !prompt.questionId) {
          json(res, 409, { ok: false, error: 'please answer this one on the computer' })
          return
        }
        if (prompt.state === 'sent' || prompt.state === 'delivered') {
          json(res, 409, { ok: false, error: 'the answer was already sent' })
          return
        }
        const index = Number(url.searchParams.get('option'))
        const option = Array.isArray(prompt.options) ? prompt.options[index] : null
        if (!option) {
          json(res, 400, { ok: false, error: 'unknown option' })
          return
        }
        // Synchronized mode: the Harness' own desktop card owns the request.
        // Hand the answer to the client half, which applies it to that card;
        // the page waits for its acknowledgement before claiming success.
        if (prompt.remote) {
          prompt.state = 'sent'
          prompt.error = ''
          pushClientAnswer(prompt, [{ id: prompt.questionId, selected: [option.label] }])
          const timer = setTimeout(() => {
            if (prompt.state === 'sent') {
              prompt.state = 'failed'
              prompt.error = '电脑端没有响应，请在电脑上回答。'
            }
          }, 6000)
          timer.unref?.()
          json(res, 200, { ok: true, mode: 'sync' })
          return
        }
        // The waiting answerer (legacy question mode) exposes a resolver for
        // the phone; use it first, the service below is for timed questions.
        if (typeof prompt.resolve === 'function') {
          const answer = prompt.kind === 'approval'
            ? (index === 0 ? 'allowed-once' : 'rejected')
            : { answers: [{ id: prompt.questionId, selected: [option.label] }] }
          prompt.resolve(answer)
          json(res, 200, { ok: true, accepted: true })
          return
        }
        const questions = service('userQuestions')
        const agents = service('agents')
        const agent = agents && typeof agents.get === 'function' ? agents.get(prompt.sessionId) : null
        if (!questions || typeof questions.answer !== 'function' || !agent) {
          json(res, 409, { ok: false, error: 'session is not live; answer on the computer' })
          return
        }
        try {
          const accepted = await questions.answer(agent, prompt.callId, {
            answers: [{ id: prompt.questionId, selected: [option.label], custom: '' }],
          })
          if (accepted !== true) {
            json(res, 409, { ok: false, error: 'the question was not accepted; answer on the computer' })
            return
          }
          prompts.delete(id)
          json(res, 200, { ok: true, accepted: true })
        } catch (error) {
          json(res, 409, { ok: false, error: messageOf(error) })
        }
        return
      }
      if (url.pathname === '/api/prompt/test') {
        if (!loopback(req.socket?.remoteAddress)) {
          json(res, 403, { ok: false, error: 'loopback only' })
          return
        }
        const id = addPrompt({
          kind: 'question',
          sessionId: '',
          session: '测试会话',
          header: '测试弹窗',
          text: '这是一条测试选项：平板上应该出现同样的弹窗。',
          detail: '由 /api/prompt/test 生成，两分钟后自动消失。',
          options: [{ label: '选项 A' }, { label: '选项 B' }, { label: '选项 C' }],
          multiSelect: false,
        })
        const timer = setTimeout(() => prompts.delete(id), 120_000)
        timer.unref?.()
        json(res, 200, { ok: true, id })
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
    const listen = (event, handler, prepend = false) => {
      try { disposers.push(ctx.on(event, handler, prepend)) } catch { /* not available */ }
    }
    listen('session/event', (session, event) => {
      try { onSessionEvent(session, event) } catch (error) {
        ctx.logger?.warn?.(`dsh-phonebox: event failed: ${messageOf(error)}`)
      }
    })
    listen('agent/created', () => { void refreshSessions() })
    listen('agent/disposed', () => { void refreshSessions() })

    // Mirror questions and approvals while the Harness waits for the answer.
    //
    // With the desktop client half connected, a question is not claimed here:
    // the native desktop card renders it and the tablet popup mirrors it. A
    // tablet click reaches the client half, which answers that same native
    // card, so the two sides are one request rather than two competing ones.
    // Without the client half, the phone keeps its old short head start and
    // the Harness hands the request to the desktop afterwards.
    const mirror = (build, syncable) => async (request, next) => {
      const data = build(request)
      const id = data ? addPrompt(data) : null
      if (typeof next !== 'function') return undefined
      const prompt = id ? prompts.get(id) : null
      if (prompt && syncable && data?.answerable && clientHalfLive()) {
        prompt.remote = true
        prompt.state = 'open'
        return await next()
      }
      if (prompt && data?.answerable && settings.allowAnswers && Date.now() - lastPageSeen < 60_000) {
        const phoneAnswer = new Promise((resolve) => { prompt.resolve = resolve })
        const waitMs = Math.max(0, Number(settings.answerWaitMs) || 15000)
        const winner = await Promise.race([
          phoneAnswer.then((answer) => ({ answer })),
          new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ timeout: true }), waitMs)
            timer.unref?.()
          }),
        ])
        if (!winner.timeout) {
          prompts.delete(id)
          return winner.answer
        }
        prompt.resolve = null
        prompt.answerable = false
      } else if (prompt && data?.answerable) {
        // The page is not around; the desktop owns this question.
        prompt.answerable = false
      }
      return await next()
    }
    // Prepend so the popup exists while the later answerer waits for the user;
    // appended listeners may only run once the answer is already known.
    listen('user-questions/request', mirror(questionPrompt, true), true)
    listen('approval/request', mirror(approvalPrompt, false), true)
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
      every(15_000, () => syncLiveStatus())
      every(30_000, () => saveState())
    })()
    return () => {
      disposed = true
      closeClientWaiters()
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
