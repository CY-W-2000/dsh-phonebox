/* PhoneBox dashboard front end: renders the read-only /api/state snapshot. */
'use strict'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const token = params.get('k')

/* Two layouts. The full one needs room; inside a small widget the page switches
   to the compact one by itself (a 6×4 cell or less). ?compact=0/1 forces one. */
function detectCompact () {
  if (params.has('compact')) return params.get('compact') !== '0'
  return window.innerHeight < 330 || window.innerWidth < 640
}

const el = {
  sub: $('sub'),
  updated: $('updated'),
  dot: $('dot'),
  stateWord: $('stateWord'),
  balance: $('balance'),
  balanceSub: $('balanceSub'),
  cost: $('cost'),
  costSub: $('costSub'),
  tokens: $('tokens'),
  tokensSub: $('tokensSub'),
  working: $('working'),
  workingSub: $('workingSub'),
  rows: $('rows'),
  empty: $('empty'),
  counts: $('counts'),
  err: $('err'),
  sessionCost: $('sessionCost'),
  prompt: $('prompt'),
  promptKind: $('promptKind'),
  promptSession: $('promptSession'),
  promptText: $('promptText'),
  promptDetail: $('promptDetail'),
  promptOptions: $('promptOptions'),
}

function money (n) {
  return Number.isFinite(n) ? '¥' + Number(n).toFixed(2) : '—'
}

function tok (n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
  return String(Math.round(n))
}

function ago (ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '—'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + ' 分钟前'
  if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + ' 小时前'
  return Math.floor(diff / 86_400_000) + ' 天前'
}

function modelName (model) {
  const m = String(model || '')
  if (!m) return ''
  return m.replace(/^deepseek-/, '').replace(/^v4-/, '')
}

function timeOf (ts) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
}

function workspaceName (path) {
  if (typeof path !== 'string' || !path) return ''
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  const name = parts[parts.length - 1] || ''
  return name.length > 28 ? name.slice(0, 27) + '…' : name
}

function statusLabel (record) {
  if (record.status === 'working') return '运行中'
  return record.live ? '空闲' : '已结束'
}

let compact = detectCompact()
let lastState = null

function render (state) {
  lastState = state
  const today = state.today || {}
  const balance = state.balance || {}
  const counts = state.counts || {}

  el.balance.textContent = money(balance.amount)
  if (Number.isFinite(balance.amount)) {
    const parts = []
    if (Number.isFinite(balance.recharge)) parts.push('充值 ' + money(balance.recharge))
    if (Number.isFinite(balance.bonus) && balance.bonus > 0) parts.push('赠金 ' + money(balance.bonus))
    if (!parts.length) parts.push(balance.currency || 'CNY')
    el.balanceSub.textContent = parts.join(' · ')
  } else {
    el.balanceSub.textContent = balance.error || '读取不到余额'
  }

  const spent = Number.isFinite(today.spent) ? today.spent : null
  el.cost.textContent = money(spent ?? NaN)
  const sessionSpend = Number(today.sessionSpend) || 0
  el.sessionCost.textContent = sessionSpend >= 0.005 ? `本次会话 +${money(sessionSpend)}` : ''
  const started = timeOf(today.spendStartedAt)
  if (spent !== null && started) {
    el.costSub.textContent = today.spendSource === 'install'
      ? `余额差 · 首日自 ${started} 起`
      : `余额差 · 自 ${started} 起`
  } else {
    el.costSub.textContent = spent !== null ? '余额差' : '等待余额'
  }

  el.tokens.textContent = tok(today.tokens)
  el.tokensSub.textContent = `入 ${tok(today.input)} · 命中 ${tok(today.cache)} · 出 ${tok(today.output)}`

  el.working.textContent = String(counts.working ?? 0)
  el.workingSub.textContent = `活跃会话 ${counts.live ?? 0} · 今日 ${today.sessions ?? 0}`

  el.counts.textContent = `共 ${counts.live ?? 0} 个活跃 · 显示 ${counts.shown ?? 0}`
  el.rows.replaceChildren()
  const list = Array.isArray(state.sessions) ? state.sessions : []
  for (const record of list) {
    const row = document.createElement('div')
    row.className = 'row' +
      (record.status === 'working' ? ' running' : '') +
      (record.unseen && record.status !== 'working' ? ' unseen' : '')
    row.dataset.id = record.id
    if (record.unseen) {
      row.title = '点按标记为已读'
      row.addEventListener('click', () => { void markSeen(record.id, row) })
    }

    const ring = document.createElement('span')
    ring.className = 'ring ' + (record.status === 'working' ? 'working' : record.live ? 'idle' : 'ended')

    const line = document.createElement('div')
    line.className = 'line'
    const title = document.createElement('div')
    title.className = 'title'
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = record.title || record.short || '未命名会话'
    title.append(name)
    const workspace = record.workspace || workspaceName(record.cwd)
    if (workspace) {
      const ws = document.createElement('span')
      ws.className = 'ws'
      ws.textContent = workspace
      title.append(ws)
    }
    const meta = document.createElement('div')
    meta.className = 'meta'
    const bits = [statusLabel(record)]
    if (record.model) bits.push(modelName(record.model))
    meta.textContent = bits.join(' · ')
    line.append(title, meta)

    const right = document.createElement('div')
    right.className = 'right'
    const tokens = document.createElement('div')
    tokens.className = 'tokens'
    tokens.textContent = tok(record.tokens) + ' tok'
    const when = document.createElement('div')
    when.className = 'when'
    when.textContent = ago(record.lastAt)
    right.append(tokens, when)

    row.append(ring, line, right)
    el.rows.append(row)
  }

  const working = (counts.working ?? 0) > 0
  el.dot.className = 'dot ' + (state.ok === false ? 'err' : working ? 'busy' : 'ok')
  el.sub.textContent = working
    ? `${counts.working} 个会话正在运行`
    : list.length ? '当前空闲' : '等待会话'
  if (el.stateWord) el.stateWord.textContent = working ? `运行中 ${counts.working}` : '当前空闲'
  el.updated.textContent = new Date(state.at || Date.now()).toLocaleTimeString('zh-CN', { hour12: false })
  el.err.textContent = state.push && state.push.error ? 'PhoneBox 推送失败：' + state.push.error : ''

  renderPrompt(state)
  fitRows()
}

/* A question or an approval mirrored from the Harness. */
function renderPrompt (state) {
  if (!el.prompt) return
  const prompt = Array.isArray(state.prompts) && state.prompts.length > 0
    ? state.prompts[state.prompts.length - 1]
    : null
  if (!prompt) {
    el.prompt.hidden = true
    return
  }
  // The tablet answer was handed to the desktop card. The modal stays out of
  // the way while that card settles; a failure brings it back with the reason.
  if (prompt.state === 'sent' || prompt.state === 'delivered') {
    el.prompt.hidden = true
    return
  }
  const failed = prompt.state === 'failed'
  const canAnswer = prompt.answerable && !failed
  el.promptKind.textContent = prompt.kind === 'approval' ? '需要授权' : (prompt.header || '需要你选择')
  el.promptSession.textContent = prompt.session || ''
  el.promptText.textContent = prompt.text || ''
  el.promptDetail.textContent = failed ? (prompt.error || '请在电脑上回答。') : (prompt.detail || '')
  el.promptOptions.replaceChildren()
  for (const [index, option] of (prompt.options || []).entries()) {
    const box = canAnswer ? document.createElement('button') : document.createElement('div')
    box.className = 'prompt-option'
    if (canAnswer) {
      box.type = 'button'
      box.addEventListener('click', () => { void answerPrompt(prompt.id, index, box) })
    }
    const label = document.createElement('div')
    label.className = 'l'
    label.textContent = option.label
    box.append(label)
    if (option.description) {
      const detail = document.createElement('div')
      detail.className = 'd'
      detail.textContent = option.description
      box.append(detail)
    }
    el.promptOptions.append(box)
  }
  const hint = el.prompt.querySelector('.prompt-hint')
  if (hint) {
    hint.textContent = failed
      ? '这个回答没有送达电脑，请到电脑上回答'
      : canAnswer
        ? (prompt.remote
            ? '平板和电脑是同一道题，点任意一边另一边会消失'
            : '点按选项直接回答，也可以到电脑上回答')
        : '请在电脑上回答，这里只同步显示'
  }
  el.prompt.hidden = false
  scheduleFastTick()
}

async function answerPrompt (promptId, index, button) {
  button.disabled = true
  try {
    const query = new URLSearchParams()
    if (token) query.set('k', token)
    query.set('option', String(index))
    const response = await fetch(`/api/answer/${encodeURIComponent(promptId)}?${query}`, { method: 'POST' })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(body.error || 'HTTP ' + response.status)
    }
    el.prompt.hidden = true
  } catch (error) {
    button.disabled = false
    if (el.promptDetail) {
      el.promptDetail.textContent = '回答失败：' + (error && error.message ? error.message : error) + '，请在电脑上回答。'
    }
  }
}

async function markSeen (id, row) {
  row.classList.remove('unseen')
  try {
    const query = token ? '?k=' + encodeURIComponent(token) : ''
    await fetch('/api/seen/' + encodeURIComponent(id) + query, { method: 'POST' })
  } catch { /* the next poll puts it back if it failed */ }
}

/* Show as many session rows as the widget's height holds. The compact layout
   shows only rows that actually fit; the full layout shows them all. */
function fitRows () {
  const rows = Array.from(el.rows.children)
  for (const row of rows) row.style.display = ''
  if (!compact || rows.length === 0) {
    el.empty.hidden = rows.length > 0
    return
  }
  const gap = Number.parseFloat(getComputedStyle(el.rows).rowGap) || 0
  const rowHeight = rows[0].getBoundingClientRect().height + gap
  if (!rowHeight) return
  const top = el.rows.getBoundingClientRect().top
  const available = window.innerHeight - top - 4
  const fits = Math.max(0, Math.floor((available + gap) / rowHeight))
  rows.forEach((row, index) => {
    if (index >= fits) row.style.display = 'none'
  })
  el.empty.hidden = true
}

function applyMode () {
  document.documentElement.classList.toggle('compact', compact)
}

let busy = false
async function tick () {
  if (busy || document.hidden) return
  busy = true
  try {
    const query = token ? '?k=' + encodeURIComponent(token) : ''
    const response = await fetch('/api/state' + query, { cache: 'no-store' })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const state = await response.json()
    render(state)
  } catch (error) {
    el.dot.className = 'dot err'
    el.sub.textContent = '连不上 dsh-phonebox'
    el.err.textContent = String(error && error.message ? error.message : error)
  } finally {
    busy = false
  }
}

// A visible question is settled from the computer too; poll faster while it is
// on screen so the tablet drops it as soon as the desktop answers.
let fastTick = 0
function scheduleFastTick () {
  if (fastTick) return
  fastTick = setTimeout(() => {
    fastTick = 0
    void tick()
  }, 600)
}

$('clock').addEventListener('click', () => {
  const query = token ? '?k=' + encodeURIComponent(token) : ''
  void fetch('/api/refresh' + query, { method: 'POST' }).then(tick, tick)
})

// The widget can be resized (grid edit, rotation): re-decide the layout and
// re-fit the session rows.
let resizeTimer = 0
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    const next = detectCompact()
    if (next !== compact) {
      compact = next
      applyMode()
    }
    if (lastState) render(lastState)
  }, 120)
})

applyMode()
tick()
setInterval(tick, 2000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick() })
