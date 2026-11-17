import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineAnswerCommand } from "../commands.ts"
import { createEngineAnswerHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineAnswerHandler: CommandHandler<EngineAnswerCommand> = createEngineAnswerHandler(
  engineDependencies,
)
