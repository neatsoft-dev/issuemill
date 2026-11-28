import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineGroupLimitCommand } from "../commands.ts"
import { createEngineGroupLimitHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

/** `engine.group.limit`: sets a group's daily limit. */
export const engineGroupLimitHandler: CommandHandler<EngineGroupLimitCommand> =
  createEngineGroupLimitHandler(
    engineDependencies,
  )
