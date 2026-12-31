import { resolveInboundMentionDecision } from 'openclaw/plugin-sdk/channel-mention-gating'
import { ownerRequest } from './handoff.mjs'
import { defineChannelPluginEntry } from 'openclaw/plugin-sdk/channel-core'
import { appendSessionTranscriptMessageByIdentityStrict } from 'openclaw/plugin-sdk/session-transcript-runtime'
import { DatabaseSync } from 'node:sqlite'
import { staffMessage, customerMessage } from './staff.mjs'

import { dispatchGatewayMethod } from 'openclaw/plugin-sdk/gateway-method-runtime'
import { supportDetails } from './details.mjs'

const id = 'arcforgelabs-chatwoot'
const name = 'Platform Chatwoot'
const store = '/var/lib/arc-support-lab-ui/conversation-sessions.sqlite'
export default defineChannelPluginEntry({
  id,
  name,
  description: 'Receive verified public staff replies from Platform.',
  plugin: {
    id,
    meta: {
      id,
      label: 'Chatwoot',
      selectionLabel: name,
      docsPath: '/channels/' + id,
      blurb: 'Inbound staff messages only.',
    },
    capabilities: { chatTypes: ['group'] },
    gateway: {
      // The gateway RPC is the receiver. No polling or outbound transport.
      async startAccount({ abortSignal }) {
        if (!abortSignal.aborted)
          await new Promise((resolve) =>
            abortSignal.addEventListener('abort', resolve, { once: true }),
          )
      },
    },
    config: {
      listAccountIds: () => ['lab'],
      resolveAccount: () => ({
        accountId: 'lab',
        enabled: true,
        configured: true,
      }),
      isConfigured: () => true,
    },
  },
  registerFull(api) {
    api.registerGatewayMethod(id + '.ownerRequest', ({params,respond}) => {
      respond(true, { instruction: ownerRequest(params, resolveInboundMentionDecision) })
    }, {scope:'operator.admin'})
    api.registerGatewayMethod(id + '.details', async ({params, respond}) => {
      try {
        const {sessionKey} = params
        if (!/^agent:support-lab:dashboard:[a-f0-9-]{36}$/.test(sessionKey))
          throw Error('Invalid session')
        const db = new DatabaseSync(store, {readOnly:true})
        let row
        try {
          row = db.prepare('SELECT t.*,p.png FROM threads t LEFT JOIN profile_photos p ON t.thread=p.thread AND t.owner=p.owner WHERE t.session_key=?').get(sessionKey)
        } finally { db.close() }
        if (!row) throw Error('No binding')
        const history = await dispatchGatewayMethod('chat.history', { sessionKey, limit: 200 })
        if (!history.ok) throw Error('History unavailable')
        respond(true, supportDetails(row, history.payload))
      } catch (error) {
        api.logger.warn('Chatwoot details withheld: ' + error.name)
        respond(false, undefined, { code:'INVALID_REQUEST', message:'Support details unavailable' })
      }
    }, {scope:'operator.admin'})
    api.on('before_message_write', ({ message }, { sessionKey }) => {
      if (
        message.role !== 'user' ||
        !sessionKey?.startsWith('agent:support-lab:dashboard:') ||
        !message.idempotencyKey?.endsWith(':user')
      )
        return
      const db = new DatabaseSync(store, { readOnly: true })
      try {
        const pending = db
          .prepare(
            `SELECT p.*,t.session_key,a.staff_id FROM pending_customer p LEFT JOIN owner_runs a ON p.run_id=a.run_id JOIN threads t
          ON t.thread=p.thread AND t.session_id=p.session_id AND t.owner=p.owner
          WHERE t.session_key=? AND p.run_id=?`,
          )
          .get(sessionKey, message.idempotencyKey.slice(0, -5))
        return customerMessage(message, sessionKey, pending)
      } finally {
        db.close()
      }
    })
    api.registerGatewayMethod(
      id + '.staff',
      async ({ params, respond }) => {
        try {
          const db = new DatabaseSync(store, { readOnly: true })
          let binding
          try {
            binding = db
              .prepare('SELECT * FROM threads WHERE thread=?')
              .get(params.thread)
          } finally {
            db.close()
          }
          const message = staffMessage(params, binding)
          const result = await appendSessionTranscriptMessageByIdentityStrict({
            config: api.config,
            agentId: 'support-lab',
            sessionId: binding.session_id,
            sessionKey: binding.session_key,
            updateMode: 'inline',
            message,
          })
          if (result.kind !== 'result') throw Error('Transcript refused')
          respond(true, { ok: true, key: message.idempotencyKey })
        } catch (error) {
          api.logger.warn('Chatwoot staff event withheld: ' + error.name)
          respond(false, undefined, {
            code: 'INVALID_REQUEST',
            message: 'Staff event withheld',
          })
        }
      },
      { scope: 'operator.admin' },
    )
  },
})
