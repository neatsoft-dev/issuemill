import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineBudgetSetCommand } from "../commands.ts"
import { createEngineBudgetSetHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineBudgetSetHandler: CommandHandler<EngineBudgetSetCommand> =
  createEngineBudgetSetHandler(
    engineDependencies,
  )
