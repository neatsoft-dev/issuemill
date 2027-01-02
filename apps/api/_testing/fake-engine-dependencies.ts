/**
 * The one {@link EngineHandlerDependencies} the tests build from: a new required member gets its
 * default here, so no test that does not use it changes.
 *
 * @module
 */
import type { EngineHandlerDependencies } from "../features/engine/handlers.ts"
import type { KeptPages } from "../services/engine-news.ts"

/** Kept pages for a test that reads none. */
export const noKeptPages: KeptPages = {
  overview: { invalidate: () => {} },
  projects: { invalidate: () => {} },
}

/** A port the test did not give: it fails the call, naming the port. */
const missing = (name: string) => () => Promise.reject(new Error(`no ${name} in this test`))

/** The engine's write handlers' dependencies with `over` in place of ports that fail every call. */
export function fakeEngineDependencies(
  over: Partial<EngineHandlerDependencies> = {},
): EngineHandlerDependencies {
  return {
    addProject: missing(`addProject`),
    answer: missing(`answer`),
    answerWeeklyIdea: missing(`answerWeeklyIdea`),
    messageRun: missing(`messageRun`),
    projectGroupOf: missing(`projectGroupOf`),
    requestTestPush: missing(`requestTestPush`),
    retryChat: missing(`retryChat`),
    retryWorkstationCpu: missing(`retryWorkstationCpu`),
    roleOf: missing(`roleOf`),
    scopeOf: missing(`scopeOf`),
    sendChat: missing(`sendChat`),
    setAccountGroup: missing(`setAccountGroup`),
    setAccountPause: missing(`setAccountPause`),
    setCeiling: missing(`setCeiling`),
    setGroupLimit: missing(`setGroupLimit`),
    setGroupPause: missing(`setGroupPause`),
    setLeadLimit: missing(`setLeadLimit`),
    setLoadLimits: missing(`setLoadLimits`),
    setPause: missing(`setPause`),
    setPriorities: missing(`setPriorities`),
    setProjectAccount: missing(`setProjectAccount`),
    setProjectGroup: missing(`setProjectGroup`),
    setProjectLive: missing(`setProjectLive`),
    setProjectChecks: missing(`setProjectChecks`),
    setProjectReview: missing(`setProjectReview`),
    setProjectStop: missing(`setProjectStop`),
    setWorkstationCpu: missing(`setWorkstationCpu`),
    stopRun: missing(`stopRun`),
    undoAnswer: missing(`undoAnswer`),
    undoWeeklyIdea: missing(`undoWeeklyIdea`),
    ...over,
  }
}
