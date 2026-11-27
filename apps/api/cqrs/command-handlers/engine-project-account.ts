import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectAccountCommand } from "../commands.ts"
import { createEngineProjectAccountHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

/** `engine.project.account`: sets the Claude account a project runs on. */
export const engineProjectAccountHandler: CommandHandler<EngineProjectAccountCommand> =
  createEngineProjectAccountHandler(engineDependencies)
