import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineCeilingSetCommand } from "../commands.ts"
import { createEngineCeilingSetHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineCeilingSetHandler: CommandHandler<EngineCeilingSetCommand> =
  createEngineCeilingSetHandler(
    engineDependencies,
  )
