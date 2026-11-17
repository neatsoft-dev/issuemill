import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineRunStopCommand } from "../commands.ts"
import { createEngineRunStopHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineRunStopHandler: CommandHandler<EngineRunStopCommand> =
  createEngineRunStopHandler(engineDependencies)
