import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineLoadLimitsSetCommand } from "../commands.ts"
import { createEngineLoadLimitsSetHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineLoadLimitsSetHandler: CommandHandler<EngineLoadLimitsSetCommand> =
  createEngineLoadLimitsSetHandler(
    engineDependencies,
  )
