/// <reference lib="webworker" />

import { createGame } from './crossing'
import type { Command, Reply } from './protocol'
import { createRuntime } from './runtime'

const worker = self as unknown as DedicatedWorkerGlobalScope
const runtime = createRuntime(createGame, (reply: Reply) => worker.postMessage(reply))
worker.onmessage = ({ data }: MessageEvent<Command>) => runtime.command(data, performance.now())
worker.setInterval(() => runtime.update(performance.now()), 50)
