// What both checks share: the host's side of the HTTP API.
const CORE = process.env['VOICE_CORE_URL'] ?? 'http://127.0.0.1:8080'
export const KEY = process.env['HOST_API_KEY'] ?? ''

export async function api(method: string, path: string, token = KEY, body?: object) {
    const response = await fetch(CORE + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, body: (text === '' ? null : JSON.parse(text)) as any }
}

export async function until<T>(what: string, check: () => T | Promise<T>, seconds = 20, everyMs = 100): Promise<NonNullable<T>> {
    const deadline = Date.now() + seconds * 1000
    while (Date.now() < deadline) {
        const value = await check()
        if (value) {
            return value as NonNullable<T>
        }
        await new Promise((resolve) => setTimeout(resolve, everyMs))
    }
    throw new Error(`did not happen in ${seconds} s: ${what}`)
}

const started = Date.now()
export const step = (text: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s  ${text}`)
