import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineAccountGroupCommand } from "../commands.ts"
import { createEngineAccountGroupHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

/** `engine.account.group`: assigns a Claude account to a group or moves it. */
export const engineAccountGroupHandler: CommandHandler<EngineAccountGroupCommand> =
  createEngineAccountGroupHandler(
    engineDependencies,
  )
