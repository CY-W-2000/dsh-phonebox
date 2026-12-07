/**
 * dsh-phonebox Web GUI half.
 *
 * The tablet page and the Harness desktop share one pending question. This
 * half does not draw anything: it watches the Harness' own pending question
 * cards and, when the tablet answers, applies that answer to the native card.
 * The card then settles exactly as if it had been clicked on the computer, so
 * both sides have the same effect and the other side disappears.
 */
window.__ModuleLoader__.load({
  id: 'dsh-phonebox',
  factory(require) {
    const POLL_FAILURE_MS = 1500
    const MATCH_RETRY_MS = 200
    const MATCH_RETRIES = 15

    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms))
    }

    return {
      inject: ['uiSession'],

      apply(ctx) {
        const config = globalThis.__DSH_PHONEBOX__
        if (!config || typeof config.token !== 'string' || config.token.length === 0) return
        if (location.protocol === 'file:' && !config.origin) return

        const base = typeof config.base === 'string' && config.base.length > 0
          ? config.base
          : '/phonebox-client'
        const prefix = base.endsWith('/') ? base.slice(0, -1) : base
        const root = location.protocol === 'file:'
          ? String(config.origin).replace(/\/$/, '') + prefix
          : prefix
        const token = config.token
        const controller = new AbortController()
        let stopped = false
        let seq = 0

        function cardFor(item) {
          try {
            const status = ctx.uiSession.sessionStatus.getSnapshot().get(item.sessionId)
            const card = status && status.pendingInteraction
            if (!card || card.sessionId !== item.sessionId) return null
            if (typeof card.answer !== 'function') return null
            const questions = Array.isArray(card.questions) ? card.questions : []
            return questions.some((question) => question && question.id === item.questionId) ? card : null
          } catch {
            return null
          }
        }

        async function ack(item, ok, reason) {
          if (stopped) return
          try {
            await fetch(`${root}/ack?token=${encodeURIComponent(token)}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                promptId: item.promptId,
                ok,
                reason: reason ? String(reason).slice(0, 200) : '',
              }),
              signal: controller.signal,
            })
          } catch {
            /* the next poll reports a failure if this one was lost */
          }
        }

        async function apply(item) {
          for (let attempt = 0; attempt < MATCH_RETRIES && !stopped; attempt += 1) {
            const card = cardFor(item)
            if (card) {
              try {
                await card.answer({ answers: item.answers })
                await ack(item, true, '')
                return
              } catch (error) {
                if (attempt === MATCH_RETRIES - 1) {
                  await ack(item, false, error && error.message ? error.message : error)
                  return
                }
              }
            }
            await sleep(MATCH_RETRY_MS)
          }
          if (!stopped) await ack(item, false, 'no-card')
        }

        async function pump() {
          while (!stopped) {
            try {
              const response = await fetch(
                `${root}/wait?token=${encodeURIComponent(token)}&after=${String(seq)}`,
                { cache: 'no-store', signal: controller.signal },
              )
              if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
              const body = await response.json()
              if (typeof body.seq === 'number') seq = body.seq
              for (const item of body.answers || []) void apply(item)
            } catch (error) {
              if (stopped || controller.signal.aborted) return
              await sleep(POLL_FAILURE_MS)
            }
          }
        }

        ctx.effect(() => {
          void pump()
          return () => {
            stopped = true
            controller.abort()
          }
        }, 'dsh-phonebox: tablet question sync')
      },
    }
  },
})
