import { createHash } from 'node:crypto'
import { lstatSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { log } from './logger.js'

/**
 * LiveKit starts a job process by the path of the entry file and breaks when the path has a space.
 * Such a path is served through a symlink; Node resolves imports from the real location anyway.
 */
export function resolveAgentEntry(entryUrl: string): string {
    const self = fileURLToPath(entryUrl)
    if (!self.includes(' ')) {
        return self
    }
    const directory = dirname(self)
    const hash = createHash('sha256').update(directory).digest('hex').slice(0, 12)
    const link = join(tmpdir(), `voice-call-core-${process.getuid?.() ?? 0}-${hash}`)
    try {
        const stat = lstatSync(link, { throwIfNoEntry: false })
        if (stat !== undefined) {
            if (!stat.isSymbolicLink()) {
                throw new Error(`${link} exists and is not a symlink`)
            }
            unlinkSync(link)
        }
        symlinkSync(directory, link)
    } catch (err) {
        log.warn('spaceless agent entry symlink failed', {
            error: err instanceof Error ? err.message : String(err),
        })
        return self
    }
    return join(link, basename(self))
}
