import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectGroupCommand } from "../commands.ts"
import { createEngineProjectGroupHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

/** `engine.project.group`: moves a project to another group and account. */
export const engineProjectGroupHandler: CommandHandler<EngineProjectGroupCommand> =
  createEngineProjectGroupHandler(
    engineDependencies,
  )
