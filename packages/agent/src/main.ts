#!/usr/bin/env node
import { createVoiceAgent } from './agent.js'
import { runWorker } from './worker.js'

export default createVoiceAgent()

runWorker(import.meta.url)
