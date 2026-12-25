import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineRunStore } from "./engine-run.ts"
import { engineChatStore } from "./engine-chat.ts"
import { engineRunsStore } from "./engine-runs.ts"
import { allGroupsStore, engineProjectsStore } from "./engine-projects.ts"
import { enginePushesStore } from "./engine-pushes.ts"
import { engineSpendStore } from "./engine-spend.ts"
import { digestsStore, digestStore } from "./engine-digests.ts"
import { resetRunForms } from "./run-forms.ts"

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
  // The private push topic and operator-only digest text must leave with the session.
  enginePushesStore,
  digestsStore,
  digestStore,
]

export const engineReads = {
  async refresh() {
    await Promise.all(stores.filter((store) => store.isOpen()).map((store) => store.refresh()))
  },
  reset() {
    for (const store of stores) store.reset()
    // Drafts and errors typed or seen by the person signing out leave with the session.
    resetRunForms()
  },
}
