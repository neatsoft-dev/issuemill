import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectLeadLimitCommand } from "../commands.ts"
import { createEngineProjectLeadLimitHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineProjectLeadLimitHandler: CommandHandler<EngineProjectLeadLimitCommand> =
  createEngineProjectLeadLimitHandler(
    engineDependencies,
  )
