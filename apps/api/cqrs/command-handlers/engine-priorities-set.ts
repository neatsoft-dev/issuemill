import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EnginePrioritiesSetCommand } from "../commands.ts"
import { createEnginePrioritiesSetHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const enginePrioritiesSetHandler: CommandHandler<EnginePrioritiesSetCommand> =
  createEnginePrioritiesSetHandler(
    engineDependencies,
  )
