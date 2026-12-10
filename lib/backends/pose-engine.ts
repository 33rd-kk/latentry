// The engine that finds people and draws skeletons for backends that cannot
// themselves (ComfyUI's built-in graph, an A1111 web UI): Latentry's own,
// whose pose detection runs on the CPU whatever model it has loaded. The
// picture goes there, never to the other backend.

import { engineBackends } from '@/lib/engine/supervisor'
import { DiffusersAdapter } from './diffusers'
import type { BackendAdapter } from './types'

/** Finds a running engine to draw skeletons with; null when none runs. Separable for the verify scripts. */
export type PoseReader = () => Pick<BackendAdapter, 'pose'> | null

/** The first of Latentry's running engines. */
export function runningEngine(): Pick<BackendAdapter, 'pose'> | null {
  const engine = engineBackends()[0]
  return engine ? new DiffusersAdapter(engine) : null
}
