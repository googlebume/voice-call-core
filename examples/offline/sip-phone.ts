// A telephone made of two UDP sockets: enough SIP and G.711 to call, to be called, to speak a tone
// and to hear whether the other side makes a sound. For checks on one machine, not for real use.
import { createHash, randomBytes } from 'node:crypto'
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram'
import { EventEmitter, once } from 'node:events'

const HOST = '127.0.0.1'
const id = (bytes = 6) => randomBytes(bytes).toString('hex')
const md5 = (text: string) => createHash('md5').update(text).digest('hex')

function toMulaw(sample: number): number {
    const sign = sample < 0 ? 0x80 : 0
    const value = Math.min(Math.abs(sample), 32635) + 132
    const exponent = Math.floor(Math.log2(value)) - 7
    return ~(sign | (exponent << 4) | ((value >> (exponent + 3)) & 0x0f)) & 0xff
}

function loudness(byte: number): number {
    const value = ~byte & 0xff
    return ((((value & 0x0f) << 3) + 132) << ((value >> 4) & 7)) - 132
}

interface Message {
    first: string
    headers: Map<string, string[]>
    body: string
}

function parse(raw: string): Message {
    const [head = '', body = ''] = raw.split(/\r\n\r\n([\s\S]*)/)
    const [first = '', ...lines] = head.split('\r\n')
    const headers = new Map<string, string[]>()
    for (const line of lines) {
        const at = line.indexOf(':')
        const name = line.slice(0, at).trim().toLowerCase()
        headers.set(name, [...(headers.get(name) ?? []), line.slice(at + 1).trim()])
    }
    return { first, headers, body }
}

const header = (message: Message, name: string) => message.headers.get(name)?.[0] ?? ''
const uriOf = (value: string) => /<([^>]+)>/.exec(value)?.[1] ?? value.split(';')[0] ?? ''

/** One call. Events: 'ringing', 'answered', 'ended' with a reason. */
export class Call extends EventEmitter {
    answered = false
    over: string | null = null
    heardMs = 0
    private loudUntil = 0
    private readonly media: Socket = createSocket('udp4')
    private timer: NodeJS.Timeout | undefined
    hangup: () => void = () => undefined

    async open(): Promise<string> {
        this.media.bind(0)
        await once(this.media, 'listening')
        this.media.on('message', (packet) => {
            if ((packet[1]! & 0x7f) === 0 && packet.subarray(12).some((byte) => loudness(byte) > 1500)) {
                this.heardMs += (packet.length - 12) / 8
            }
        })
        const port = this.media.address().port
        return `v=0\r\no=- 1 1 IN IP4 ${HOST}\r\ns=-\r\nc=IN IP4 ${HOST}\r\nt=0 0\r\nm=audio ${port} RTP/AVP 0\r\na=rtpmap:0 PCMU/8000\r\na=ptime:20\r\na=sendrecv\r\n`
    }
    /** Starts sending sound to the address from the other side's SDP. */
    talk(sdp: string) {
        const host = /c=IN IP4 (\S+)/.exec(sdp)?.[1] ?? HOST
        const port = Number(/m=audio (\d+)/.exec(sdp)?.[1])
        const ssrc = randomBytes(4)
        const begin = performance.now()
        let n = 0
        this.timer = setInterval(() => {
            for (; n * 20 < performance.now() - begin; n++) {
                const packet = Buffer.alloc(172)
                packet[0] = 0x80
                packet.writeUInt16BE(n & 0xffff, 2)
                packet.writeUInt32BE((n * 160) >>> 0, 4)
                ssrc.copy(packet, 8)
                const loud = Date.now() < this.loudUntil
                for (let i = 0; i < 160; i++) {
                    packet[12 + i] = toMulaw(loud ? Math.round(9000 * Math.sin((2 * Math.PI * 300 * (n * 160 + i)) / 8000)) : 0)
                }
                this.media.send(packet, port, host)
            }
        }, 10)
        this.answered = true
        this.emit('answered')
    }
    make(ms: number) {
        this.loudUntil = Date.now() + ms
    }
    end(reason: string) {
        if (this.over === null) {
            this.over = reason
            clearInterval(this.timer)
            this.media.close()
            this.emit('ended', reason)
        }
    }
}

export class SipPhone {
    private readonly socket = createSocket('udp4')
    private readonly waiting = new Map<string, (message: Message, from: RemoteInfo) => void>()
    private readonly live = new Map<string, Call>()
    port = 0
    /** Decides on calls to this phone: 'answer' or a status such as '486 Busy Here'. */
    onCall: (call: Call, to: string) => string = () => '486 Busy Here'

    async start() {
        this.socket.bind(0, HOST)
        await once(this.socket, 'listening')
        this.port = this.socket.address().port
        this.socket.on('message', (raw, from) => {
            const message = parse(raw.toString())
            if (message.first.startsWith('SIP/2.0')) {
                this.waiting.get(header(message, 'call-id'))?.(message, from)
            } else {
                void this.asked(message, from)
            }
        })
    }
    stop() {
        this.socket.close()
    }

    async call(server: number, from: string, to: string, login?: { username: string; password: string }): Promise<Call> {
        const call = new Call()
        const sdp = await call.open()
        const callId = id()
        const target = `sip:${to}@${HOST}:${server}`
        const me = `<sip:${from}@${HOST}:${this.port}>;tag=${id()}`
        let cseq = 1
        let branch = `z9hG4bK${id()}`
        const send = (method: string, uri: string, peer: string, number: number, extra: string[] = [], body = '') => {
            const lines = [
                `${method} ${uri} SIP/2.0`, `Via: SIP/2.0/UDP ${HOST}:${this.port};branch=${branch};rport`, 'Max-Forwards: 70',
                `From: ${me}`, `To: ${peer}`, `Call-ID: ${callId}`, `CSeq: ${number} ${method}`, `Contact: <sip:${from}@${HOST}:${this.port}>`,
                ...extra, ...(body === '' ? [] : ['Content-Type: application/sdp']), `Content-Length: ${body.length}`,
            ]
            this.socket.send(`${lines.join('\r\n')}\r\n\r\n${body}`, server, HOST)
        }
        call.hangup = () => {
            send('CANCEL', target, `<${target}>`, cseq)
        }
        this.waiting.set(callId, (message) => {
            const status = Number(message.first.split(' ')[1])
            if (!header(message, 'cseq').endsWith('INVITE') || status === 100) {
                return
            }
            if (status < 200) {
                call.emit('ringing')
                return
            }
            const peer = header(message, 'to')
            if (status < 300) {
                const contact = uriOf(header(message, 'contact'))
                branch = `z9hG4bK${id()}`
                send('ACK', contact, peer, cseq)
                if (!call.answered) {
                    this.live.set(callId, call)
                    call.hangup = () => {
                        branch = `z9hG4bK${id()}`
                        send('BYE', contact, peer, cseq + 1)
                        call.end('we hung up')
                    }
                    call.talk(message.body)
                }
                return
            }
            send('ACK', target, peer, cseq)
            const challenge = header(message, 'www-authenticate') || header(message, 'proxy-authenticate')
            if ((status === 401 || status === 407) && login !== undefined && cseq === 1) {
                const part = (name: string) => new RegExp(`${name}="?([^",]+)`).exec(challenge)?.[1] ?? ''
                const ha1 = md5(`${login.username}:${part('realm')}:${login.password}`)
                const ha2 = md5(`INVITE:${target}`)
                const qop = part('qop') === '' ? '' : ', qop=auth, nc=00000001, cnonce="abc"'
                const response = md5(qop === '' ? `${ha1}:${part('nonce')}:${ha2}` : `${ha1}:${part('nonce')}:00000001:abc:auth:${ha2}`)
                const name = status === 401 ? 'Authorization' : 'Proxy-Authorization'
                cseq = 2
                branch = `z9hG4bK${id()}`
                send('INVITE', target, `<${target}>`, cseq, [
                    `${name}: Digest username="${login.username}", realm="${part('realm')}", nonce="${part('nonce')}", uri="${target}", response="${response}", algorithm=MD5${qop}`,
                ], sdp)
                return
            }
            call.end(message.first.slice('SIP/2.0 '.length))
        })
        send('INVITE', target, `<${target}>`, cseq, [], sdp)
        return call
    }

    private async asked(message: Message, from: RemoteInfo) {
        const [method = '', uri = ''] = message.first.split(' ')
        const callId = header(message, 'call-id')
        const tag = md5(callId).slice(0, 8)
        const reply = (status: string, body = '') => {
            const lines = [
                `SIP/2.0 ${status}`, ...(message.headers.get('via') ?? []).map((via) => `Via: ${via}`),
                ...(message.headers.get('record-route') ?? []).map((route) => `Record-Route: ${route}`),
                `From: ${header(message, 'from')}`, `To: ${header(message, 'to').includes(';tag=') ? header(message, 'to') : `${header(message, 'to')};tag=${tag}`}`,
                `Call-ID: ${callId}`, `CSeq: ${header(message, 'cseq')}`, `Contact: <sip:phone@${HOST}:${this.port}>`,
                ...(body === '' ? [] : ['Content-Type: application/sdp']), `Content-Length: ${body.length}`,
            ]
            this.socket.send(`${lines.join('\r\n')}\r\n\r\n${body}`, from.port, from.address)
        }
        if (method === 'ACK') {
            return
        }
        if (method !== 'INVITE') {
            reply('200 OK')
            if (method === 'BYE' || method === 'CANCEL') {
                this.live.get(callId)?.end('they hung up')
            }
            return
        }
        if (this.live.has(callId)) {
            return // a repeat of the same INVITE
        }
        const call = new Call()
        this.live.set(callId, call)
        const decision = this.onCall(call, /sip:([^@;]+)/.exec(uri)?.[1] ?? '')
        if (decision !== 'answer') {
            reply(decision)
            call.end(decision)
            return
        }
        reply('180 Ringing')
        const sdp = await call.open()
        reply('200 OK', sdp)
        const contact = uriOf(header(message, 'contact'))
        call.hangup = () => {
            const lines = [
                `BYE ${contact} SIP/2.0`, `Via: SIP/2.0/UDP ${HOST}:${this.port};branch=z9hG4bK${id()};rport`, 'Max-Forwards: 70',
                `From: ${header(message, 'to')};tag=${tag}`, `To: ${header(message, 'from')}`, `Call-ID: ${callId}`, 'CSeq: 1 BYE', 'Content-Length: 0',
            ]
            this.socket.send(`${lines.join('\r\n')}\r\n\r\n`, from.port, from.address)
            call.end('we hung up')
        }
        call.talk(message.body)
    }
}
