import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EnginePushTestCommand } from "../commands.ts"
import { createEnginePushTestHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const enginePushTestHandler: CommandHandler<EnginePushTestCommand> =
  createEnginePushTestHandler(
    engineDependencies,
  )
