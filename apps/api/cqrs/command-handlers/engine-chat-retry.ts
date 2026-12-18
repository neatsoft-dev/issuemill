import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineChatRetryCommand } from "../commands.ts"
import { createEngineChatRetryHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineChatRetryHandler: CommandHandler<EngineChatRetryCommand> =
  createEngineChatRetryHandler(engineDependencies)
