import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { UserMFAStatus } from "@domain/identity"
import { attachmentKinds } from "@server/attachments/registry.ts"
import { NOTES_ON } from "@server/notes/setup.ts"
import { noKeptPages } from "../_testing/fake-engine-dependencies.ts"
import { createAttachmentOperations } from "./attachments/attachments.ts"
import { engineOperationsOnBuses } from "./engine/operations.ts"
import { groupOperationsOnBuses } from "./groups/operations.ts"
import { createNotesOperations } from "./notes/switch.ts"
import { onboardingOperationsOnBuses } from "./onboarding/operations.ts"
import { preferencesOperationsOnBuses } from "./preferences/operations.ts"
import { profileOperationsOnBuses } from "./profile/operations.ts"
import { pictureOperationsOnBuses } from "./profile/picture.ts"
import { pushOperationsOnBuses } from "./push/operations.ts"
import { tagOperationsOnBuses } from "./tags/operations.ts"

/** A bus that records every message and its class. A detached `execute` would throw. */
class RecordingBus {
  received: string[] = []
  messages: object[] = []

  execute(message: object): Promise<never> {
    this.messages.push(message)
    this.received.push(message.constructor.name)
    return Promise.resolve({} as never)
  }
}

const actor = {
  userId: 7,
  userMfa: UserMFAStatus.NOT_CONFIGURED,
  sessionSecondFactor: SecondFactorStatus.NotRequired,
}
const groupId = `0190f3a0-0000-7000-8000-000000000001`
const otherGroupId = `0190f3a0-0000-7000-8000-000000000002`
const id = `0190f3a0-0000-7000-8000-000000000003`
const group = { groupId }
const record = { groupId, id }
const versioned = { ...record, version: 1 }
const tag = { ...record, name: `Urgent`, color: `#7c3aed` }
const note = { ...record, title: `Title`, body: `` }
const widget = { groupId, from: `2026-01-01`, to: `2026-01-31`, timeZone: `UTC` }
const attached = { groupId, noteId: id }
const subscription = {
  endpoint: `https://push.example/endpoint`,
  expirationTime: null,
  keys: { auth: `auth-key`, p256dh: `p256dh-key` },
}

/** Every operation: its name, a payload it accepts, and the bus and message it must dispatch. */
const OPERATIONS: ReadonlyArray<[string, unknown, `command` | `query`, string]> = [
  [`group.create`, { id: groupId, name: `Team` }, `command`, `GroupCreateCommand`],
  [`group.list`, undefined, `query`, `GroupListQuery`],
  [`group.get`, group, `query`, `GroupGetQuery`],
  [`group.select`, group, `command`, `GroupSelectCommand`],
  [`group.selected`, undefined, `query`, `GroupSelectedQuery`],
  [`group.rename`, { groupId, name: `Team` }, `command`, `GroupRenameCommand`],
  [
    `group.updateDetails`,
    { groupId, description: ``, color: null, emoji: null },
    `command`,
    `GroupUpdateDetailsCommand`,
  ],
  [`group.delete`, group, `command`, `GroupDeleteCommand`],
  [`group.restore`, group, `command`, `GroupRestoreCommand`],
  [`group.deleted`, undefined, `query`, `GroupDeletedListQuery`],
  [`group.members`, group, `query`, `GroupMembersQuery`],
  [`group.changes`, { groupId, after: 0 }, `query`, `GroupChangesQuery`],
  [`group.setRole`, { groupId, userId: 2, role: 1 }, `command`, `GroupMemberRoleCommand`],
  [`group.removeMember`, { groupId, userId: 2 }, `command`, `GroupMemberRemoveCommand`],
  [`group.leave`, group, `command`, `GroupLeaveCommand`],
  [`group.moveAll`, { groupId, toGroupId: otherGroupId }, `command`, `GroupMoveAllCommand`],
  [`profile.get`, undefined, `query`, `UserProfileGetQuery`],
  [`profile.update`, { firstName: `Ada`, lastName: `King` }, `command`, `UserProfileUpdateCommand`],
  [`onboarding.get`, undefined, `query`, `OnboardingGetQuery`],
  [`onboarding.dismiss`, undefined, `command`, `OnboardingMarkCommand`],
  [`onboarding.tour-seen`, undefined, `command`, `OnboardingMarkCommand`],
  [`preferences.get`, undefined, `query`, `PreferencesGetQuery`],
  [`preferences.save`, { version: 0, value: {} }, `command`, `PreferencesSaveCommand`],
  [
    `preferences.device`,
    { timeZone: `UTC`, locale: `en-US` },
    `command`,
    `PreferencesDeviceCommand`,
  ],
  [`engine.answer`, {}, `command`, `EngineAnswerCommand`],
  [`engine.answer.undo`, {}, `command`, `EngineAnswerUndoCommand`],
  [`engine.run.stop`, {}, `command`, `EngineRunStopCommand`],
  [`engine.run.message`, {}, `command`, `EngineRunMessageCommand`],
  [`engine.chat.send`, {}, `command`, `EngineChatSendCommand`],
  [`engine.chat.retry`, {}, `command`, `EngineChatRetryCommand`],
  [`engine.project.add`, {}, `command`, `EngineProjectAddCommand`],
  [`engine.project.lead-limit`, {}, `command`, `EngineProjectLeadLimitCommand`],
  [`engine.pause.set`, {}, `command`, `EnginePauseSetCommand`],
  [`engine.account_pause.set`, {}, `command`, `EngineAccountPauseSetCommand`],
  [`engine.project.live`, {}, `command`, `EngineProjectLiveCommand`],
  [`engine.project.checks`, {}, `command`, `EngineProjectChecksCommand`],
  [`engine.project.stop`, {}, `command`, `EngineProjectStopCommand`],
  [`engine.project.review`, {}, `command`, `EngineProjectReviewCommand`],
  [`engine.project.account`, {}, `command`, `EngineProjectAccountCommand`],
  [`engine.account.group`, {}, `command`, `EngineAccountGroupCommand`],
  [`engine.project.group`, {}, `command`, `EngineProjectGroupCommand`],
  [`engine.group.limit`, {}, `command`, `EngineGroupLimitCommand`],
  [`engine.ceiling.set`, {}, `command`, `EngineCeilingSetCommand`],
  [`engine.load_limits.set`, {}, `command`, `EngineLoadLimitsSetCommand`],
  [`engine.priorities.set`, {}, `command`, `EnginePrioritiesSetCommand`],
  [`engine.push.test`, {}, `command`, `EnginePushTestCommand`],
  [`push.register`, { deviceId: `device-1`, subscription }, `command`, `PushRegisterCommand`],
  [`push.remove`, { deviceId: `device-1` }, `command`, `PushRemoveCommand`],
  [`push.list`, undefined, `query`, `PushListQuery`],
  [`tag.create`, tag, `command`, `TagCreateCommand`],
  [`tag.update`, { ...tag, version: 1 }, `command`, `TagUpdateCommand`],
  [`tag.delete`, versioned, `command`, `TagDeleteCommand`],
  [`tag.get`, record, `query`, `TagGetQuery`],
  [`tag.list`, group, `query`, `TagListQuery`],
  [`note.create`, note, `command`, `NoteCreateCommand`],
  [`note.update`, { ...note, version: 1 }, `command`, `NoteUpdateCommand`],
  [`note.delete`, versioned, `command`, `NoteDeleteCommand`],
  [`note.restore`, record, `command`, `NoteRestoreCommand`],
  [`note.move`, { groupId, toGroupId: otherGroupId, noteIds: [id] }, `command`, `NoteMoveCommand`],
  [`note.list`, group, `query`, `NoteListQuery`],
  [`note.get`, record, `query`, `NoteGetQuery`],
  [`note.locate`, { id }, `query`, `NoteLocateQuery`],
  [`note.search`, { q: `title` }, `query`, `NoteSearchQuery`],
  [`note.widget.total`, widget, `query`, `NoteTotalWidgetQuery`],
  [`note.widget.added`, widget, `query`, `NoteAddedWidgetQuery`],
  [`note.widget.series`, widget, `query`, `NoteSeriesWidgetQuery`],
  [
    `attachment.sign`,
    { ...attached, name: `a.png`, contentType: `image/png`, size: 1 },
    `command`,
    `AttachmentSignCommand`,
  ],
  [`attachment.confirm`, record, `command`, `AttachmentConfirmCommand`],
  [`attachment.cancel`, record, `command`, `AttachmentCancelCommand`],
  [`attachment.remove`, record, `command`, `AttachmentRemoveCommand`],
  [`attachment.list`, attached, `query`, `AttachmentListQuery`],
  [`attachment.download`, record, `query`, `AttachmentDownloadQuery`],
  [`picture.sign`, { contentType: `image/png`, size: 1 }, `command`, `PictureSignCommand`],
  [`picture.confirm`, { id }, `command`, `PictureConfirmCommand`],
  [`picture.cancel`, { id }, `command`, `PictureCancelCommand`],
  [`picture.remove`, undefined, `command`, `PictureRemoveCommand`],
]

/** Every feature's operations over one pair of recording buses. */
function build(beforeRegister: (userId: number) => Promise<void> = () => Promise.resolve()) {
  const buses = { commandBus: new RecordingBus(), queryBus: new RecordingBus() }
  // No list here is given a cursor or answered with a next page.
  const cursor = {
    encode: () => Promise.reject(new Error(`not used`)),
    decode: () => Promise.reject(new Error(`not used`)),
  }
  const operations = {
    ...groupOperationsOnBuses({ ...buses, cursor }),
    ...profileOperationsOnBuses(buses),
    ...onboardingOperationsOnBuses(buses),
    ...preferencesOperationsOnBuses(buses),
    ...engineOperationsOnBuses({ ...buses, keptPages: noKeptPages }),
    ...pushOperationsOnBuses({ ...buses, beforeRegister }),
    ...tagOperationsOnBuses(buses),
    ...createAttachmentOperations(attachmentKinds(NOTES_ON), {
      sign: (command) => buses.commandBus.execute(command),
      confirm: (command) => buses.commandBus.execute(command),
      cancel: (command) => buses.commandBus.execute(command),
      remove: (command) => buses.commandBus.execute(command),
      list: (query) => buses.queryBus.execute(query),
      download: (query) => buses.queryBus.execute(query),
    }),
    ...createNotesOperations(NOTES_ON, {
      ...buses,
      cursor,
      noteCreated: () => Promise.resolve(),
    }),
    ...pictureOperationsOnBuses(buses),
  }
  return { operations, buses }
}

/** One call of a built operation, as the dispatcher makes it. */
function call(payload: unknown) {
  return {
    actor,
    requestId: `req`,
    signal: new AbortController().signal,
    idempotencyKey: `key`,
    payload,
  }
}

describe(`the features' operations over the buses`, () => {
  it(`lists every built operation in the table below`, () => {
    expect(OPERATIONS.map(([name]) => name).sort()).toEqual(Object.keys(build().operations).sort())
  })

  it(`dispatches each operation's message on its own bus`, async () => {
    for (const [name, payload, bus, message] of OPERATIONS) {
      const { operations, buses } = build()
      await operations[name].handle(call(payload))
      expect({
        name,
        command: buses.commandBus.received,
        query: buses.queryBus.received,
      }).toEqual({ name, command: [], query: [], [bus]: [message] })
    }
  })

  it(`hands each engine command the call's payload and idempotency key`, async () => {
    const engine = OPERATIONS.filter(([name]) => name.startsWith(`engine.`))
    expect(engine.length).toBe(22)
    for (const [name] of engine) {
      const { operations, buses } = build()
      await operations[name].handle(call({ name }))
      expect(buses.commandBus.messages.map((message) => (message as { data: object }).data))
        .toEqual([{ actor, payload: { name }, requestId: `req`, idempotencyKey: `key` }])
    }
  })
})

describe(`push.register's check before registering`, () => {
  const payload = { deviceId: `device-1`, subscription }

  it(`sends nothing and passes the check's error on when it refuses`, async () => {
    const refusal = new Error(`refused`)
    const { operations, buses } = build(() => Promise.reject(refusal))
    await expect(Promise.resolve(operations[`push.register`].handle(call(payload)))).rejects.toBe(
      refusal,
    )
    expect(buses.commandBus.received).toEqual([])
  })

  it(`refuses a bad payload before the check runs`, async () => {
    const checked: number[] = []
    const { operations, buses } = build((userId) => {
      checked.push(userId)
      return Promise.resolve()
    })
    await expect(Promise.resolve(operations[`push.register`].handle(call({})))).rejects.toThrow(
      RealtimeRequestError,
    )
    expect(checked).toEqual([])
    expect(buses.commandBus.received).toEqual([])
  })

  it(`checks the caller first and sends the command once the check passes`, async () => {
    const seen: { userId: number; sent: string[] }[] = []
    const { operations, buses } = build((userId) => {
      seen.push({ userId, sent: [...buses.commandBus.received] })
      return Promise.resolve()
    })
    await operations[`push.register`].handle(call(payload))
    expect(seen).toEqual([{ userId: actor.userId, sent: [] }])
    expect(buses.commandBus.received).toEqual([`PushRegisterCommand`])
  })
})
