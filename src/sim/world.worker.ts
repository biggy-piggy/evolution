/// <reference lib="webworker" />

import { createCheckpoints } from '../save/checkpoints'
import type { Command } from './protocol'
import { createPersistentRuntime } from './persistence'

const worker = self as unknown as DedicatedWorkerGlobalScope
const runtime = createPersistentRuntime(reply => worker.postMessage(reply), createCheckpoints, () => performance.now())
worker.onmessage = ({ data }: MessageEvent<Command>) => { void runtime.command(data) }
worker.setInterval(runtime.update, 50)
