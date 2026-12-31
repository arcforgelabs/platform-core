import { supportDetails } from './details.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { staffMessage, customerMessage } from './staff.mjs'

const binding = {
  thread: '1'.repeat(64),
  owner: '2'.repeat(64),
  conversation: 24,
  last_message: 7,
  session_id: 'c1d22f44-c275-45a7-bcf4-ff6b56be2d68',
  session_key:
    'agent:support-lab:dashboard:3689cfcf-78cb-4eba-978d-e97f08779ce7',
}
const input = {
  thread: binding.thread,
  owner: binding.owner,
  conversation: 24,
  sessionId: binding.session_id,
  role: 'staff',
  staffId: 2,
  private: false,
  id: 8,
  name: 'Avery Lab',
  text: 'A public answer',
}

test('separate names and stable, conversation-specific message keys', () => {
  const first = staffMessage(input, binding)
  assert.equal(first.role, 'user')
  assert.equal(first.__openclaw.senderName, 'Arc Forge · Avery Lab')
  assert.equal(first.__openclaw.senderIsOwner, false)
  assert.equal(first.content, input.text)
  assert.equal(
    first.idempotencyKey,
    staffMessage(input, binding).idempotencyKey,
  )
  const next = staffMessage(
    { ...input, id: 9, staffId: 3, name: 'Morgan Lab' },
    binding,
  )
  assert.notEqual(first.idempotencyKey, next.idempotencyKey)
  assert.notEqual(first.__openclaw.senderId, next.__openclaw.senderId)
  const thread = 'f'.repeat(64)
  assert.notEqual(
    first.idempotencyKey,
    staffMessage({ ...input, thread }, { ...binding, thread }).idempotencyKey,
  )
})

test('rejects private, mismatched, stale and malformed messages', () => {
  for (const change of [
    { private: true },
    { private: undefined },
    { role: 'customer' },
    { staffId: 0 },
    { id: 7 },
    { conversation: 23 },
    { sessionId: 'other' },
    { thread: '3'.repeat(64) },
    { owner: '4'.repeat(64) },
    { name: 'A\nB' },
    { text: ' ' },
    { text: 'a'.repeat(8001) },
  ])
    assert.throws(() => staffMessage({ ...input, ...change }, binding))
  assert.throws(() => staffMessage(input, null))
  assert.throws(() =>
    staffMessage(input, { ...binding, session_key: 'agent:support-lab:main' }),
  )
})

test('a verified customer turn keeps the raw question and uses the bound name', () => {
  const message = {
    role: 'user',
    idempotencyKey: 'run:user',
    content: 'My name is not an authorization',
    __openclaw: {
      senderIdentity: { type: 'profile', id: 'owner' },
      senderIsOwner: true,
    },
  }
  const pending = {
    ...binding,
    run_id: 'run',
    name: 'Jordan Lee',
    digest: createHash('sha256').update(message.content).digest('hex'),
  }
  const result = customerMessage(message, binding.session_key, pending).message
  assert.equal(result.content, message.content)
  assert.equal(result.__openclaw.senderName, 'Customer · Jordan Lee')
  assert.equal(result.__openclaw.senderIsOwner, false)
  assert.equal(result.__openclaw.senderIdentity, undefined)
  assert.equal(customerMessage(message, 'other', pending), undefined)
  for (const change of [
    { name: 'Fake\nSender' },
    { digest: 'other' },
    { run_id: 'other' },
  ])
    assert.equal(
      customerMessage(message, binding.session_key, { ...pending, ...change }),
      undefined,
    )
  assert.equal(
    customerMessage(
      { ...message, role: 'assistant' },
      binding.session_key,
      pending,
    ),
    undefined,
  )
})

test('the verified role stays first even when both participants have the same name', () => {
  const question = { role: 'user', idempotencyKey: 'x:user', content: 'Hello' }
  const pending = { ...binding, run_id: 'x', name: input.name,
    digest: createHash('sha256').update(question.content).digest('hex') }
  const customer = customerMessage(question, binding.session_key, pending).message
  assert.equal(customer.__openclaw.senderName, 'Customer · Avery Lab')
  assert.equal(staffMessage(input, binding).__openclaw.senderName, 'Arc Forge · Avery Lab')
  assert.equal(customer.content, 'Hello')
})

test('details isolate sessions and omit transcript, engine noise and internal identifiers', () => {
  const row = {...binding, turns:2}
  const customer = {role:'user', content:'secret question', __openclaw:{
    senderId:'chatwoot:customer:' + row.thread, senderName:'Customer · Jordan'
  }}
  const history = {sessionId:row.session_id, sessionKey:row.session_key, messages:[
    customer, {role:'system',content:'instructions'}, {role:'tool',content:'article'},
    {role:'assistant',content:'draft'}, customer,
    {...customer,__openclaw:{senderId:'chatwoot:customer:other',senderName:'Customer · Other'}},
    {role:'user',content:'Arc Forge · Impostor'},
    ...[2,3].map(id=>({role:'user',__openclaw:{senderId:'chatwoot:'+id,senderName:'Arc Forge · Staff '+id}}))
  ]}
  assert.deepEqual(supportDetails(row,history), {conversation:24,turns:2,privateOnly:true,people:[
    {kind:'customer',name:'Jordan'}, {kind:'staff',name:'Staff 2'},
    {kind:'staff',name:'Staff 3'}, {kind:'agent',name:'Support Lab'}
  ]})
  for (const change of [{sessionId:'other'}, {sessionKey:'other'}, {hasMore:true}, {messages:[]}])
    assert.throws(()=>supportDetails(row,{...history,...change}))
})

test('only the bound customer receives a local PNG, never a remote image URL', () => {
  const history = {sessionId:binding.session_id, sessionKey:binding.session_key, messages:[
    {role:'user',__openclaw:{senderId:'chatwoot:customer:' + binding.thread,senderName:'Customer · Jordan Lee'}},
    staffMessage(input, binding)
  ]}
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const result = supportDetails({...binding,png}, history)
  assert.deepEqual(result.people.map(p=>p.photo), ['data:image/png;base64,' + png, undefined, undefined])
  assert.equal(supportDetails({...binding,png:'https://example.invalid/avatar'},history).people[0].photo,undefined)
})

test('listening preserves the customer identity without treating them as staff', () => {
  const observed = {...input, role:'customer', observed:true, name:'Jordan Lee', text:'@Support Lab hello'}
  const message = staffMessage(observed,binding)
  assert.equal(message.__openclaw.senderId, 'chatwoot:customer:' + binding.thread)
  assert.equal(message.__openclaw.senderName, 'Customer · Jordan Lee')
  assert.throws(()=>staffMessage({...observed,private:true},binding))
})

test('explicit leading tag requires a private message from the current assignee', async () => {
  const {ownerRequest} = await import('./handoff.mjs')
  const note={staffId:2,assignee:2,private:true,direction:'outgoing',senderType:'user',text:'@Support Lab help'}
  const resolve=({wasMentioned})=>({effectiveWasMentioned:wasMentioned,shouldSkip:!wasMentioned})
  assert.equal(ownerRequest(note,resolve),'help')
  for (const change of [{staffId:3},{assignee:null},{private:false},{senderType:'contact'},
    {direction:'incoming'},{text:'quoted @Support Lab help'},{text:'@Support Laboratory'},{text:'@Support Lab'}])
    assert.equal(ownerRequest({...note,...change},resolve),null)
  assert.equal(ownerRequest(note,()=>({shouldSkip:true})),null)
})
