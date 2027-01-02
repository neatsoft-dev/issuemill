import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineRunStore } from "./engine-run.ts"
import { engineChatStore } from "./engine-chat.ts"
import { engineRunsStore } from "./engine-runs.ts"
import { allGroupsStore, engineProjectsStore } from "./engine-projects.ts"
import { enginePushesStore } from "./engine-pushes.ts"
import { engineSpendStore } from "./engine-spend.ts"
import { digestsStore, digestStore } from "./engine-digests.ts"
import { engineDayStore } from "./engine-days.ts"
import { weeklyListStore, weeklyStore } from "./engine-weekly.ts"
import { resetRunForms } from "./run-forms.ts"
import { engineAnswers } from "./engine-answers.ts"
import { clearHiddenSkipped, recordHiddenSkipped } from "./data-age.ts"

/** Open engine pages and the rail badge share the mirror hint and sign-out cleanup. */
const stores = [
  engineOverviewStore,
  needsYouStore,
  engineRunStore,
  engineChatStore,
  engineRunsStore,
  engineProjectsStore,
  allGroupsStore,
  engineSpendStore,
  // The private push topic, digest text and weekly messages, operator-only, must leave with the session.
  enginePushesStore,
  digestsStore,
  digestStore,
  engineDayStore,
  weeklyListStore,
  weeklyStore,
]

type EngineStore = (typeof stores)[number]

/** Each store's read in flight, and the one read queued behind it. */
const running = new Map<EngineStore, Promise<void>>()
const queued = new Map<EngineStore, Promise<void>>()

/** Whether a read was asked for while the tab was hidden, and is still owed. */
let due = false

const hidden = (): boolean => globalThis.document?.visibilityState === `hidden`

/**
 * Reads `store`, one read at a time: everyone who asks while a read runs shares one more, started
 * after it ends, because the running one may have started before their change.
 */
function read(store: EngineStore): Promise<void> {
  const next = queued.get(store)
  if (next) return next
  const current = running.get(store)
  if (!current) {
    const started = store.refresh().finally(() => running.delete(store))
    running.set(store, started)
    return started
  }
  const trailing: Promise<void> = current.catch(() => {}).then(() => {
    // Signed out meanwhile: the next person owes nothing for it.
    if (queued.get(store) !== trailing) return
    queued.delete(store)
    // A tab hidden meanwhile reads when it is shown again.
    if (hidden()) {
      due = true
      recordHiddenSkipped()
    } else if (store.isOpen()) return read(store)
  })
  queued.set(store, trailing)
  return trailing
}

export const engineReads = {
  /** Reads every open engine store. A hidden tab only notes that it owes a read ({@link shown}). */
  async refresh() {
    due = hidden()
    if (due) {
      recordHiddenSkipped()
      return
    }
    await Promise.all(stores.filter((store) => store.isOpen()).map(read))
  },
  /** The tab is shown again: reads once if a read is owed. */
  async shown() {
    if (due) await engineReads.refresh()
  },
  reset() {
    due = false
    clearHiddenSkipped()
    queued.clear()
    for (const store of stores) store.reset()
    // Drafts and errors typed or seen by the person signing out leave with the session.
    resetRunForms()
    engineAnswers.reset()
  },
}
