import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectLiveCommand } from "../commands.ts"
import { createEngineProjectLiveHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineProjectLiveHandler: CommandHandler<EngineProjectLiveCommand> =
  createEngineProjectLiveHandler(
    engineDependencies,
  )
