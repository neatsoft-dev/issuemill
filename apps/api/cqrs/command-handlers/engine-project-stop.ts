import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectStopCommand } from "../commands.ts"
import { createEngineProjectStopHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineProjectStopHandler: CommandHandler<EngineProjectStopCommand> =
  createEngineProjectStopHandler(
    engineDependencies,
  )
