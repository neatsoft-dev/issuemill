import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineProjectReviewCommand } from "../commands.ts"
import { createEngineProjectReviewHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineProjectReviewHandler: CommandHandler<EngineProjectReviewCommand> =
  createEngineProjectReviewHandler(
    engineDependencies,
  )
