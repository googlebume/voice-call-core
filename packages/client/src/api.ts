import type { Connection, SessionView, Started } from './contracts.js'

/** The server refused. `code` is stable, `message` is for logs. */
export class VoiceApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
    ) {
        super(message)
        this.name = 'VoiceApiError'
    }
    /** An outage or a rate limit: the same request may work a little later. */
    get temporary(): boolean {
        return this.status === 0 || this.status === 429 || this.status >= 500
    }
}

export class ClientApi {
    constructor(
        private readonly baseUrl: string,
        private readonly send: typeof fetch,
        private readonly timeoutMs = 15_000,
    ) {}

    session(id: string, token: string): Promise<SessionView> {
        return this.request('GET', `sessions/${id}`, token)
    }
    token(id: string, token: string): Promise<{ session: SessionView; connection: Connection }> {
        return this.request('POST', `sessions/${id}/token`, token)
    }
    pause(id: string, token: string, paused: boolean): Promise<SessionView> {
        return this.request('POST', `sessions/${id}/pause`, token, { paused })
    }
    end(id: string, token: string, keepalive = false): Promise<SessionView> {
        return this.request('POST', `sessions/${id}/end`, token, undefined, keepalive)
    }
    poll(ticketId: string, token: string): Promise<Started> {
        return this.request('GET', `queue/${ticketId}`, token)
    }
    async leaveQueue(ticketId: string, token: string): Promise<void> {
        await this.request('DELETE', `queue/${ticketId}`, token, undefined, true)
    }

    private async request<T>(method: string, path: string, token: string, body?: object, keepalive = false): Promise<T> {
        let response: Response
        let text: string
        try {
            response = await this.send(`${this.baseUrl.replace(/\/+$/, '')}/v1/client/${path}`, {
                method,
                keepalive,
                headers: {
                    Authorization: `Bearer ${token}`,
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(this.timeoutMs),
            })
            text = await response.text()
        } catch (error) {
            throw new VoiceApiError(0, 'network', error instanceof Error ? error.message : String(error))
        }
        let answer: unknown
        try {
            answer = text === '' ? undefined : JSON.parse(text)
        } catch {
            throw new VoiceApiError(response.ok ? 502 : response.status, 'bad_answer', `HTTP ${response.status} is not JSON`)
        }
        if (!response.ok) {
            const problem = (answer as { error?: { code?: string; message?: string } } | undefined)?.error
            throw new VoiceApiError(response.status, problem?.code ?? 'unknown', problem?.message ?? `HTTP ${response.status}`)
        }
        return answer as T
    }
}
