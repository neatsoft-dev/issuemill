import {
  PictureCancelCommand,
  PictureConfirmCommand,
  PictureRemoveCommand,
  PictureSignCommand,
} from "@domain/identity"
import {
  createPictureCancelHandler,
  createPictureConfirmHandler,
  createPictureRemoveHandler,
  createPictureSignHandler,
} from "../features/profile/picture.ts"
import { pictureDependencies } from "./picture-dependencies.ts"
import { commandBus } from "@api/services/commandBus.ts"
import {
  AttachmentCancelCommand,
  AttachmentConfirmCommand,
  AttachmentDownloadQuery,
  AttachmentListQuery,
  AttachmentRemoveCommand,
  AttachmentSignCommand,
} from "@domain/notes"
import {
  createAttachmentCancelHandler,
  createAttachmentConfirmHandler,
  createAttachmentDownloadHandler,
  createAttachmentListHandler,
  createAttachmentRemoveHandler,
  createAttachmentSignHandler,
} from "../features/notes/attachments.ts"
import { attachmentDependencies } from "./attachment-dependencies.ts"
import { queryBus } from "@api/services/queryBus.ts"
import { eventBus, subscribe } from "@api/services/eventBus.ts"
import { db, sql } from "@api/services/db.ts"
import { log } from "@api/services/log.ts"
import { config } from "@api/services/config.ts"
import { createIdempotencyMiddleware, PostgresIdempotencyStore } from "@spy4x/server/idempotency"
import { entitlementGate } from "@api/cqrs/entitlements.ts"
import { useCommandMiddleware } from "@api/cqrs/command-middleware.ts"
import {
  EngineAccountGroupCommand,
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineCeilingSetCommand,
  EngineChatRetryCommand,
  EngineChatSendCommand,
  EngineGroupLimitCommand,
  EngineLoadLimitsSetCommand,
  EnginePauseSetCommand,
  EnginePrioritiesSetCommand,
  EngineProjectAccountCommand,
  EngineProjectAddCommand,
  EngineProjectChecksCommand,
  EngineProjectGroupCommand,
  EngineProjectLeadLimitCommand,
  EngineProjectLiveCommand,
  EngineProjectReviewCommand,
  EngineProjectStopCommand,
  EnginePushTestCommand,
  EngineRunMessageCommand,
  EngineRunStopCommand,
  OnboardingMarkCommand,
  PreferencesDeviceCommand,
  PreferencesSaveCommand,
  PushRegisterCommand,
  PushRemoveCommand,
  UserProfileUpdateCommand,
} from "@api/cqrs/commands.ts"
import {
  OnboardingGetQuery,
  PreferencesGetQuery,
  PushListQuery,
  UserProfileGetQuery,
} from "@api/cqrs/queries.ts"
import {
  GroupActivityQuery,
  GroupChangesQuery,
  GroupCreateCommand,
  GroupDeleteCommand,
  GroupDeletedListQuery,
  GroupExportCommand,
  GroupGetQuery,
  GroupImportCheckQuery,
  GroupImportCommand,
  GroupInvitationAcceptCommand,
  GroupInvitationCreateCommand,
  GroupInvitationDeclineCommand,
  GroupInvitationRevokeCommand,
  GroupInvitationsQuery,
  GroupLeaveCommand,
  GroupListQuery,
  GroupMemberRemoveCommand,
  GroupMemberRoleCommand,
  GroupMembersQuery,
  GroupMoveAllCommand,
  GroupRenameCommand,
  GroupRestoreCommand,
  GroupSelectCommand,
  GroupSelectedQuery,
  GroupTransferCommand,
  GroupUpdateDetailsCommand,
  InvitationPreviewQuery,
  MyInvitationsQuery,
} from "@domain/groups"
import {
  createInvitationAcceptHandler,
  createInvitationCreateHandler,
  createInvitationDeclineHandler,
  createInvitationListHandler,
  createInvitationPreviewHandler,
  createInvitationRevokeHandler,
  createMyInvitationsHandler,
} from "../features/groups/invitations.ts"
import { invitationDependencies } from "./invitation-dependencies.ts"
import { userProfileGetHandler } from "@api/cqrs/query-handlers/user-profile-get.ts"
import { createUserProfileUpdateHandler } from "../features/profile/handlers.ts"
import {
  createPushListHandler,
  createPushRegisterHandler,
  createPushRemoveHandler,
} from "../features/push/handlers.ts"
import {
  createOnboardingGetHandler,
  createOnboardingMarkHandler,
} from "../features/onboarding/handlers.ts"
import {
  createPreferencesDeviceHandler,
  createPreferencesGetHandler,
  createPreferencesSaveHandler,
} from "../features/preferences/handlers.ts"
import {
  createGroupChangesHandler,
  createGroupCreateHandler,
  createGroupDeletedListHandler,
  createGroupDeleteHandler,
  createGroupGetHandler,
  createGroupLeaveHandler,
  createGroupListHandler,
  createGroupMemberRemoveHandler,
  createGroupMemberRoleHandler,
  createGroupMembersHandler,
  createGroupMoveAllHandler,
  createGroupRenameHandler,
  createGroupRestoreHandler,
  createGroupSelectedHandler,
  createGroupSelectHandler,
  createGroupUpdateDetailsHandler,
} from "../features/groups/handlers.ts"
import {
  createGroupExportHandler,
  createGroupImportCheckHandler,
  createGroupImportHandler,
} from "../features/groups/files.ts"
import { createGroupActivityHandler } from "../features/groups/activity.ts"
import { wireGroupTransferHandler } from "./command-handlers/group-transfer-wiring.ts"
import { groupFileDependencies } from "./group-file-dependencies.ts"
import { signIn } from "@api/services/auth.ts"
import { getWebPush } from "@api/services/webPush.ts"
import {
  createNotificationListHandler,
  createNotificationMarkAllReadHandler,
  createNotificationMarkReadHandler,
  createNotificationUnreadCountHandler,
} from "../features/notifications/handlers.ts"
import {
  createImportCheckHandler,
  createImportCommitHandler,
  createImportCreateHandler,
  createImportGetHandler,
  createImportListHandler,
  createImportUndoHandler,
} from "../features/imports/handlers.ts"
import { importDependencies } from "./import-dependencies.ts"
import {
  createTagCreateHandler,
  createTagDeleteHandler,
  createTagGetHandler,
  createTagListHandler,
  createTagUpdateHandler,
} from "../features/tags/handlers.ts"
import { tagDependencies } from "./tag-dependencies.ts"
import {
  createNoteCreateHandler,
  createNoteDeleteHandler,
  createNoteGetHandler,
  createNoteListHandler,
  createNoteLocateHandler,
  createNoteMoveHandler,
  createNoteRestoreHandler,
  createNoteSearchHandler,
  createNoteUpdateHandler,
} from "../features/notes/handlers.ts"
import { createNoteSearchLimit } from "../features/notes/search-rate-limit.ts"
import { createRedisRateLimitStore } from "@spy4x/server/kv"
import { kv } from "@api/services/cache.ts"
import {
  createNoteAddedWidgetHandler,
  createNoteSeriesWidgetHandler,
  createNoteTotalWidgetHandler,
} from "../features/notes/widgets.ts"
import { noteDependencies, noteWidgetDependencies } from "./note-dependencies.ts"
import {
  createBillingCheckoutHandler,
  createBillingGetHandler,
  createBillingPortalHandler,
  createBillingTrialHandler,
} from "../features/billing/handlers.ts"
import { billingDependencies } from "./billing-dependencies.ts"
import { engineAnswerHandler } from "@api/cqrs/command-handlers/engine-answer.ts"
import { engineAnswerUndoHandler } from "@api/cqrs/command-handlers/engine-answer-undo.ts"
import { engineChatRetryHandler } from "@api/cqrs/command-handlers/engine-chat-retry.ts"
import { engineChatSendHandler } from "@api/cqrs/command-handlers/engine-chat-send.ts"
import { engineRunMessageHandler } from "@api/cqrs/command-handlers/engine-run-message.ts"
import { engineRunStopHandler } from "@api/cqrs/command-handlers/engine-run-stop.ts"
import { engineProjectAddHandler } from "@api/cqrs/command-handlers/engine-project-add.ts"
import { engineProjectLeadLimitHandler } from "@api/cqrs/command-handlers/engine-project-lead-limit.ts"
import { engineGroupLimitHandler } from "@api/cqrs/command-handlers/engine-group-limit.ts"
import { enginePauseSetHandler } from "@api/cqrs/command-handlers/engine-pause-set.ts"
import { engineProjectLiveHandler } from "@api/cqrs/command-handlers/engine-project-live.ts"
import { engineProjectChecksHandler } from "@api/cqrs/command-handlers/engine-project-checks.ts"
import { engineProjectStopHandler } from "@api/cqrs/command-handlers/engine-project-stop.ts"
import { engineProjectReviewHandler } from "@api/cqrs/command-handlers/engine-project-review.ts"
import { engineProjectAccountHandler } from "@api/cqrs/command-handlers/engine-project-account.ts"
import { engineAccountGroupHandler } from "@api/cqrs/command-handlers/engine-account-group.ts"
import { engineProjectGroupHandler } from "@api/cqrs/command-handlers/engine-project-group.ts"
import { engineCeilingSetHandler } from "@api/cqrs/command-handlers/engine-ceiling-set.ts"
import { engineLoadLimitsSetHandler } from "@api/cqrs/command-handlers/engine-load-limits-set.ts"
import { enginePrioritiesSetHandler } from "@api/cqrs/command-handlers/engine-priorities-set.ts"
import { enginePushTestHandler } from "@api/cqrs/command-handlers/engine-push-test.ts"
import {
  NotificationListQuery,
  NotificationMarkAllReadCommand,
  NotificationMarkReadCommand,
  NotificationUnreadCountQuery,
} from "@domain/notifications"
import {
  NoteAddedWidgetQuery,
  NoteCreateCommand,
  NoteDeleteCommand,
  NoteGetQuery,
  NoteListQuery,
  NoteLocateQuery,
  NoteMoveCommand,
  NoteRestoreCommand,
  NoteSearchQuery,
  NoteSeriesWidgetQuery,
  NoteTotalWidgetQuery,
  NoteUpdateCommand,
} from "@domain/notes"
import {
  TagCreateCommand,
  TagDeleteCommand,
  TagGetQuery,
  TagListQuery,
  TagUpdateCommand,
} from "@domain/tags"
import {
  ImportCheckQuery,
  ImportCommitCommand,
  ImportCreateCommand,
  ImportGetQuery,
  ImportListQuery,
  ImportUndoCommand,
} from "@domain/imports"
import {
  BillingCheckoutCommand,
  BillingGetQuery,
  BillingPortalCommand,
  BillingTrialQuery,
} from "@domain/billing"
import {
  GroupOwnershipTransferredEvent,
  GroupSelectedEvent,
  OnboardingMarkedEvent,
  PreferencesUpdatedEvent,
  PushDevicesUpdatedEvent,
  UserProfileUpdatedEvent,
  UserSignedOutEvent,
} from "@api/cqrs/events.ts"
import { realtimeOnUserProfileUpdatedHandler } from "@api/cqrs/event-handlers/realtime-on-user-profile-updated.ts"
import { realtimeOnGroupSelectedHandler } from "@api/cqrs/event-handlers/realtime-on-group-selected.ts"
import { realtimeOnPushDevicesUpdatedHandler } from "@api/cqrs/event-handlers/realtime-on-push-devices-updated.ts"
import { realtimeOnOnboardingMarkedHandler } from "@api/cqrs/event-handlers/realtime-on-onboarding-marked.ts"
import { realtimeOnPreferencesUpdatedHandler } from "@api/cqrs/event-handlers/realtime-on-preferences-updated.ts"
import { realtimeOnUserSignedOutHandler } from "@api/cqrs/event-handlers/realtime-on-user-signed-out.ts"
import { pushOnOwnershipTransferredHandler } from "@api/cqrs/event-handlers/push-on-ownership-transferred.ts"

// Audit rows have no listener: sign-up, sign-in, sign-out and the profile change write their
// `auth_audits` row in the transaction of the change itself, so the change and its row are kept
// or undone together.
//
// Every listener is best-effort: a failure is logged and counted (`services/eventBus.ts`) and
// nothing retries it, because the in-process bus holds no copy of the event.
//
// - The socket-closing listener is best-effort by nature: sockets live in this process and the
//   worker, which runs outbox jobs, cannot close them. Its durable backstop is already in place:
//   every socket is revalidated on a timer (`realtime.startRevalidation`) and before each
//   request, so a failure here delays the close by one interval at most.
// - The hint listeners are best-effort for the same reason. A hint a tab misses is caught up
//   by the read the page makes whenever its socket opens again.
// - The push to a group's new owner is a courtesy: the transfer is already committed, and the new
//   owner sees it in their groups whether the push arrives or not.
subscribe(UserSignedOutEvent, realtimeOnUserSignedOutHandler)
subscribe(UserProfileUpdatedEvent, realtimeOnUserProfileUpdatedHandler)
subscribe(PushDevicesUpdatedEvent, realtimeOnPushDevicesUpdatedHandler)
subscribe(OnboardingMarkedEvent, realtimeOnOnboardingMarkedHandler)
subscribe(PreferencesUpdatedEvent, realtimeOnPreferencesUpdatedHandler)
subscribe(GroupSelectedEvent, realtimeOnGroupSelectedHandler)
subscribe(GroupOwnershipTransferredEvent, pushOnOwnershipTransferredHandler)

// After the session gate (added where the bus is built), in the order `command-middleware.ts`
// explains. The idempotency store needs the database, so it is attached here and not there.
useCommandMiddleware(commandBus, {
  idempotency: createIdempotencyMiddleware({
    store: new PostgresIdempotencyStore(sql),
    onStoreFailure: log,
  }),
  entitlements: entitlementGate,
})

commandBus.register(
  UserProfileUpdateCommand,
  createUserProfileUpdateHandler({ db, emit: (event) => eventBus.emit(event) }),
)
commandBus.register(
  PushRegisterCommand,
  createPushRegisterHandler({ webPush: getWebPush, emit: (event) => eventBus.emit(event) }),
)
commandBus.register(
  PushRemoveCommand,
  createPushRemoveHandler({ webPush: getWebPush, emit: (event) => eventBus.emit(event) }),
)
commandBus.register(
  OnboardingMarkCommand,
  createOnboardingMarkHandler({ onboarding: db.onboarding, emit: (event) => eventBus.emit(event) }),
)
commandBus.register(EngineAnswerCommand, engineAnswerHandler)
commandBus.register(EngineAnswerUndoCommand, engineAnswerUndoHandler)
commandBus.register(EngineRunStopCommand, engineRunStopHandler)
commandBus.register(EngineRunMessageCommand, engineRunMessageHandler)
commandBus.register(EngineChatSendCommand, engineChatSendHandler)
commandBus.register(EngineChatRetryCommand, engineChatRetryHandler)
commandBus.register(EngineProjectAddCommand, engineProjectAddHandler)
commandBus.register(EngineProjectLeadLimitCommand, engineProjectLeadLimitHandler)
commandBus.register(EngineGroupLimitCommand, engineGroupLimitHandler)
commandBus.register(EnginePauseSetCommand, enginePauseSetHandler)
commandBus.register(EngineProjectLiveCommand, engineProjectLiveHandler)
commandBus.register(EngineProjectChecksCommand, engineProjectChecksHandler)
commandBus.register(EngineProjectStopCommand, engineProjectStopHandler)
commandBus.register(EngineProjectReviewCommand, engineProjectReviewHandler)
commandBus.register(EngineProjectAccountCommand, engineProjectAccountHandler)
commandBus.register(EngineAccountGroupCommand, engineAccountGroupHandler)
commandBus.register(EngineProjectGroupCommand, engineProjectGroupHandler)
commandBus.register(EngineCeilingSetCommand, engineCeilingSetHandler)
commandBus.register(EngineLoadLimitsSetCommand, engineLoadLimitsSetHandler)
commandBus.register(EnginePrioritiesSetCommand, enginePrioritiesSetHandler)
commandBus.register(EnginePushTestCommand, enginePushTestHandler)
commandBus.register(
  PreferencesSaveCommand,
  createPreferencesSaveHandler({
    preferences: db.preferences,
    emit: (event) => eventBus.emit(event),
  }),
)
commandBus.register(
  PreferencesDeviceCommand,
  createPreferencesDeviceHandler({ preferences: db.preferences }),
)
commandBus.register(GroupCreateCommand, createGroupCreateHandler(db.group))
commandBus.register(
  GroupSelectCommand,
  createGroupSelectHandler(db.group, { emit: (event) => eventBus.emit(event) }),
)
commandBus.register(GroupRenameCommand, createGroupRenameHandler(db.group))
commandBus.register(GroupUpdateDetailsCommand, createGroupUpdateDetailsHandler(db.group))
commandBus.register(GroupDeleteCommand, createGroupDeleteHandler(db.group))
commandBus.register(GroupRestoreCommand, createGroupRestoreHandler(db.group))
commandBus.register(GroupMemberRoleCommand, createGroupMemberRoleHandler(db.group))
commandBus.register(GroupMemberRemoveCommand, createGroupMemberRemoveHandler(db.group))
commandBus.register(GroupLeaveCommand, createGroupLeaveHandler(db.group))
commandBus.register(GroupTransferCommand, wireGroupTransferHandler({ db, signIn, eventBus }))
commandBus.register(GroupMoveAllCommand, createGroupMoveAllHandler(db.group, db.groupData))
commandBus.register(GroupExportCommand, createGroupExportHandler(groupFileDependencies))
commandBus.register(GroupImportCommand, createGroupImportHandler(groupFileDependencies))
commandBus.register(
  GroupInvitationCreateCommand,
  createInvitationCreateHandler(invitationDependencies),
)
commandBus.register(
  GroupInvitationRevokeCommand,
  createInvitationRevokeHandler(invitationDependencies),
)
commandBus.register(
  GroupInvitationAcceptCommand,
  createInvitationAcceptHandler(invitationDependencies),
)
commandBus.register(
  GroupInvitationDeclineCommand,
  createInvitationDeclineHandler(invitationDependencies),
)
commandBus.register(PictureSignCommand, createPictureSignHandler(pictureDependencies))
commandBus.register(PictureConfirmCommand, createPictureConfirmHandler(pictureDependencies))
commandBus.register(PictureCancelCommand, createPictureCancelHandler(pictureDependencies))
commandBus.register(PictureRemoveCommand, createPictureRemoveHandler(pictureDependencies))
commandBus.register(ImportCreateCommand, createImportCreateHandler(importDependencies))
commandBus.register(ImportCommitCommand, createImportCommitHandler(importDependencies))
commandBus.register(ImportUndoCommand, createImportUndoHandler(importDependencies))
queryBus.register(ImportGetQuery, createImportGetHandler(importDependencies))
queryBus.register(ImportListQuery, createImportListHandler(importDependencies))
queryBus.register(ImportCheckQuery, createImportCheckHandler(importDependencies))
commandBus.register(BillingCheckoutCommand, createBillingCheckoutHandler(billingDependencies))
commandBus.register(BillingPortalCommand, createBillingPortalHandler(billingDependencies))
queryBus.register(UserProfileGetQuery, userProfileGetHandler)
queryBus.register(PushListQuery, createPushListHandler({ webPush: getWebPush }))
queryBus.register(OnboardingGetQuery, createOnboardingGetHandler({ onboarding: db.onboarding }))
queryBus.register(PreferencesGetQuery, createPreferencesGetHandler({ preferences: db.preferences }))
queryBus.register(GroupListQuery, createGroupListHandler(db.group))
queryBus.register(GroupGetQuery, createGroupGetHandler(db.group))
queryBus.register(GroupImportCheckQuery, createGroupImportCheckHandler(groupFileDependencies))
queryBus.register(GroupSelectedQuery, createGroupSelectedHandler(db.group))
queryBus.register(GroupDeletedListQuery, createGroupDeletedListHandler(db.group))
queryBus.register(GroupMembersQuery, createGroupMembersHandler(db.group))
queryBus.register(GroupChangesQuery, createGroupChangesHandler(db.group, db.groupChanges))
queryBus.register(GroupActivityQuery, createGroupActivityHandler(db.group, db.groupActivity))
queryBus.register(GroupInvitationsQuery, createInvitationListHandler(invitationDependencies))
queryBus.register(InvitationPreviewQuery, createInvitationPreviewHandler(invitationDependencies))
queryBus.register(MyInvitationsQuery, createMyInvitationsHandler(invitationDependencies))
queryBus.register(BillingGetQuery, createBillingGetHandler(billingDependencies))
queryBus.register(BillingTrialQuery, createBillingTrialHandler(billingDependencies))
queryBus.register(NotificationListQuery, createNotificationListHandler(db.notification))
queryBus.register(
  NotificationUnreadCountQuery,
  createNotificationUnreadCountHandler(db.notification),
)
commandBus.register(NotificationMarkReadCommand, createNotificationMarkReadHandler(db.notification))
commandBus.register(
  NotificationMarkAllReadCommand,
  createNotificationMarkAllReadHandler(db.notification),
)

// The notes example: off with NOTES=false, and then the buses refuse every note, tag, attachment
// and note-widget command and query as one with no handler.
if (config.notes.on) {
  commandBus.register(NoteCreateCommand, createNoteCreateHandler(noteDependencies))
  commandBus.register(NoteUpdateCommand, createNoteUpdateHandler(noteDependencies))
  commandBus.register(NoteDeleteCommand, createNoteDeleteHandler(noteDependencies))
  commandBus.register(NoteRestoreCommand, createNoteRestoreHandler(noteDependencies))
  commandBus.register(NoteMoveCommand, createNoteMoveHandler(noteDependencies))
  commandBus.register(TagCreateCommand, createTagCreateHandler(tagDependencies))
  commandBus.register(AttachmentSignCommand, createAttachmentSignHandler(attachmentDependencies))
  commandBus.register(
    AttachmentConfirmCommand,
    createAttachmentConfirmHandler(attachmentDependencies),
  )
  commandBus.register(
    AttachmentRemoveCommand,
    createAttachmentRemoveHandler(attachmentDependencies),
  )
  commandBus.register(
    AttachmentCancelCommand,
    createAttachmentCancelHandler(attachmentDependencies),
  )
  commandBus.register(TagUpdateCommand, createTagUpdateHandler(tagDependencies))
  commandBus.register(TagDeleteCommand, createTagDeleteHandler(tagDependencies))
  queryBus.register(NoteListQuery, createNoteListHandler(noteDependencies))
  queryBus.register(NoteGetQuery, createNoteGetHandler(noteDependencies))
  queryBus.register(NoteLocateQuery, createNoteLocateHandler(noteDependencies))
  queryBus.register(
    NoteSearchQuery,
    createNoteSearchHandler({
      notes: noteDependencies.notes,
      searchAllowed: createNoteSearchLimit({
        store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
      }),
    }),
  )
  queryBus.register(NoteTotalWidgetQuery, createNoteTotalWidgetHandler(noteWidgetDependencies))
  queryBus.register(NoteAddedWidgetQuery, createNoteAddedWidgetHandler(noteWidgetDependencies))
  queryBus.register(NoteSeriesWidgetQuery, createNoteSeriesWidgetHandler(noteWidgetDependencies))
  queryBus.register(TagListQuery, createTagListHandler(tagDependencies))
  queryBus.register(AttachmentListQuery, createAttachmentListHandler(attachmentDependencies))
  queryBus.register(
    AttachmentDownloadQuery,
    createAttachmentDownloadHandler(attachmentDependencies),
  )
  queryBus.register(TagGetQuery, createTagGetHandler(tagDependencies))
}

console.log("✅ CQRS handlers initialized")
