import { createApiApp } from "./app.ts"
import { db, listenSql, sql } from "@api/services/db.ts"
import { config } from "@api/services/config.ts"
import { log } from "@api/services/log.ts"
import { parseAuth, signIn } from "@api/services/auth.ts"
import { eventBus } from "@api/services/eventBus.ts"
import { getWebPush } from "@api/services/webPush.ts"
import { ONE_HOUR_IN_MILLISECONDS } from "@spy4x/platform/universal/time-constants"
import { startIntervalRunner } from "@spy4x/platform/server/interval-runner"
import { createAuthRoute } from "./routes/auth.ts"
import { createOAuthRoute } from "./routes/auth-oauth.ts"
import { createGuestRoute } from "./routes/auth-guest.ts"
import { GUEST_LIMITED_PATHS, refuseGuests } from "./middlewares/guest-limits.ts"
import { type GuestLimitedAction, GuestReminderKind } from "@domain/identity"
import { createPasskeyRoute } from "./routes/auth-passkeys.ts"
import { createPushNotificationRoute } from "./routes/pushNotification.ts"
import { createUsersRoute } from "./routes/users.ts"
import { wsRoute } from "./routes/ws.ts"
import { createNotificationsRoute } from "./routes/notifications.ts"
import { notificationCursor } from "./services/notification-cursor.ts"
import { runListCursor } from "./services/run-list-cursor.ts"
import { createGroupActivityRoute } from "./routes/group-activity.ts"
import { createGroupsRoute } from "./routes/groups.ts"
import { createGroupFilesRoute } from "./routes/group-files.ts"
import { createGroupFileRateLimits } from "./features/groups/file-rate-limits.ts"
import { createImportsRoute } from "./routes/imports.ts"
import { createApiTokensRoute } from "./routes/api-tokens.ts"
import { createEngineRoute } from "./routes/engine.ts"
import {
  createDictation,
  createDictationLimit,
  createProviderPorts,
} from "./features/engine/dictation.ts"
import { scopedPage, viewerOverview } from "@server/engine-overview/read-overview.ts"
import {
  readGroupScope,
  readProjectGroups,
  readSelectedScope,
} from "@server/engine-settings/groups.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { readDigestListFor, readDigestPageFor } from "@server/engine-report/+lib.ts"
import { readChat, readChats } from "@server/engine-runs/chat-read.ts"
import {
  chatImagesFull,
  deleteChatImage,
  keepChatImage,
  readChatImage,
  stripChatImage,
} from "@server/engine-runs/chat-images.ts"
import { readPushStatus } from "@server/engine-pushes/+lib.ts"
import { readRunPage } from "@server/engine-overview/runs.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { checkProject } from "@server/engine-overview/check-project.ts"
import { createMcpRoute } from "./routes/mcp.ts"
import { tokenReader } from "@server/engine-overview/tools.ts"
import { liveUserRole } from "@server/auth/admin-users.ts"
import { mountNotesRoutes } from "./features/notes/switch.ts"
import { createTokenApiRoute } from "./routes/token-api.ts"
import { tokenApiResources } from "./services/token-api.ts"
import { createTagsRoute } from "./routes/tags.ts"
import { createDataExportRoute } from "./routes/data-export.ts"
import { createPictureRoute } from "./routes/pictures.ts"
import {
  latestDataExport,
  readyDataExportFile,
  requestDataExport,
} from "@server/auth/data-export.ts"
import { createAdminRoute } from "./routes/admin/+routes.ts"
import { isRestrictedInDemo, retirePublicDemoAdmin } from "./services/demo-admin.ts"
import { adminModuleRoutes } from "./routes/admin/registry.ts"
import { createAdminOwnPreferencesRoute } from "./routes/admin/own-preferences.ts"
import { createAdminBlogUploadTokensRoute } from "./routes/admin/blog-upload-tokens.ts"
import { createBlogVideosRoute } from "./routes/admin/blog-videos.ts"
import { createBlogUploadTokens } from "./services/blog-upload-tokens.ts"
import { createBlogVideos } from "./services/blog-videos.ts"
import { preferencesDefinition } from "@domain/identity"
import { createApiTokens, passwordCheckedWrite } from "./services/api-tokens.ts"
import { createAppCredentials } from "./services/app-credentials.ts"
import { createMcpGrants } from "./services/mcp-grants.ts"
import { createAppCredentialsRoute } from "./routes/app-credentials.ts"
import { createMcpOAuth } from "./routes/mcp-oauth.ts"
import { createClientMetadataFetcher } from "@spy4x/server/mcp-oauth"
import { createTokenRateLimits } from "./middlewares/token-rate-limits.ts"
import { deriveSecret } from "@spy4x/platform/tokens"
import {
  createGroupInvitationsRoute,
  createInvitationsRoute,
  type InvitationsRouteDependencies,
} from "./routes/invitations.ts"
import { invitationRateLimits } from "./cqrs/invitation-dependencies.ts"
import { createBillingRoute, createBillingTrialRoute } from "./routes/billing.ts"
import { createBillingWebhookRoute } from "./routes/billing-webhook.ts"
import { billingSetup } from "./services/billing.ts"
import { freePlanAllowsNothing } from "@domain/billing"
import { createMutationGuards } from "./middlewares/mutation-guards.ts"
import { createTotpFailures } from "./services/totp-failures.ts"
import { createEmailCodeFailures } from "./services/email-code-failures.ts"
import { createPasswordFailures, prunePasswordFailures } from "./services/password-failures.ts"
import { createPasswordFingerprint, createSignInDevice } from "./services/sign-in-device.ts"
import {
  createAuthRateLimits,
  EMAIL_CODE_STORE,
  emailCodeBudgetKey,
  SIGN_IN_CODE_STORE,
  SIGN_UP_CODE_STORE,
  signInCodeBudgetKeys,
  signUpCodeBudgetKeys,
} from "./middlewares/auth-rate-limits.ts"
import { commandBus } from "./services/commandBus.ts"
import { queryBus } from "./services/queryBus.ts"
import { listenForInboxNews } from "./services/inbox-news.ts"
import { listenForPictureStates } from "@server/auth/picture-state.ts"
import { listenForGroupNews } from "./services/group-news.ts"
import { engineReaders, listenForEngineNews } from "./services/engine-news.ts"
import { keptPages, overviews, projectOverviews } from "./services/engine-pages.ts"
import { groupListCursor } from "./services/group-list-cursor.ts"
import { noteListCursor } from "./services/note-list-cursor.ts"
import { activityCursor } from "./services/activity-cursor.ts"
import { operationRateLimits, operations, realtime } from "./services/realtimeHub.ts"
import { toRequestError } from "./services/realtime.ts"
import { createCallRoute } from "./routes/call.ts"
import { createHealthRoute } from "./routes/health.ts"
import { isCacheConnected, kv } from "./services/cache.ts"
import { files } from "./services/files.ts"
import { FILES_OFF_STORE, s3ServerFiles } from "@server/files/files.ts"
import { readLinkedinExpiry } from "@server/blog/blog-post-linkedin-job.ts"
import { readCatalogSetup } from "@server/catalog/setup.ts"
import { createUmamiLinks, DEFAULT_ITEM_PATH, readTrackingSetup } from "@server/catalog/tracking.ts"
import { readWebsiteStatsSetup } from "./services/website-stats.ts"
import { createPublicCatalogReads, createPublicCatalogRoute } from "./routes/catalog.ts"
import { createRedisRateLimitStore } from "@spy4x/server/kv"
import { enqueueEmailCodeMail } from "@server/jobs/email-code-mail.ts"
import { mailOffWarning, readMailSetup } from "@server/mail/mail.ts"
import { createSubscribersRoute } from "./routes/subscribers.ts"
import { createContactMessagesRoute } from "./routes/contact-messages.ts"
import { createContactRateLimit } from "./middlewares/contact-rate-limit.ts"
import { storeContactMessage } from "@server/jobs/contact-message.ts"
import { createWeeklyDigestRoute } from "./routes/weekly-digest.ts"
import { createWeeklyDigestTokens } from "@server/notifications/weekly-digest.ts"
import { createPublicBlogReads, createPublicBlogRoute } from "./routes/blog.ts"
import {
  createPublicContactLinksRead,
  createPublicContactLinksRoute,
} from "./routes/contact-links.ts"
import { createSubscriberRateLimits } from "./middlewares/subscriber-rate-limits.ts"
import { createPublicReadRateLimit } from "./middlewares/public-read-rate-limit.ts"
import { DEFAULT_PROXY_HOSTS } from "./middlewares/proxy-peer.ts"
import { createProxyPeers } from "@spy4x/server/http/trusted-proxy"
import {
  enqueueSubscriberMail,
  rememberSubscriberLanguage,
  SUBSCRIBER_CONFIRM_MAIL_JOB,
  SUBSCRIBER_WELCOME_MAIL_JOB,
} from "@server/jobs/subscriber-mail.ts"
import {
  createRecipientLimitKey,
  readSiteUrl,
  readSubscribersSetup,
  subscribersOffWarning,
} from "@server/subscribers/subscribers.ts"
import { createPostgresSubscriberStore } from "@spy4x/server/subscribers/postgres"
import { createErrorReporter } from "@spy4x/platform"
import { processEnv } from "@spy4x/platform/server/process"
import { readTelegramSetup, telegramOffNote } from "@server/telegram/setup.ts"
import { createTelegramRoute, createTelegramWebhookRoute } from "./routes/telegram.ts"
import { createTelegramAccounts, createTelegramRuntime } from "./services/telegram.ts"
import { createTelegramProduct } from "./telegram/commands.ts"
import { readSlackSetup, slackOffNote } from "@server/slack/setup.ts"
import { createSlackRoute, createSlackWebhookRoute } from "./routes/slack.ts"
import { createSlackInstalls } from "./services/slack.ts"
import "./cqrs/+init.ts"

const REALTIME_REVALIDATE_INTERVAL_MS = 15_000

// The worker sends the mail; the API only says once, at start-up, when production has no SMTP.
const mailWarning = mailOffWarning(readMailSetup(processEnv))
if (mailWarning) log(mailWarning)

// Without ERROR_REPORT_DSN the reporter is off and sends nothing.
const errorReporter = createErrorReporter({
  dsn: config.errorReportDsn,
  environment: config.env,
  // 100 an hour, not 100 for the life of the process, so a flood is capped and a later error still shows.
  maxPerSession: 100,
  windowMs: 60 * 60 * 1000,
})
// The public demo's admin account (docs/demo.md) is looked up on each request: the nightly reset
// gives it a new id. Off the demo no request looks it up: it is retired here, before the API
// answers anything, and a failure stops the start.
if (!config.demo) await retirePublicDemoAdmin(db)
const isPublicDemoAdmin = config.demo
  ? (userId: number) => isRestrictedInDemo(sql, userId)
  : undefined
// Every route stands behind the security headers, the base middleware and the page-user check
// (`./app.ts`).
const app = await createApiApp({
  write: log,
  skipLogPaths: ["/api/health"],
  parseAuth,
  reportError: (error, context) => void errorReporter.report(error, context),
  adminHost: config.adminDomain,
  spa: config.spa,
  isPublicDemoAdmin,
  isProxyPeer: createProxyPeers({
    hosts: config.proxyHosts.length > 0 ? config.proxyHosts : DEFAULT_PROXY_HOSTS,
    onError: (host, error) => log(`error: could not look up the proxy ${host}`, error),
  }),
})

// Before every route: a guest needs a sign-in method before inviting, push, API tokens,
// uploads or checkout. The socket's `push.register` checks the same in `realtimeHub.ts`.
for (const [action, paths] of Object.entries(GUEST_LIMITED_PATHS)) {
  const remind = action === "invite"
    ? (userId: number) => signIn.guests.remind(userId, GuestReminderKind.Invite)
    : undefined
  app.on("POST", [...paths], refuseGuests(action as GuestLimitedAction, remind))
}
// Before every route too: a REST write spends the same budget as an operation.
app.use("*", operationRateLimits.restWrites)

app.route(
  "/health",
  createHealthRoute({
    isDbConnected: () => db.isConnected(),
    isCacheConnected,
    isFileStoreReachable: config.files ? files.isReachable : null,
  }),
)
// The browser sends the web app's origin; behind the TLS-terminating proxy the API sees `http://`.
const expectedOrigin = new URL(config.webAppUrl).origin
const mutationGuards = createMutationGuards(config.webAppUrl, config.adminAppUrl)
const emit = (event: Parameters<typeof eventBus.emit>[0]) => eventBus.emit(event)
// has some public routes and some more protected
const rateLimits = createAuthRateLimits({
  ...config.rateLimiter,
  store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
  onStoreError: (error) => log("error: auth rate limit store failed and was let pass", error),
})
// Before the auth routes: their session middleware would answer for the public paths here too.
app.route(
  "/auth",
  createOAuthRoute({
    signIn,
    emit,
    mutationGuards,
    rateLimits,
    origin: config.webAppUrl,
    logError: (message, error) => log(message, error),
  }),
)
app.route("/auth", createPasskeyRoute({ signIn, mutationGuards, rateLimits }))
app.route("/auth", createGuestRoute({ signIn, mutationGuards, rateLimits }))
// The sign-in and an app's approval count wrong one-time codes together.
const totpFailures = createTotpFailures({ sql })
app.route(
  "/auth",
  createAuthRoute({
    signIn,
    emit,
    mutationGuards,
    rateLimits,
    totpFailures,
    passwordFailures: createPasswordFailures({ sql }),
    // The same secret and `Secure` rule as the session cookie (`services/auth.ts`).
    signInDevice: createSignInDevice({
      cookieSecret: config.authCookieSecret,
      secureCookie: !config.isDev,
      passwordFingerprint: createPasswordFingerprint(sql),
    }),
    emailCodeFailures: createEmailCodeFailures({ sql }),
    requestEmailCode: (userId, email) => enqueueEmailCodeMail(sql, userId, email),
    demo: config.demo ? { adminHost: config.adminDomain } : null,
  }),
)
app.route(
  "/users",
  createUsersRoute({
    auth: signIn.auth,
    mutationGuards,
    getProfile: (query) => queryBus.execute(query),
    updateProfile: (command) => commandBus.execute(command),
  }),
)
const tokenRateLimits = createTokenRateLimits({
  ...config.rateLimiter,
  store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
  onStoreError: (error) => log("error: API token rate limit store failed and was let pass", error),
})
// How a new token, app credentials and an app's approval check the password.
const passwordChecks: Parameters<typeof passwordCheckedWrite>[0] = {
  db,
  checkPassword: async (tx, userId, password) =>
    (await signIn.hasPassword(userId, tx))
      ? await signIn.verifyPassword(userId, password, tx)
      : null,
  countPasswordCheck: signIn.countPasswordCheck,
}
// Personal API tokens. The hash key comes from the pepper, so it needs no secret of its own;
// changing the pepper makes every token stop working, as it ends every password.
const apiTokens = createApiTokens({
  ...passwordChecks,
  key: await deriveSecret(config.authPepper, "api-tokens"),
  mayAuditRefusal: tokenRateLimits.refusalAudit,
  logError: (message, error) => log(message, error),
})
app.route(
  "/tokens",
  createApiTokensRoute({
    auth: signIn.auth,
    mutationGuards,
    limit: rateLimits.normal,
    passwordLimit: rateLimits.strictByUser,
    tokens: apiTokens,
  }),
)
// The Client IDs and secrets a person makes for apps that connect over OAuth (docs/mcp.md).
app.route(
  "/app-credentials",
  createAppCredentialsRoute({
    auth: signIn.auth,
    mutationGuards,
    limit: rateLimits.normal,
    passwordLimit: rateLimits.strictByUser,
    credentials: createAppCredentials({ db, checkedWrite: passwordCheckedWrite(passwordChecks) }),
  }),
)
const dictate = config.dictation
  ? createDictation({
    ...createProviderPorts(config.dictation),
    allowed: createDictationLimit({
      store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
    }),
    log: (line) => console.error(line),
  })
  : null
// The old engine's overview, project, run and Spend pages and the "Add project" check, for the SPA,
// operators only (docs/engine-overview.md, docs/engine-run-page.md). The engine's writes are
// operations (features/engine/operations.ts).
app.route(
  "/engine",
  createEngineRoute({
    auth: signIn.auth,
    mutationGuards,
    limit: rateLimits.normal,
    dictate,
    // A chat about a run shows to those who may open the run, one about no run to its starter only.
    chat: async (id, now, viewer) =>
      readChat(sql, id, now, viewer.id, await readGroupScope(sql, viewer.id, viewer.role)),
    chats: async (now, run, viewer) =>
      readChats(sql, run, now, viewer.id, await readGroupScope(sql, viewer.id, viewer.role)),
    chatImagesFull: (userId, now) => chatImagesFull(sql, userId, now),
    stripChatImage,
    keepChatImage: (userId, image, now) => keepChatImage(sql, userId, image, now),
    chatImage: (id, userId) => readChatImage(sql, id, userId),
    deleteChatImage: (id, userId) => deleteChatImage(sql, id, userId),
    // Now is cut to the viewer's groups, or the selected group's rows (`viewerOverview`), from one
    // cached read per scope.
    overview: (_now, viewer, group) =>
      viewerOverview(sql, overviews.get, viewer, new Date(), group),
    pushes: () => readPushStatus(sql),
    roleOf: (userId) => liveUserRole(sql, userId),
    // A project's page is read once for all and cut to the viewer's groups (`scopedPage`).
    project: async (_now, name, viewer) =>
      scopedPage(
        await projectOverviews.get(name),
        await readGroupScope(sql, viewer.id, viewer.role),
        await readProjectGroups(sql),
        await readProjectNames(sql),
      ),
    // Limits and Projects show the selected group's rows, and every group as the choices.
    projects: async (now, viewer, group) => {
      const scope = await readSelectedScope(sql, viewer.id, viewer.role, group)
      return scope && readProjectList(sql, now, scope.rows, scope.choices)
    },
    // Runs shows the runs of the viewer's groups (`readRunScope`), a run's page only one whose text
    // the viewer may read (`readRunTextScope`).
    runs: async (request, format, language, viewer) =>
      readRunPage(
        sql,
        await readGroupScope(sql, viewer.id, viewer.role),
        request,
        format,
        language,
      ),
    runCursor: runListCursor,
    run: async (id, now, viewer) =>
      readEngineRun(sql, id, now, await readGroupScope(sql, viewer.id, viewer.role), viewer.id),
    // Spend shows the spend of the viewer's groups only (`readEngineSpend`).
    spend: async (now, range, viewer) =>
      readEngineSpend(sql, now, range, await readGroupScope(sql, viewer.id, viewer.role)),
    checkProject: (name) => checkProject(sql, name),
    // The stored digests hold agent text no secret scan saw: read here only, never cached.
    // Only a viewer who sees every group reads them: the text holds every group's work.
    digests: async (before, viewer) =>
      readDigestListFor(sql, before, await readGroupScope(sql, viewer.id, viewer.role)),
    digest: async (id, viewer) =>
      readDigestPageFor(sql, id, await readGroupScope(sql, viewer.id, viewer.role)),
  }),
)
// The authorization server an app connects through, at the app host's root: the proxies put `/api`
// in front (`@platform/oauth-paths.ts`). What it hands out opens the MCP server alone.
const mcpOAuth = createMcpOAuth({
  sql,
  webAppUrl: config.webAppUrl,
  clients: createClientMetadataFetcher({ trustedHosts: ["claude.ai"] }),
  signIn,
  tokens: apiTokens,
  totpFailures,
  rateLimits,
  reportError: (c, error) => {
    log(`error: could not approve an app`, error)
    void errorReporter.report(error, {
      tags: { request_id: c.get("requestId") ?? "" },
      request: { method: c.req.method, path: c.req.path },
    })
  },
})
app.route("/", mcpOAuth.app)
const mcpGrants = createMcpGrants({ sql, tokens: apiTokens, webAppUrl: config.webAppUrl })
// The read-only MCP server over the engine mirror, for an operator's token or an app an operator
// approved (docs/mcp.md).
app.route(
  "/mcp",
  createMcpRoute({
    authenticate: async (c, presented) =>
      await apiTokens.authenticate(c, presented) ?? await mcpGrants(c, presented),
    resourceMetadataUrl: mcpOAuth.resourceMetadataUrl,
    roleOf: (userId) => liveUserRole(sql, userId),
    auditRefusal: (c, tokenId, reason) => apiTokens.auditRefusal(c, tokenId, reason),
    limitByIp: tokenRateLimits.failuresByIp,
    limitByToken: tokenRateLimits.byToken,
    // A personal token reads its own group, an approved app all its person's.
    reader: (token, role) => tokenReader(sql, token, role),
  }),
)
// A person's copy of their data: asked for here, built by the worker, kept in the file store.
app.route(
  "/account/data-export",
  createDataExportRoute({
    auth: signIn.auth,
    mutationGuards,
    limit: rateLimits.normal,
    latest: (userId) => latestDataExport(sql, userId),
    request: (userId) => requestDataExport(sql, userId),
    readyFile: (userId) => readyDataExportFile(sql, userId),
    signDownload: files.signDownload,
    filesOn: config.files !== null,
  }),
)
app.route(
  "/pictures",
  createPictureRoute({
    auth: signIn.auth,
    limit: rateLimits.normal,
    readable: (pictureId, viewerId) => db.pictures.readable(pictureId, viewerId),
    signDownload: files.signDownload,
  }),
)
// The mail subscriptions' keys, read once for the public routes and the operator area.
const subscribersSetup = readSubscribersSetup(processEnv, config.isDev ? "dev" : "prod")
const subscribersWarning = subscribersOffWarning(subscribersSetup)
if (subscribersWarning) log(subscribersWarning)
// The catalog: off unless CATALOG=true. Its photos pass through the API to the file store.
// Its tracking links need the website's address, and count visits in Umami when it is set.
const siteUrl = readSiteUrl(processEnv, config.isDev ? "dev" : "prod")
const catalogSwitch = readCatalogSetup(processEnv)
const trackingSetup = catalogSwitch.on ? readTrackingSetup(processEnv, siteUrl) : null
const catalogSetup = { ...catalogSwitch, tracking: trackingSetup }
// Stats: the website's numbers from Umami, off until its three settings are set.
const websiteStats = {
  ...readWebsiteStatsSetup(processEnv),
  itemPath: trackingSetup?.itemPath ??
    (processEnv.get("CATALOG_ITEM_PATH")?.trim() || DEFAULT_ITEM_PATH),
}
const serverFiles = config.files ? s3ServerFiles(config.files) : FILES_OFF_STORE
// Blog upload tokens let a script upload a post's video and Short, and nothing else. Their own
// prefix and table; the hash key is the personal tokens' own.
const blogUploadTokens = createBlogUploadTokens({
  db,
  key: await deriveSecret(config.authPepper, "api-tokens"),
  checkPassword: async (tx, userId, password) =>
    (await signIn.hasPassword(userId, tx))
      ? await signIn.verifyPassword(userId, password, tx)
      : null,
  countPasswordCheck: signIn.countPasswordCheck,
  mayAuditRefusal: tokenRateLimits.refusalAudit,
  logError: (message, error) => log(message, error),
})
// Mounted before the operator area, so these routes answer first and its session gate never runs
// for them: they take an upload token only. Every other `/admin/blog` path falls through to it.
app.route(
  "/admin/blog",
  createBlogVideosRoute({
    authenticate: (c, presented) => blogUploadTokens.authenticate(c, presented),
    videos: createBlogVideos({ db, files, logError: (message, error) => log(message, error) }),
    limitByIp: tokenRateLimits.failuresByIp,
    limitByToken: tokenRateLimits.byToken,
  }),
)
// The operator area and its modules. The gate answers 404 to anyone below operator.
app.route(
  "/admin",
  createAdminRoute({
    auth: signIn.auth,
    mutationGuards,
    modules: adminModuleRoutes({
      db,
      sql,
      subscribers: subscribersSetup,
      siteUrl,
      linkedinExpiresAt: readLinkedinExpiry(processEnv),
      limit: rateLimits.normal,
      thumbnailLimit: rateLimits.thumbnail,
      resetByAddress: rateLimits.resetByAddress,
      emit,
      now: () => new Date(),
      cursorSecret: config.authCookieSecret,
      cacheConnected: isCacheConnected,
      fileStoreReachable: config.files ? files.isReachable : null,
      readFile: files.read,
      build: config.build,
      signUp: config.signUp,
      billing: billingSetup,
      catalog: catalogSetup,
      notes: config.notes,
      files: serverFiles,
      websiteStats,
    }).concat(
      createAdminBlogUploadTokensRoute({
        limit: rateLimits.normal,
        passwordLimit: rateLimits.strictByUser,
        tokens: blogUploadTokens,
      }),
      createAdminOwnPreferencesRoute({
        limit: rateLimits.normal,
        read: async (userId) =>
          preferencesDefinition.resolve(await db.preferences.store.read(String(userId))),
      }),
    ),
    isPublicDemoAdmin,
  }),
)
// Awaited here so a missing VAPID keys file stops the API at start-up, not at the first push call.
const webPush = await getWebPush()
app.route(
  "/push",
  createPushNotificationRoute({
    auth: signIn.auth,
    mutationGuards,
    getPublicKey: () => webPush.getPublicKey(),
    register: (command) => commandBus.execute(command),
    remove: (command) => commandBus.execute(command),
    list: (query) => queryBus.execute(query),
  }),
)
app.route("/ws", wsRoute)
// The operations the socket serves, over plain HTTP: a page with no socket does the same work.
app.route(
  "/call",
  createCallRoute({
    operations,
    identify: operationRateLimits.identify,
    mapError: toRequestError,
    log,
    expectedOrigin,
  }),
)
// Before "/groups": its authentication middleware would otherwise answer for these paths too.
// Tags stay on with NOTES=false: a product tags its own records without the notes.
app.route("/groups/:groupId/tags", createTagsRoute({ list: (query) => queryBus.execute(query) }))
// Off with NOTES=false: no note route is mounted, so their paths answer 404.
mountNotesRoutes(app, config.notes, {
  commandBus,
  queryBus,
  cursor: noteListCursor,
  noteCreated: (userId) => signIn.guests.remind(userId, GuestReminderKind.FirstNote),
  expectedOrigin,
})
// The only routes that accept a token, and they accept nothing else. On whatever NOTES says: the
// resource list (`features/token-api-resources.ts`) leaves the notes' routes out while they are off.
app.route(
  "/v1",
  createTokenApiRoute({
    commandBus,
    queryBus,
    authenticate: (c, presented) => apiTokens.authenticate(c, presented),
    auditRefusal: (c, tokenId, reason) => apiTokens.auditRefusal(c, tokenId, reason),
    limitByIp: tokenRateLimits.failuresByIp,
    limitByToken: tokenRateLimits.byToken,
    // As the request log reports a route's 500 (`createApiApp`), for a tool's error answered 200.
    reportError: (c, error) => {
      log(`error: unhandled exception in an MCP tool on ${c.req.method} ${c.req.path}`, error)
      void errorReporter.report(error, {
        tags: { request_id: c.get("requestId") ?? "" },
        request: { method: c.req.method, path: c.req.path },
      })
    },
  }, tokenApiResources),
)
app.route(
  "/groups/:groupId/imports",
  createImportsRoute({
    create: (command) => commandBus.execute(command),
    list: (query) => queryBus.execute(query),
    get: (query) => queryBus.execute(query),
    check: (query) => queryBus.execute(query),
    commit: (command) => commandBus.execute(command),
    options: (command) => commandBus.execute(command),
    undo: (command) => commandBus.execute(command),
    expectedOrigin,
  }),
)
// Before "/groups" too, for the same reason.
app.route(
  "/groups/:groupId/activity",
  createGroupActivityRoute({
    list: (query) => queryBus.execute(query),
    cursor: activityCursor,
  }),
)
app.route(
  "/notifications",
  createNotificationsRoute({
    list: (query) => queryBus.execute(query),
    unreadCount: (query) => queryBus.execute(query),
    markRead: (command) => commandBus.execute(command),
    markAllRead: (command) => commandBus.execute(command),
    cursor: notificationCursor,
    expectedOrigin,
  }),
)
const invitationRoutes: InvitationsRouteDependencies = {
  create: (command) => commandBus.execute(command),
  list: (query) => queryBus.execute(query),
  revoke: (command) => commandBus.execute(command),
  preview: (query) => queryBus.execute(query),
  mine: (query) => queryBus.execute(query),
  accept: (command) => commandBus.execute(command),
  decline: (command) => commandBus.execute(command),
  rateLimits: invitationRateLimits,
  expectedOrigin,
}
app.route("/groups/:groupId/invitations", createGroupInvitationsRoute(invitationRoutes))
app.route("/invitations", createInvitationsRoute(invitationRoutes))
app.route(
  "/groups/:groupId/billing",
  createBillingRoute({
    get: (query) => queryBus.execute(query),
    checkout: (command) => commandBus.execute(command),
    portal: (command) => commandBus.execute(command),
    expectedOrigin,
  }),
)
app.route("/billing/trial", createBillingTrialRoute({ trial: (query) => queryBus.execute(query) }))
// No session and no origin check: the provider calls it, and its signature is the only proof.
app.route(
  "/webhooks/billing",
  createBillingWebhookRoute({
    provider: billingSetup.provider,
    applyEvent: (event) => db.billing.applyEvent(event),
    log,
  }),
)
// The Telegram bot (docs/telegram.md): off without TELEGRAM_BOT_TOKEN, and then nothing here
// calls Telegram. A setting that cannot work stops the API now, not at the first message.
const telegramSetup = readTelegramSetup(processEnv, config.isDev ? "dev" : "prod")
const telegramNote = telegramOffNote(telegramSetup)
if (telegramNote) log(telegramNote)
const telegram = telegramSetup
  ? createTelegramRuntime({
    setup: telegramSetup,
    db,
    store: kv,
    webAppUrl: config.webAppUrl,
    product: createTelegramProduct({ queryBus, notes: config.notes }),
    log,
  })
  : null
app.route(
  "/telegram",
  createTelegramRoute({
    auth: signIn.auth,
    mutationGuards,
    limit: rateLimits.normal,
    codeLimit: rateLimits.strictByUser,
    telegram: createTelegramAccounts({ db, botUsername: telegramSetup?.username ?? null }),
  }),
)
// No session and no origin check: Telegram calls it, and its secret header is the only proof.
app.route("/webhooks/telegram", createTelegramWebhookRoute(telegram?.webhook ?? null))
// The Slack app (docs/slack.md): off without its four SLACK_* variables, and then nothing here
// calls Slack. A setting that cannot work stops the API now, not at the first install.
const slackSetup = readSlackSetup(processEnv, config.webAppUrl)
const slackNote = slackOffNote(slackSetup)
if (slackNote) log(slackNote)
const slack = slackSetup
  ? {
    setup: slackSetup,
    installs: createSlackInstalls({ sql, cipher: slackSetup.cipher }),
    kv,
    webAppUrl: config.webAppUrl,
    log,
  }
  : null
app.route(
  "/slack",
  createSlackRoute({ auth: signIn.auth, mutationGuards, limit: rateLimits.normal, slack }),
)
// No session and no origin check: Slack calls it, and its signature is the only proof.
app.route("/webhooks/slack", createSlackWebhookRoute(slack))
// Fail-open: a Telegram that is down never holds the API back. Polling runs until the process ends.
if (telegram) {
  telegram.start(new AbortController().signal).catch((error) =>
    log("error: the Telegram bot did not start", error)
  )
}
// Before the groups route: it shares `/groups`, and its own routes match none of these paths.
app.route(
  "/groups",
  createGroupFilesRoute({
    exportGroup: (command) => commandBus.execute(command),
    check: (query) => queryBus.execute(query),
    importGroup: (command) => commandBus.execute(command),
    rateLimits: createGroupFileRateLimits({
      store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
    }),
    expectedOrigin,
  }),
)
app.route(
  "/groups",
  createGroupsRoute({
    create: (command) => commandBus.execute(command),
    list: (query) => queryBus.execute(query),
    get: (query) => queryBus.execute(query),
    select: (command) => commandBus.execute(command),
    selected: (query) => queryBus.execute(query),
    rename: (command) => commandBus.execute(command),
    updateDetails: (command) => commandBus.execute(command),
    delete: (command) => commandBus.execute(command),
    restore: (command) => commandBus.execute(command),
    deleted: (query) => queryBus.execute(query),
    members: (query) => queryBus.execute(query),
    changes: (query) => queryBus.execute(query),
    setRole: (command) => commandBus.execute(command),
    removeMember: (command) => commandBus.execute(command),
    leave: (command) => commandBus.execute(command),
    transfer: (command) => commandBus.execute(command),
    moveAll: (command) => commandBus.execute(command),
    passwordLimit: rateLimits.strictByUser,
    cursor: groupListCursor,
    expectedOrigin,
  }),
)
// One budget per client IP for the blog, the contact links and the catalog.
const publicReadLimit = createPublicReadRateLimit({
  store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
  onStoreError: (error) =>
    log("error: public read rate limit store failed and was let pass", error),
})
// The public website reads the blog's live posts; drafts and scheduled posts are never answered.
app.route("/blog", createPublicBlogRoute(createPublicBlogReads(sql), publicReadLimit))
// The public website names the contact links in its footer and its structured data.
app.route(
  "/contact-links",
  createPublicContactLinksRoute(createPublicContactLinksRead(sql), publicReadLimit),
)
// The public website shows the catalog's published items, while the catalog is on.
if (catalogSetup.on) {
  app.route(
    "/catalog",
    createPublicCatalogRoute(
      createPublicCatalogReads(
        sql,
        catalogSetup.settings,
        serverFiles.read,
        trackingSetup && {
          setup: trackingSetup,
          umami: trackingSetup.umami && createUmamiLinks(trackingSetup.umami),
        },
      ),
      publicReadLimit,
    ),
  )
}
const subscriberRateLimits = createSubscriberRateLimits({
  ...config.rateLimiter,
  store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
  // Without a setup every subscriber route answers 503 before it spends a budget.
  recipientKey: subscribersSetup
    ? await createRecipientLimitKey(subscribersSetup)
    : () => Promise.reject(new Error("subscriptions are off")),
})
// Visitors subscribe to mail. The worker signs and sends every mail; this checks the links.
app.route(
  "/subscribers",
  createSubscribersRoute({
    setup: subscribersSetup,
    store: (list) => createPostgresSubscriberStore(sql, { listId: list }),
    webAppUrl: config.webAppUrl,
    rateLimits: subscriberRateLimits,
    requestConfirmMail: (list, email, language) =>
      enqueueSubscriberMail(sql, SUBSCRIBER_CONFIRM_MAIL_JOB, list, email, language),
    requestWelcomeMail: (list, email, language) =>
      enqueueSubscriberMail(sql, SUBSCRIBER_WELCOME_MAIL_JOB, list, email, language),
    rememberLanguage: (list, email, language) =>
      rememberSubscriberLanguage(sql, list, email, language),
    log: console,
  }),
)
// Visitors write to the owner from the website's contact page (docs/contact.md). The worker mails
// and pushes each stored message.
app.route(
  "/contact-messages",
  createContactMessagesRoute({
    webAppUrl: config.webAppUrl,
    rateLimit: createContactRateLimit({
      store: (keyPrefix) => createRedisRateLimitStore(kv, { keyPrefix }),
      onStoreError: (error) =>
        log(`contact rate limit store failed, letting the message through: ${error}`),
      limit: config.contactMessagesPerHour,
    }),
    store: (message) => storeContactMessage(sql, message),
    log,
  }),
)
// The weekly digest's one-click unsubscribe: the worker signs the link, this checks it.
app.route(
  "/weekly-digest",
  createWeeklyDigestRoute({
    tokens: subscribersSetup ? createWeeklyDigestTokens(subscribersSetup) : null,
    webAppUrl: config.webAppUrl,
    tokenByIp: subscriberRateLimits.tokenByIp,
    turnOff: async (userId) => void await db.weeklyDigest.save(userId, { on: false }),
  }),
)
if (config.isDev) {
  const { createDevRoute } = await import("./routes/dev.ts")
  app.route(
    "/test",
    createDevRoute({
      isDev: config.isDev,
      db,
      sql,
      freePlanAllowsNothing: billingSetup.provider !== null && freePlanAllowsNothing(),
      closeSockets: (userId) => realtime.closeUser(userId, "closed by a development script", 1012),
      forgetCodeBudget: async (email, client) => {
        await createRedisRateLimitStore(kv, { keyPrefix: EMAIL_CODE_STORE })
          .delete(await emailCodeBudgetKey(email))
        const signUp = createRedisRateLimitStore(kv, { keyPrefix: SIGN_UP_CODE_STORE })
        const keys = await signUpCodeBudgetKeys(email, client)
        await signUp.delete(keys.address)
        await signUp.delete(keys.client)
        const signInCodes = createRedisRateLimitStore(kv, { keyPrefix: SIGN_IN_CODE_STORE })
        const codeKeys = await signInCodeBudgetKeys(email, client)
        await signInCodes.delete(codeKeys.address)
        await signInCodes.delete(codeKeys.client)
      },
    }),
  )
}

// Group changes and access losses announced by Postgres become hints on the open sockets; a change
// discards the kept pages first.
await listenForGroupNews(listenSql, realtime, log, keptPages)
// An engine change discards the kept pages at once; a batch of them becomes a hint.
await listenForEngineNews(listenSql, () => engineReaders(sql), realtime, log, keptPages)
// A change to a person's inbox becomes a hint on their sockets; the page reads the count.
await listenForInboxNews(listenSql, realtime)
// A picture the worker made ready or refused becomes a hint; the page reads the profile.
await listenForPictureStates(listenSql, (userId) => realtime.notifyUserChange(userId))
// Sockets whose session was signed out, expired or lost its second factor while open are closed
// within this interval; the per-request check already refuses their frames.
realtime.startRevalidation(REALTIME_REVALIDATE_INTERVAL_MS)

// Expired sessions are swept every hour by each API process. A repeating worker job would run it
// once for every instance instead.
const SESSION_EXPIRE_INTERVAL = ONE_HOUR_IN_MILLISECONDS
startIntervalRunner({
  task: () => signIn.expireSessions(),
  intervalMs: SESSION_EXPIRE_INTERVAL,
  onError: (error) => log(`error: session expiry failed, retrying next tick`, error),
})
// Every sign-in name a stranger types adds a row to the wrong-password counter; the ones that
// decide nothing any more go each hour.
startIntervalRunner({
  task: async () => void await prunePasswordFailures(sql),
  intervalMs: ONE_HOUR_IN_MILLISECONDS,
  onError: (error) => log(`error: pruning the wrong-password counter failed`, error),
})

export default app
