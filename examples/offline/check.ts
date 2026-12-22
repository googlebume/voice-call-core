// Plays the host's backend and a person with a microphone, and checks the whole way:
// HTTP API -> LiveKit room -> agent -> events -> report. Start it with run.sh.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { AudioFrame, AudioSource, LocalAudioTrack, Room, RoomEvent, TrackPublishOptions, TrackSource, dispose } from '@livekit/rtc-node'
import { KEY, api, step, until } from './host.js'

const RATE = 48_000

/** A person in the room: silent until make() is called. */
class Person {
    readonly heard: { type: string; speaker?: string; text?: string; is_final?: boolean; end_reason?: string; outcome?: string }[] = []
    private readonly room = new Room()
    private readonly source = new AudioSource(RATE, 1)
    private loudUntil = 0
    private talking = true

    async enter(url: string, token: string) {
        this.room.on(RoomEvent.DataReceived, (payload: Uint8Array) => {
            this.heard.push(JSON.parse(new TextDecoder().decode(payload)))
        })
        await this.room.connect(url, token, { autoSubscribe: true, dynacast: false })
        const options = new TrackPublishOptions()
        options.source = TrackSource.SOURCE_MICROPHONE
        await this.room.localParticipant?.publishTrack(LocalAudioTrack.createAudioTrack('mic', this.source), options)
        void this.pump()
        const ready = () =>
            this.room.localParticipant
                ?.publishData(new TextEncoder().encode('{"type":"audio_ready"}'), { topic: 'voice.browser-ready', reliable: true })
                .catch(() => undefined)
        this.room.on(RoomEvent.ParticipantConnected, ready)
        await ready()
    }
    make(ms: number) {
        this.loudUntil = Date.now() + ms
    }
    said(speaker: string, text: string) {
        return this.heard.some((item) => item.type === 'transcript' && item.speaker === speaker && item.text?.includes(text) === true)
    }
    async leave() {
        this.talking = false
        await this.room.disconnect()
    }
    private async pump() {
        const size = RATE / 50
        for (let n = 0; this.talking; n++) {
            const loud = Date.now() < this.loudUntil
            const data = Int16Array.from({ length: size }, (_, i) => (loud ? 9000 * Math.sin((2 * Math.PI * 300 * (n * size + i)) / RATE) : 0))
            await this.source.captureFrame(new AudioFrame(data, RATE, 1, size)).catch(() => undefined)
        }
    }
}

const started = Date.now()

const session = {
    tenant_id: 'demo',
    user_id: `person-${started}`,
    system_prompt: 'You are {{ROLE}}.',
    variables: { ROLE: 'a parrot' },
    voice: { provider: 'offline', model: 'parrot-1', voice: 'beep' },
    outcomes: [{ id: 'finished', description: 'the person said goodbye' }],
}
const made = await api('POST', '/v1/sessions', KEY, session)
assert.equal(made.status, 201, JSON.stringify(made.body))
const { session: { id }, client_token: client, connection } = made.body
step(`session ${id}`)

const person = new Person()
await person.enter(connection.url, connection.token)
await until('the agent greets', () => person.said('agent', 'Hello'), 30)
const live = Date.now()
step('the agent spoke first')
person.make(500)
await until('the agent answers', () => person.said('user', 'hello') && person.said('agent', 'You said: hello'))
step('the agent heard the person and answered')

// The page is closed. After the grace time the agent leaves, the session waits.
await person.leave()
await until('the session is abandoned', async () => (await api('GET', `/v1/client/sessions/${id}`, client)).body.timing.abandoned, 20)
step('the person left, the session is kept')
const back = await api('POST', `/v1/client/sessions/${id}/token`, client)
assert.equal(back.status, 200, JSON.stringify(back.body))
const again = new Person()
await again.enter(back.body.connection.url, back.body.connection.token)
await until('a new agent speaks', () => again.heard.some((item) => item.type === 'transcript' && item.speaker === 'agent'), 30)
step('the person is back, a new agent goes on')

await sleep(Math.max(0, 13_000 - (Date.now() - live))) // the agent does not hang up in the first seconds
await until('the agent hangs up', async () => {
    if (again.heard.some((item) => item.type === 'ended')) {
        return true
    }
    again.make(1900)
    await sleep(5000)
    return again.heard.some((item) => item.type === 'ended')
}, 45)
step('the agent hung up by itself')
await again.leave()

const report = await until('the report', async () => {
    const { body } = await api('GET', `/v1/sessions/${id}?`, KEY)
    return body.status === 'ended' ? body : null
})
assert.equal(report.end_reason, 'agent_hangup')
assert.equal(report.outcome, 'finished')
assert.equal(report.timing.resume_count, 1)
const lines: { speaker: string; text: string; turn_index: number }[] = report.transcript
assert.ok(lines.some((line) => line.speaker === 'user' && line.text.includes('goodbye')), JSON.stringify(lines))
assert.deepEqual(lines.map((line) => line.turn_index), [...lines.keys()], 'turns are numbered across the return')
step(`report: ${lines.length} turns, ${report.timing.elapsed_seconds} s of talk, outcome ${report.outcome}`)
for (const line of lines) {
    console.log(`        ${line.speaker}: ${line.text}`)
}
assert.equal((await api('POST', `/v1/client/sessions/${id}/token`, client)).status, 410)
await dispose()
console.log('OK')
process.exit(0)
