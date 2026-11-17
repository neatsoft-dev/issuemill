import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectAddCommand } from "../commands.ts"
import { createEngineProjectAddHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineProjectAddHandler: CommandHandler<EngineProjectAddCommand> =
  createEngineProjectAddHandler(
    engineDependencies,
  )
