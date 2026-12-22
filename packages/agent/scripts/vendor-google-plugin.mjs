// Rebuilds vendor/agents-plugin-google from the installed and already patched plugin
// (patchedDependencies in the root package.json). Run it after changing the version or the patch.
import { cpSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const source = realpathSync(join(root, 'node_modules/@livekit/agents-plugin-google'))
const target = join(root, 'vendor/agents-plugin-google')
const notice = readFileSync(join(target, 'NOTICE.md'), 'utf8')

rmSync(target, { recursive: true, force: true })
cpSync(join(source, 'dist'), target, {
    recursive: true,
    filter: (path) =>
        statSync(path).isDirectory() || (/\.(js|d\.ts)$/.test(path) && !/\.test\./.test(path)),
})
cpSync(join(source, 'LICENSE'), join(target, 'LICENSE'))
for (const name of readdirSync(target, { recursive: true })) {
    const path = join(target, name)
    if (/\.(js|d\.ts)$/.test(path)) {
        writeFileSync(path, readFileSync(path, 'utf8').replace(/^\/\/# sourceMappingURL=.*$/gm, ''))
    }
}
writeFileSync(join(target, 'NOTICE.md'), notice)
