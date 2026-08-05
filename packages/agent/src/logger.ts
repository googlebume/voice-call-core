export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogFields {
    session_id?: string
    room?: string
    [key: string]: string | number | boolean | null | undefined
}

const LEVEL_ORDER: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
}

function resolveMinLevel(): LogLevel {
    const raw = process.env['LOG_LEVEL']?.toLowerCase()
    if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
        return raw
    }
    const isDev = process.argv.includes('dev')
    return isDev ? 'debug' : 'info'
}

const minLevel = resolveMinLevel()

function write(level: LogLevel, msg: string, fields: LogFields = {}): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) {
        return
    }
    const entry: Record<string, string | number | boolean | null> = {
        level,
        msg,
        ts: new Date().toISOString(),
    }
    for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) {
            entry[key] = value
        }
    }
    process.stdout.write(`${JSON.stringify(entry)}\n`)
}

export function truncateText(text: string, max = 80): string {
    if (text.length <= max) {
        return text
    }
    return `${text.slice(0, max)}…`
}

export const log = {
    debug(msg: string, fields?: LogFields): void {
        write('debug', msg, fields)
    },
    info(msg: string, fields?: LogFields): void {
        write('info', msg, fields)
    },
    warn(msg: string, fields?: LogFields): void {
        write('warn', msg, fields)
    },
    error(msg: string, fields?: LogFields): void {
        write('error', msg, fields)
    },
}
