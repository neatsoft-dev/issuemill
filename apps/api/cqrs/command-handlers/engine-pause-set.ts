import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EnginePauseSetCommand } from "../commands.ts"
import { createEnginePauseSetHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const enginePauseSetHandler: CommandHandler<EnginePauseSetCommand> =
  createEnginePauseSetHandler(
    engineDependencies,
  )
