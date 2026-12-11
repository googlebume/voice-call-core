import { describe, expect, test } from 'bun:test'
import { ServerOptions } from '@livekit/agents'
import {
    LOCAL_INFERENCE_PRELOAD_ENV,
    buildServerOptions,
    computeLoad,
    createJobLimitedLoad,
    skipLocalInferencePreload,
} from './worker-load.js'

const LOAD_THRESHOLD = 0.75
const CPU_LOAD = 0.2

function workerWith(jobs: number): { activeJobs: readonly unknown[] } {
    return { activeJobs: Array.from({ length: jobs }, (_, index) => index) }
}

describe('computeLoad', () => {
    test.each([3, 4, 5])('limit %p: below the limit reports CPU, at or above reports full', (maxJobs) => {
        expect(computeLoad(CPU_LOAD, 0, maxJobs, LOAD_THRESHOLD)).toBe(CPU_LOAD)
        expect(computeLoad(CPU_LOAD, maxJobs - 1, maxJobs, LOAD_THRESHOLD)).toBe(CPU_LOAD)
        expect(computeLoad(CPU_LOAD, maxJobs, maxJobs, LOAD_THRESHOLD)).toBe(1)
        expect(computeLoad(CPU_LOAD, maxJobs + 1, maxJobs, LOAD_THRESHOLD)).toBe(1)
    })

    test('a full worker always reaches the threshold', () => {
        expect(computeLoad(CPU_LOAD, 3, 3, 1.5)).toBe(1.5)
        expect(computeLoad(CPU_LOAD, 3, 3, 1.5)).toBeGreaterThanOrEqual(1.5)
        expect(computeLoad(CPU_LOAD, 3, 3, LOAD_THRESHOLD)).toBeGreaterThanOrEqual(LOAD_THRESHOLD)
    })

    test('high CPU below the limit is passed through', () => {
        expect(computeLoad(0.9, 1, 3, LOAD_THRESHOLD)).toBe(0.9)
    })
})

describe('createJobLimitedLoad', () => {
    test('counts the active jobs of the worker it is asked about', async () => {
        const seen: number[] = []
        const load = createJobLimitedLoad(
            async (worker: { activeJobs: readonly unknown[] }) => {
                seen.push(worker.activeJobs.length)
                return CPU_LOAD
            },
            3,
            LOAD_THRESHOLD,
        )

        expect(await load(workerWith(2))).toBe(CPU_LOAD)
        expect(await load(workerWith(3))).toBe(1)
        expect(seen).toEqual([2, 3])
    })
})

describe('buildServerOptions', () => {
    const settings = { idleProcesses: 1, loadThreshold: LOAD_THRESHOLD, httpPort: 6026 }

    test('without a job limit the options equal the current ones', () => {
        const built = buildServerOptions('/agent.js', { ...settings, maxConcurrentJobs: null })
        const current = new ServerOptions({
            agent: '/agent.js',
            numIdleProcesses: 1,
            loadThreshold: LOAD_THRESHOLD,
            port: 6026,
        })

        expect(built).toEqual(current)
        expect(built.loadFunc).toBe(current.loadFunc)
        expect(built.loadThreshold).toBe(current.loadThreshold)
        expect(built.numIdleProcesses).toBe(current.numIdleProcesses)
        expect(built.port).toBe(current.port)
    })

    test('with a job limit only the load function changes', () => {
        const built = buildServerOptions('/agent.js', { ...settings, maxConcurrentJobs: 3 })
        const current = new ServerOptions({
            agent: '/agent.js',
            numIdleProcesses: 1,
            loadThreshold: LOAD_THRESHOLD,
            port: 6026,
        })

        expect(built.loadFunc).not.toBe(current.loadFunc)
        expect({ ...built, loadFunc: null }).toEqual({ ...current, loadFunc: null })
    })
})

describe('skipLocalInferencePreload', () => {
    test.each([undefined, '', '  '])('an unset value (%p) turns the preload off', (value) => {
        const env: NodeJS.ProcessEnv = value === undefined ? {} : { [LOCAL_INFERENCE_PRELOAD_ENV]: value }
        skipLocalInferencePreload(env)
        expect(env[LOCAL_INFERENCE_PRELOAD_ENV]).toBe('false')
    })

    test('an explicit value from the environment is kept', () => {
        const env: NodeJS.ProcessEnv = { [LOCAL_INFERENCE_PRELOAD_ENV]: 'true' }
        skipLocalInferencePreload(env)
        expect(env[LOCAL_INFERENCE_PRELOAD_ENV]).toBe('true')
    })
})
