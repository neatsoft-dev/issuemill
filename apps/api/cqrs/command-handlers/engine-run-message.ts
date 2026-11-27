import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineRunMessageCommand } from "../commands.ts"
import { createEngineRunMessageHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineRunMessageHandler: CommandHandler<EngineRunMessageCommand> =
  createEngineRunMessageHandler(engineDependencies)
