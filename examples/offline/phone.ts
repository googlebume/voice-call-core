// Real phone calls in both directions through LiveKit SIP on this machine, with the agent that
// needs no AI. Start it with: run.sh phone
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { KEY, api, step, until } from './host.js'
import { SipPhone, type Call } from './sip-phone.js'

const SIP = Number(process.env['SIP_PORT'] ?? 15060)
const session = {
    tenant_id: 'demo',
    system_prompt: 'You are a parrot. {{CALLER_NUMBER|}}',
    voice: { provider: 'offline', model: 'parrot-1', voice: 'beep' },
    outcomes: [{ id: 'finished', description: 'the person said goodbye' }],
}
const phone = new SipPhone()
await phone.start()

async function put(path: string, body: object) {
    const saved = await api('PUT', path, KEY, body)
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.status, 'ready', JSON.stringify(saved.body))
}
const list = async (query: string) => (await api('GET', `/v1/calls?tenant_id=demo&${query}`)).body.calls
const finished = (query: string) =>
    until(`a finished call: ${query}`, async () => (await list(query)).find((item: { ended_at: string | null }) => item.ended_at !== null))
const answered = (call: Call) => until('the agent answers', () => {
    assert.equal(call.over, null, `refused: ${call.over}`)
    return call.answered
})

await put('/v1/inbound-lines/office', {
    numbers: ['+380440000001'], allowed_addresses: ['127.0.0.1'], country_code: '380', blocked_callers: ['+38067*'],
    price_per_minute_usd: 0.06, session,
})
await put('/v1/inbound-lines/pbx', { numbers: ['+380440000002'], username: 'pbx', password: 'correct-password', session })
await put('/v1/trunks/default', {
    address: '127.0.0.1', port: phone.port, username: 'any', password: 'any', caller_number: '+380440000009', max_lines: 5, ringing_seconds: 10,
})
step('two inbound lines and a trunk are set up')

async function wholeTalk() {
    const call = await phone.call(SIP, '0501112233', '380440000001')
    await answered(call)
    const since = Date.now()
    await until('the greeting is heard', () => call.heardMs > 300)
    step('inbound: the agent picked up and greeted')
    call.make(500)
    await until('the reply is heard', () => call.heardMs > 900)
    await sleep(Math.max(0, 13_000 - (Date.now() - since))) // the agent does not hang up in the first seconds
    call.make(1900)
    await until('the agent hangs up', () => call.over === 'they hung up')
    const item = await finished('user_id=phone:%2B380501112233')
    assert.deepEqual([item.direction, item.line_id, item.phone, item.called_number, item.status], ['inbound', 'office', '+380501112233', '+380440000001', 'completed'])
    const report = (await api('GET', `/v1/sessions/${item.session_id}`)).body
    assert.equal(report.outcome, 'finished')
    const said = report.transcript.map((line: { speaker: string; text: string }) => `${line.speaker}: ${line.text}`)
    assert.ok(said.includes('user: hello') && said.includes('agent: You said: hello.'), JSON.stringify(said))
    assert.ok(report.cost_usd > 0)
    step(`inbound: the agent said goodbye and hung up; ${item.talk_seconds} s, ${said.length} turns, $${report.cost_usd.toFixed(3)}`)
}

async function callerHangsUp() {
    const call = await phone.call(SIP, '+380631112233', '+380440000002', { username: 'pbx', password: 'correct-password' })
    await answered(call)
    await until('the greeting is heard', () => call.heardMs > 300)
    call.hangup()
    const item = await finished('user_id=phone:%2B380631112233')
    assert.equal(item.status, 'completed')
    assert.equal((await api('GET', `/v1/sessions/${item.session_id}`)).body.end_reason, 'user_hangup')
    step('inbound with a password: the caller hung up')
}

async function callerGivesUp() {
    const call = await phone.call(SIP, '+380731112233', '+380440000001')
    await until('the call reaches the server', async () => (await list('user_id=phone:%2B380731112233')).length === 1, 20, 15) // the agent answers in a fraction of a second
    assert.equal(call.answered, false)
    call.hangup()
    const item = await finished('user_id=phone:%2B380731112233')
    assert.equal(item.status, 'no_answer', JSON.stringify(item))
    step('inbound: the caller gave up before the answer')
}

async function refused() {
    const blocked = await phone.call(SIP, '+380671112233', '+380440000001')
    const wrong = await phone.call(SIP, '+380501112299', '+380440000002', { username: 'pbx', password: 'wrong-password' })
    await until('both calls are over', () => blocked.over !== null && wrong.over !== null)
    assert.ok(!blocked.answered && !wrong.answered)
    const item = await finished('user_id=phone:%2B380671112233')
    assert.deepEqual([item.status, item.failure_reason], ['failed', 'caller_blocked'])
    assert.equal((await list('user_id=phone:%2B380501112299')).length, 0)
    step(`inbound: a blocked caller got "${blocked.over}", a wrong password "${wrong.over}"`)
}

async function outbound() {
    const taken: Call[] = []
    phone.onCall = (call, to) => {
        if (to.endsWith('2')) {
            return '486 Busy Here'
        }
        taken.push(call)
        return 'answer'
    }
    const made = await api('POST', '/v1/calls', KEY, {
        session, max_attempts: 1, callees: [{ user_id: 'ann', phone: '+380991112231' }, { user_id: 'bob', phone: '+380991112232' }],
    })
    assert.equal(made.status, 201, JSON.stringify(made.body))
    const call = await until('the phone rings', () => taken[0], 30)
    await until('the greeting is heard', () => call.heardMs > 300)
    call.hangup()
    const ann = await finished('user_id=ann')
    const bob = await finished('user_id=bob')
    assert.deepEqual([ann.direction, ann.status, bob.status], ['outbound', 'completed', 'no_answer'])
    const dials = (await api('GET', `/v1/calls/${bob.id}`)).body.dials
    assert.deepEqual([dials[0].result, dials[0].sip_status], ['busy', 486])
    step('outbound: one person answered and hung up, the other was busy')
}

await Promise.all([wholeTalk(), callerHangsUp(), callerGivesUp(), refused(), outbound()])
for (const line of ['office', 'pbx']) {
    assert.equal((await api('DELETE', `/v1/inbound-lines/${line}`)).status, 204)
}
const gone = await phone.call(SIP, '+380501112233', '+380440000001')
// LiveKit does not reply at all to numbers it does not serve, so scanners learn nothing.
await sleep(3000)
assert.equal(gone.answered, false)
assert.equal((await list('user_id=phone:%2B380501112233')).length, 1)
step(`a deleted line does not answer: ${gone.over ?? 'silence'}`)
phone.stop()
console.log('OK')
process.exit(0)
