import type { ComponentChildren } from "preact"
import { useEffect, useMemo, useRef } from "preact/hooks"
import { useSignal } from "@preact/signals"
import { matchRoute, useLocation, useRouter, useSearch } from "wouter-preact"
import { canWrite } from "@domain/groups"
import { canOpenAdmin } from "@domain/identity"
import { ImportStatus } from "@domain/imports"
import {
  DAY_PATH,
  GROUP_PATHS,
  NOTE_PATHS,
  profilePath,
  PROJECT_NEW_PATH,
  RINGMASTER_PATHS,
  SCREEN_PATHS,
  TAG_PATHS,
} from "@ui/shell/progressive.tsx"
import {
  AppFrame,
  type ConnectionStatus,
  PublicFrame as PublicFrameScreen,
} from "@ui/shell/frame.tsx"
import { EmailBanner, showsEmailBanner } from "@ui/profile/email-screen.tsx"
import { AppPalette, type PaletteChoice, paletteOptions } from "@ui/app-palette.tsx"
import { NewNoteDialog } from "@ui/notes/new-note-dialog.tsx"
import { type PlanRefusalSources, useNoteCapRefusal } from "./plan-refusals.ts"
import { emailStore } from "../state/email.ts"
import { signOut } from "../state/auth.ts"
import { groupsStore } from "../state/groups.ts"
import { importsStore } from "../state/imports.ts"
import { needsYouCount, waitingKey } from "@domain/engine"
import { needsYouStore } from "../state/engine-overview.ts"
import { engineProjectsStore } from "../state/engine-projects.ts"
import { selectionStore } from "../state/selection.ts"
import { allMyGroups, nowGroup } from "../state/now-scope.ts"
import { newNoteStore } from "../state/new-note.ts"
import { SignInReviewNotice } from "@ui/auth/sign-in-review.tsx"
import { signInReviewStore } from "../state/sign-in-review.ts"
import { SignInReviewLayer } from "./SignInReviewLayer.tsx"
import {
  type ActionPages,
  NOW_ASK_COMMAND,
  pageCommands,
  PROJECT_LEAD_LIMIT_COMMAND,
  PROJECT_STOP_ALL_COMMAND,
  RUN_ASK_COMMAND,
  RUN_FOLLOW_COMMAND,
  RUN_ISSUE_COMMAND,
  RUN_MESSAGE_COMMAND,
  RUN_NEXT_COMMAND,
  RUN_PR_COMMAND,
  RUN_PREVIOUS_COMMAND,
  RUN_STOP_COMMAND,
  runActionCommand,
  RUNS_CLEAR_COMMAND,
  RUNS_SEARCH_COMMAND,
  spaShortcutRows,
} from "./shortcuts.ts"
import { spaRoutePaths } from "./spa-paths.ts"
import { hasFinePointer, singleKeys, useShortcuts } from "@platform/shortcuts.ts"
import { sessionState, type SessionUser } from "../state/session.ts"
import { notesOn, type UnsentWait, watchUnsentChanges } from "../modules.ts"
import { signOutRedirect } from "./sign-in-gate.ts"
import { languageChoice } from "./language-choice.ts"
import { shellUser } from "./shell-user.ts"
import { UnsentSignOut } from "./UnsentSignOut.tsx"
import { reviewChanges } from "./review-changes.ts"
import { createSignOutCheck } from "./sign-out-check.ts"
import { GUEST_PATHS, GuestBanner, GuestSignOutDialog } from "@ui/auth/guest-screens.tsx"
import { guestTask } from "../guest-task.ts"
import {
  guestBannerTask,
  hideGuestBanner,
  isGuestBannerHidden,
  isGuestSession,
  nextPacificMidnight,
} from "../state/guest.ts"
import { benchmarkPageActions, demoMode, demoSignUpUrl } from "../state/demo.ts"
import { guestRefusal } from "../state/guest-refusal.ts"
import { leaveGuard } from "../state/leave.ts"
import { GuestRefusalDialog } from "@ui/profile/guest-profile.tsx"
import { overviewPageActions } from "./OverviewView.tsx"
import { noteEditorPageActions } from "./NoteEditorView.tsx"
import { tagEditorPageActions } from "./TagEditorView.tsx"
import { groupEditorPageActions } from "./GroupEditorView.tsx"
import { nowPageActions } from "./NowView.tsx"
import { DecisionDockView, dockActions } from "./DecisionDockView.tsx"
import { projectPageActions } from "./ProjectView.tsx"
import { runsPageActions } from "./RunsView.tsx"
import { runPageActions } from "./RunView.tsx"
import { useAppText } from "@ui/shell/i18n.ts"
import { guardNavigate } from "@platform/leave.ts"

/**
 * The open note, tag or group page's palette actions. With the notes off (`notes`), no note page
 * offers any.
 */
function actionPages(notes: boolean): ActionPages {
  return {
    noteEditor: notes ? noteEditorPageActions.value : null,
    tagEditor: tagEditorPageActions.value,
    groupEditor: groupEditorPageActions.value,
  }
}

/** Runs the page command `id` of `pageCommands` on the open page. */
function runPageCommand(id: string): void {
  const actions = overviewPageActions.value
  if (id === "overview-range") actions?.openRange()
  if (id === "overview-customise") actions?.openCustomise()
  runActionCommand(id, actionPages(notesOn()))
  if (id === "benchmark-run") benchmarkPageActions.value?.run()
  if (id === "benchmark-copy") benchmarkPageActions.value?.copy()
  const now = nowPageActions.value
  if (id === "now-next") {
    const next = now?.rows.find((row) => row.answer === null)
    if (next) now?.openAsk(waitingKey(next))
  }
  if (id.startsWith(NOW_ASK_COMMAND)) now?.openAsk(id.slice(NOW_ASK_COMMAND.length))
  if (id === RUNS_SEARCH_COMMAND) runsPageActions.value?.focusSearch()
  if (id === RUNS_CLEAR_COMMAND) runsPageActions.value?.clear()
  if (id === PROJECT_LEAD_LIMIT_COMMAND) projectPageActions.value?.focusLeadLimit()
  if (id === PROJECT_STOP_ALL_COMMAND) projectPageActions.value?.openStopAll()
  const run = runPageActions.value
  // GitHub opens in this tab, as the page's own links and its `p` and `i` keys open it.
  if (id === RUN_PR_COMMAND && run?.pr) globalThis.location.assign(run.pr)
  if (id === RUN_ISSUE_COMMAND && run?.issue) globalThis.location.assign(run.issue)
  if (id === RUN_FOLLOW_COMMAND) run?.toggleFollowing()
  if (id === RUN_MESSAGE_COMMAND) run?.openMessage()
  if (id === RUN_STOP_COMMAND) run?.openStop()
  if (id === RUN_PREVIOUS_COMMAND) run?.openPrevious()
  if (id === RUN_NEXT_COMMAND) run?.openNext()
  if (id === RUN_ASK_COMMAND) run?.openAsk()
}

/**
 * Signs out, leaving a page for signed-in people for plain sign-in first, while the session still
 * holds: once it is cleared, the sign-in gate would keep the page as `next` for whoever signs in
 * next.
 */
function useSignOutNow(): () => void {
  const [location, navigate] = useLocation()
  const search = useSearch()
  return () => {
    const target = signOutRedirect(location, search)
    if (target) navigate(target, { replace: true })
    void signOut()
  }
}

/**
 * The person's own sign-out: at once when there is nothing to ask. The page's `UnsavedGuard` asks
 * first, about text or files not saved yet; then `dialog` asks a guest about losing the account,
 * and anyone about the writes in the offline queue. The guard comes first because both dialogs
 * offer a way to another page, which would drop the text without asking.
 */
function useSignOut(guest: boolean): { onSignOut: () => void; dialog: ComponentChildren } {
  const signOutNow = useSignOutNow()
  const [, navigate] = useLocation()
  const wait = useSignal<UnsentWait | null>(null)
  // A guest is asked first: signing out of an account with no sign-in method loses it.
  const askingGuest = useSignal(false)
  const mounted = useRef(true)
  // The latest render's: the read can end after the page moved on.
  const signOutLatest = useRef(signOutNow)
  signOutLatest.current = signOutNow
  const close = () => {
    wait.value?.dispose()
    wait.value = null
  }
  useEffect(() => () => {
    mounted.current = false
    close()
  }, [])
  const signOutChecked = useMemo(() =>
    createSignOutCheck({
      watch: watchUnsentChanges,
      ask: (watched) => wait.value = watched,
      signOutNow: () => signOutLatest.current(),
      mounted: () => mounted.current,
    }), [])
  return {
    onSignOut: () =>
      leaveGuard.navigate(() => {
        if (guest) askingGuest.value = true
        else void signOutChecked()
      }),
    dialog: askingGuest.value
      ? (
        <GuestSignOutDialog
          onCancel={() => askingGuest.value = false}
          onKeep={() => {
            askingGuest.value = false
            navigate(GUEST_PATHS.keep)
          }}
          onSignOut={() => {
            askingGuest.value = false
            void signOutChecked()
          }}
        />
      )
      : wait.value
      ? (
        <UnsentSignOut
          wait={wait.value}
          onSignOut={() => {
            close()
            signOutNow()
          }}
          onCancel={close}
          onReview={(groupId) => {
            close()
            reviewChanges(groupId, navigate)
          }}
        />
      )
      : null,
  }
}

/**
 * The New note dialog over every signed-in page, wired to the notes store: the note goes to the
 * group chosen in it, else the selected one when the person may write there, else their only group
 * they may write to. Adding leaves the person on the page; Ctrl Enter, or "Open note", opens the
 * note, switching to its group first when it is another one, and over a page with unsaved text
 * asks before any of that. `planSources` is where the group's plan is read, which tests replace.
 */
export function NewNoteLayer(
  { navigate, planSources }: {
    navigate: (href: string) => void
    planSources?: PlanRefusalSources
  },
) {
  const store = newNoteStore
  const writable = groupsStore.groups.value.filter((group) => canWrite(group.role))
  const selected = selectionStore.groupId.value
  const targetId = store.groupId.value ??
    (writable.some((group) => group.id === selected)
      ? selected
      : writable.length === 1
      ? writable[0].id
      : null)
  const target = writable.find((group) => group.id === targetId) ?? null
  // Read again after each add, which may have taken the last place.
  const full = useNoteCapRefusal(
    store.open.value ? target?.id ?? null : null,
    store.added.value?.noteId,
    planSources,
  )
  // Asks before the dialog closes, so "Stay" leaves it and the page as they were.
  const openNote = (noteId: string, groupId: string) =>
    leaveGuard.navigate(async () => {
      store.close()
      if (groupId !== selectionStore.groupId.value) await selectionStore.select(groupId)
      navigate(NOTE_PATHS.note(noteId))
    })
  return (
    <NewNoteDialog
      open={store.open.value}
      onClose={store.close}
      groups={writable.map(({ id, name }) => ({ id, name }))}
      groupId={target?.id ?? null}
      onGroupChange={(groupId) => {
        if (store.errors.value.plan) store.errors.value = { ...store.errors.value, plan: null }
        store.groupId.value = groupId
      }}
      title={store.title.value}
      onTitleChange={(title) => store.title.value = title}
      pending={store.pending.value}
      errors={store.errors.value}
      full={full}
      added={store.added.value}
      onAdd={async (openAfter) => {
        const note = await store.add(target && { id: target.id, name: target.name })
        if (note && openAfter) openNote(note.id, note.groupId)
      }}
      onOpenNote={(noteId) => {
        const added = store.added.value
        if (added) openNote(noteId, added.groupId)
      }}
      navigate={navigate}
    />
  )
}

/**
 * Wires the signed-in `AppFrame` to this app's router, stores and `signOut`: Now's count of what
 * needs the owner, the name and address for the account menu, the command palette, the keyboard
 * shortcuts and, for the operator, the decision dock. The New note dialog
 * stays mounted for Seed's notes pages, which open it themselves. With the notes off (`notesOn`)
 * it is not mounted, and no note page is routed.
 */
export function AppShell(
  { user, wsStatus, children }: {
    user: SessionUser
    wsStatus: ConnectionStatus
    children: ComponentChildren
  },
) {
  const [location, navigate] = useLocation()
  // An address no route answers shows the not-found page, which belongs to no section, so the rail
  // marks no entry there (`/limits/x/y` is not inside Limits).
  const { parser } = useRouter()
  const notes = notesOn()
  const routed = spaRoutePaths(notes).some((path) => matchRoute(parser, path, location)[0])
  // An import's "Check the rows" is a data table, so its page takes the wide column
  // (docs/design/ui-layout.md, rule 6). The store holds the open import, its check and its review.
  const review = location !== `/imports/new` &&
    matchRoute(parser, `/imports/:importId`, location)[0] &&
    importsStore.current.value?.status === ImportStatus.READY &&
    importsStore.check.value?.reviews != null
  const t = useAppText()
  const guest = isGuestSession(user)
  const operator = canOpenAdmin(user.role)
  const { onSignOut, dialog } = useSignOut(guest)
  // Hidden on this browser once dismissed; the profile keeps its own entry to the same page.
  const bannerHidden = useSignal(guest && isGuestBannerHidden(user.id))
  const shortcutsOpen = useSignal(false)
  // Now's badge reads Now's groups on every page; only the operator may read the engine.
  useEffect(() => operator ? needsYouStore.open(null) : undefined, [operator])
  // Shortcuts and palette picks leave from code, so unsaved work asks first.
  const leaveTo = guardNavigate(leaveGuard, navigate)
  const rows = spaShortcutRows({
    navigate: leaveTo,
    openShortcuts: () => shortcutsOpen.value = true,
    overviewPage: overviewPageActions.value,
    benchmarkPage: benchmarkPageActions.value !== null,
    // A refused projects read hides Add project on the page, so `c` offers it neither.
    projectsPage: location === RINGMASTER_PATHS.projects
      ? {
        addProject: engineProjectsStore.failure.value === `refused`
          ? null
          : () => leaveTo(PROJECT_NEW_PATH),
      }
      : null,
    nowPage: Boolean(nowPageActions.value),
    answerNext: dockActions.value?.answerNext ?? null,
    runsPage: Boolean(runsPageActions.value),
    spendPage: location === RINGMASTER_PATHS.spend,
    projectPage: Boolean(projectPageActions.value),
    runPage: Boolean(runPageActions.value),
  })
  useShortcuts(rows, singleKeys.on.value)
  // The shortcuts dialog lists the palette's commands too, from the same props.
  const palette = {
    pageCommands: pageCommands(t, {
      overview: Boolean(overviewPageActions.value),
      benchmark: Boolean(benchmarkPageActions.value),
      ...actionPages(notes),
      now: nowPageActions.value?.rows,
      runs: runsPageActions.value,
      project: projectPageActions.value,
      run: runPageActions.value,
    }, rows),
    connectApp: operator,
    singleKeys: singleKeys.on.value,
  }
  const choose = (choice: PaletteChoice) => {
    if (choice.kind === "page") return leaveTo(choice.href)
    if (choice.kind === "shortcuts") return shortcutsOpen.value = true
    if (choice.kind === "sign-out") return onSignOut()
    runPageCommand(choice.id)
  }
  const switchGroup = (groupId: string) => {
    if (groupId === selectionStore.groupId.value) {
      allMyGroups.value = false
      return
    }
    // Both creation forms keep their draft on the page when the selection changes.
    if (
      matchRoute(parser, TAG_PATHS.new, location)[0] ||
      matchRoute(parser, GROUP_PATHS.new, location)[0]
    ) return void selectionStore.select(groupId)
    leaveGuard.navigate(() => {
      void selectionStore.select(groupId)
      // An open note belongs to the group just left.
      if (location.startsWith(`${NOTE_PATHS.list}/`)) navigate(NOTE_PATHS.list)
    })
  }
  return (
    <AppFrame
      palette={<AppPalette {...palette} onSelect={choose} />}
      shortcuts={{
        rows,
        commands: shortcutsOpen.value
          ? paletteOptions(t, palette).map(({ kbd, ...option }) => ({ ...option, shortcut: kbd }))
          : undefined,
        open: shortcutsOpen.value,
        onOpen: () => shortcutsOpen.value = true,
        onClose: () => shortcutsOpen.value = false,
        singleKeys: singleKeys.on.value,
        onSingleKeys: singleKeys.set,
        inMenu: hasFinePointer(),
      }}
      // Limits and Projects show the group chosen here. The menu ends with links to the groups
      // list and New group: the only way into Seed's groups pages (docs/design/ui-layout.md,
      // rules 11 and 12).
      groupPicker={{
        groups: groupsStore.groups.value,
        selectedId: nowGroup.value,
        onSelect: switchGroup,
      }}
      user={shellUser(user, guest, emailStore.status.value?.email)}
      // The profile's Account section offers the code itself; the banner would only repeat it
      // there, and `/profile` shows that section from `md` up. With nothing to show it is left
      // out, because the frame keeps a margin under any banner it gets.
      banner={guest
        ? location.startsWith(GUEST_PATHS.keep) || bannerHidden.value ? undefined : (
          <GuestBanner
            wipeAt={demoMode.value ? nextPacificMidnight(new Date()) : null}
            signUpUrl={demoSignUpUrl.value}
            task={demoMode.value ? guestBannerTask(guestTask, user.id, location) : null}
            navigate={navigate}
            onDismiss={() => {
              hideGuestBanner(user.id)
              bannerHidden.value = true
            }}
          />
        )
        // An operator viewing as the person cannot answer for them.
        : signInReviewStore.review.value && !sessionState.value.viewAs
        ? <SignInReviewNotice onReview={() => void signInReviewStore.show()} />
        : location === profilePath("account") || location === SCREEN_PATHS.profile ||
            !showsEmailBanner(emailStore.status.value)
        ? undefined
        : <EmailBanner status={emailStore.status.value} navigate={navigate} />}
      connection={wsStatus}
      needsYou={operator ? needsYouCount(needsYouStore.overview.value) : 0}
      currentPath={routed ? location : undefined}
      wide={review || location === RINGMASTER_PATHS.runs ||
        location === RINGMASTER_PATHS.projects ||
        Boolean(matchRoute(parser, DAY_PATH, location)[0])}
      navigate={navigate}
      onSignOut={onSignOut}
      language={languageChoice()}
    >
      {children}
      {dialog}
      {guestRefusal.value && (
        <GuestRefusalDialog
          action={guestRefusal.value}
          navigate={navigate}
          onClose={() => guestRefusal.value = null}
        />
      )}
      {notes && <NewNoteLayer navigate={navigate} />}
      {operator && <DecisionDockView />}
      <SignInReviewLayer />
    </AppFrame>
  )
}

/** Wires the signed-out `PublicFrame` to this app's router and `signOut`. */
export function PublicFrame(
  { canSignOut, children }: { canSignOut: boolean; children: ComponentChildren },
) {
  const [, navigate] = useLocation()
  // No queue is open before sign-in finishes, so this sign-out never has one to ask about.
  const onSignOut = useSignOutNow()
  return (
    <PublicFrameScreen
      canSignOut={canSignOut}
      navigate={navigate}
      onSignOut={onSignOut}
      language={languageChoice()}
    >
      {children}
    </PublicFrameScreen>
  )
}
