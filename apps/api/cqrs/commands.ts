import { Command } from "@spy4x/platform/cqrs"
import { RequestInfo } from "@spy4x/platform/request-info"
import {
  type Actor,
  type OnboardingMark,
  type OnboardingStatus,
  type Preferences,
  type PreferencesDevice,
  User,
  type UserPushTokenPublic,
} from "@domain/identity"
import type { WeeklyDigestSetting, WeeklyDigestState } from "@domain/notifications"
import type { FeedbackFields, FeedbackSendResult } from "@domain/feedback"
import type { PushSubscribeRequest } from "@spy4x/platform/model"
import type { SettingsSaveResult } from "@spy4x/platform/universal/settings"
import type {
  AccountGroupChange,
  CeilingChange,
  GroupLimitChange,
  LeadLimitChange,
  LoadLimitsChange,
  PauseChange,
  PrioritiesChange,
  ProjectAccountChange,
  ProjectChecksChange,
  ProjectGroupChange,
  ProjectLiveChange,
  ProjectReviewChange,
  ProjectStopChange,
  RunStop,
  TestPushRequest,
  WaitingAnswer,
  WeeklyIdea,
  WorkstationCpuChange,
  WorkstationCpuRetryResult,
} from "@domain/engine"
export interface UserProfileUpdatePayload {
  actor: Actor
  firstName: string
  lastName: string
  request: RequestInfo
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

export interface UserProfileUpdateResult {
  user: User
}

export class UserProfileUpdateCommand
  implements Command<UserProfileUpdatePayload, UserProfileUpdateResult> {
  __resultType?: UserProfileUpdateResult
  constructor(public data: UserProfileUpdatePayload) {}
}

export interface OnboardingMarkPayload {
  actor: Actor
  /** Which of the two answers the person gave. */
  mark: OnboardingMark
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** The person closed the first-steps checklist, or finished or skipped the tour. */
export class OnboardingMarkCommand implements Command<OnboardingMarkPayload, OnboardingStatus> {
  __resultType?: OnboardingStatus
  constructor(public data: OnboardingMarkPayload) {}
}

export interface PreferencesSavePayload {
  actor: Actor
  /** Unchecked: `{ version, value }`, the version the change was made on and the whole value. */
  request: unknown
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/**
 * The actor saves their display preferences. A refusal is an answer, not an error: a conflict
 * carries the record that won, so the page can show it.
 */
export class PreferencesSaveCommand
  implements Command<PreferencesSavePayload, SettingsSaveResult<Preferences>> {
  __resultType?: SettingsSaveResult<Preferences>
  constructor(public data: PreferencesSavePayload) {}
}

export interface PreferencesDevicePayload {
  actor: Actor
  device: PreferencesDevice
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** The page tells the zone and region format of its device; the first one is kept. */
export class PreferencesDeviceCommand implements Command<PreferencesDevicePayload, void> {
  __resultType?: void
  constructor(public data: PreferencesDevicePayload) {}
}

export interface WeeklyDigestSavePayload {
  actor: Actor
  /** Checked against `weeklyDigestSettingSchema` before the command is made. */
  setting: WeeklyDigestSetting
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** The actor turns their weekly digest off, or on at a weekday, hour and zone. */
export class WeeklyDigestSaveCommand
  implements Command<WeeklyDigestSavePayload, WeeklyDigestState> {
  __resultType?: WeeklyDigestState
  constructor(public data: WeeklyDigestSavePayload) {}
}

export interface FeedbackSendPayload {
  actor: Actor
  /** Checked by `parseFeedback` before the command is made. */
  fields: FeedbackFields
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** The actor sends feedback from the app. */
export class FeedbackSendCommand implements Command<FeedbackSendPayload, FeedbackSendResult> {
  __resultType?: FeedbackSendResult
  constructor(public data: FeedbackSendPayload) {}
}

export interface PushRegisterPayload {
  actor: Actor
  deviceId: string
  subscription: PushSubscribeRequest["subscription"]
  request: RequestInfo
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

export interface PushRegisterResult {
  userPushToken: UserPushTokenPublic
}

export class PushRegisterCommand implements Command<PushRegisterPayload, PushRegisterResult> {
  __resultType?: PushRegisterResult
  constructor(public data: PushRegisterPayload) {}
}

export interface PushRemovePayload {
  actor: Actor
  deviceId: string
  request: RequestInfo
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

export interface PushRemoveResult {
  isSuccess: true
}

export class PushRemoveCommand implements Command<PushRemovePayload, PushRemoveResult> {
  __resultType?: PushRemoveResult
  constructor(public data: PushRemovePayload) {}
}

/**
 * An engine write as the caller sent it. The payload stays unchecked until the handler has checked
 * the role, so a person below administrator is refused before anything of theirs is read.
 */
export interface EngineWritePayload {
  actor: Actor
  /** Unchecked: the operation's payload as the call carried it. */
  payload: unknown
  /** The call's id, for the audit row. */
  requestId: string | null
  /** Makes a retry of this command safe; see the idempotency middleware on the command bus. */
  idempotencyKey?: string
}

/** An administrator answers one "Needs you" row, or marks it done (docs/engine-asks.md). */
export class EngineAnswerCommand implements Command<EngineWritePayload, WaitingAnswer> {
  __resultType?: WaitingAnswer
  constructor(public data: EngineWritePayload) {}
}

/** An administrator undoes an answer; its row waits again. */
export class EngineAnswerUndoCommand implements Command<EngineWritePayload, { id: string }> {
  __resultType?: { id: string }
  constructor(public data: EngineWritePayload) {}
}

/** An administrator approves or skips an idea of a weekly message (docs/weekly-message.md). */
export class EngineWeeklyIdeaAnswerCommand implements Command<EngineWritePayload, WeeklyIdea> {
  __resultType?: WeeklyIdea
  constructor(public data: EngineWritePayload) {}
}

/** An administrator takes back their answer to an idea of a weekly message. */
export class EngineWeeklyIdeaUndoCommand implements Command<EngineWritePayload, WeeklyIdea> {
  __resultType?: WeeklyIdea
  constructor(public data: EngineWritePayload) {}
}

/** What a stop asked of a run comes to: the run and the stop now pending. */
export interface EngineRunStopResult {
  id: string
  stop: RunStop
}

/** An administrator asks a run of the new engine to stop (docs/engine-runs.md, "From the API"). */
export class EngineRunStopCommand implements Command<EngineWritePayload, EngineRunStopResult> {
  __resultType?: EngineRunStopResult
  constructor(public data: EngineWritePayload) {}
}

/** What a message sent to a run comes to: the run and the message's event id. */
export interface EngineRunMessageResult {
  id: string
  messageId: string
}

/** An administrator sends a running run a message (docs/engine-runs.md, "Messages"). */
export class EngineRunMessageCommand
  implements Command<EngineWritePayload, EngineRunMessageResult> {
  __resultType?: EngineRunMessageResult
  constructor(public data: EngineWritePayload) {}
}

/** What a chat question comes to: the chat's id and the new turn's. */
export interface EngineChatSendResult {
  chatId: string
  turnId: string
}

/** An administrator asks a question in a chat (docs/engine-runs.md, "Chat questions"). */
export class EngineChatSendCommand implements Command<EngineWritePayload, EngineChatSendResult> {
  __resultType?: EngineChatSendResult
  constructor(public data: EngineWritePayload) {}
}

/** An administrator has a chat question answered again (docs/engine-runs.md, "Chat questions"). */
export class EngineChatRetryCommand implements Command<EngineWritePayload, EngineChatSendResult> {
  __resultType?: EngineChatSendResult
  constructor(public data: EngineWritePayload) {}
}

/** A project "Add project" registered: its name, its repository `<owner>/<name>`, its account. */
export interface EngineProjectAddResult {
  name: string
  repo: string
  account: string
}

/** An administrator registers a project (docs/engine-projects.md). */
export class EngineProjectAddCommand
  implements Command<EngineWritePayload, EngineProjectAddResult> {
  __resultType?: EngineProjectAddResult
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets a project's lead limit (docs/engine-projects.md, "Set the lead limit"). */
export class EngineProjectLeadLimitCommand implements Command<EngineWritePayload, LeadLimitChange> {
  __resultType?: LeadLimitChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets a group's daily limit (docs/engine-budget.md, "A group's daily limit"). */
export class EngineGroupLimitCommand implements Command<EngineWritePayload, GroupLimitChange> {
  __resultType?: GroupLimitChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator pauses or resumes the new engine (docs/engine-pause.md). */
export class EnginePauseSetCommand implements Command<EngineWritePayload, PauseChange> {
  __resultType?: PauseChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator pauses or resumes one account (docs/engine-pause.md). */
export class EngineAccountPauseSetCommand implements Command<EngineWritePayload, PauseChange> {
  __resultType?: PauseChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator pauses or resumes one group (docs/engine-pause.md). */
export class EngineGroupPauseSetCommand implements Command<EngineWritePayload, PauseChange> {
  __resultType?: PauseChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator turns Live on or off for a project (docs/engine-projects.md). */
export class EngineProjectLiveCommand implements Command<EngineWritePayload, ProjectLiveChange> {
  __resultType?: ProjectLiveChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets a project's required checks and its merge without CI (docs/engine-projects.md). */
export class EngineProjectChecksCommand
  implements Command<EngineWritePayload, ProjectChecksChange> {
  __resultType?: ProjectChecksChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator stops a project or clears its stop (docs/engine-projects.md). */
export class EngineProjectStopCommand implements Command<EngineWritePayload, ProjectStopChange> {
  __resultType?: ProjectStopChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator turns a project's daily review on or off (docs/engine-projects.md). */
export class EngineProjectReviewCommand
  implements Command<EngineWritePayload, ProjectReviewChange> {
  __resultType?: ProjectReviewChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets the account a project runs on (docs/engine-projects.md). */
export class EngineProjectAccountCommand
  implements Command<EngineWritePayload, ProjectAccountChange> {
  __resultType?: ProjectAccountChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator assigns an account to a group or moves it (docs/engine-projects.md). */
export class EngineAccountGroupCommand implements Command<EngineWritePayload, AccountGroupChange> {
  __resultType?: AccountGroupChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator moves a project to another group and account (docs/engine-projects.md). */
export class EngineProjectGroupCommand implements Command<EngineWritePayload, ProjectGroupChange> {
  __resultType?: ProjectGroupChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets the new engine's own lead ceiling (docs/engine-projects.md). */
export class EngineCeilingSetCommand implements Command<EngineWritePayload, CeilingChange> {
  __resultType?: CeilingChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets the new engine's own load-hold limit (docs/queue-limits.md). */
export class EngineLoadLimitsSetCommand implements Command<EngineWritePayload, LoadLimitsChange> {
  __resultType?: LoadLimitsChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets the CPU budgets shared by all groups. */
export class EngineWorkstationCpuSetCommand
  implements Command<EngineWritePayload, WorkstationCpuChange> {
  __resultType?: WorkstationCpuChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator asks the controller to retry applying the shared CPU budgets. */
export class EngineWorkstationCpuRetryCommand
  implements Command<EngineWritePayload, WorkstationCpuRetryResult> {
  __resultType?: WorkstationCpuRetryResult
  constructor(public data: EngineWritePayload) {}
}

/** An administrator sets the new engine's own project priorities (docs/engine-queue.md). */
export class EnginePrioritiesSetCommand implements Command<EngineWritePayload, PrioritiesChange> {
  __resultType?: PrioritiesChange
  constructor(public data: EngineWritePayload) {}
}

/** An administrator asks the engine for a test push (docs/engine-pushes.md, "Test pushes"). */
export class EnginePushTestCommand implements Command<EngineWritePayload, TestPushRequest> {
  __resultType?: TestPushRequest
  constructor(public data: EngineWritePayload) {}
}
