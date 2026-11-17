import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineAnswerUndoCommand } from "../commands.ts"
import { createEngineAnswerUndoHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineAnswerUndoHandler: CommandHandler<EngineAnswerUndoCommand> =
  createEngineAnswerUndoHandler(engineDependencies)
