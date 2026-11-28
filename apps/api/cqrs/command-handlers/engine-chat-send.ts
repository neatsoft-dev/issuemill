import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { EngineChatSendCommand } from "../commands.ts"
import { createEngineChatSendHandler } from "../../features/engine/handlers.ts"
import { engineDependencies } from "../engine-dependencies.ts"

export const engineChatSendHandler: CommandHandler<EngineChatSendCommand> =
  createEngineChatSendHandler(engineDependencies)
