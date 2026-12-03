import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectChecksCommand } from "../commands.ts"
import { createEngineProjectChecksHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineProjectChecksHandler: CommandHandler<EngineProjectChecksCommand> =
  createEngineProjectChecksHandler(engineDependencies)
