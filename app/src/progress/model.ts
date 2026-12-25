export type StepStatus = "waiting" | "starting" | "running" | "done" | "failed" | "needs_you" | "unsure"
export interface StepDef { id: string; label: string; needsEvidence?: boolean }
export interface Step extends StepDef { status: StepStatus; detail: string; startedAt?: number; endedAt?: number; evidence?: string }
export interface Run { id: string; title: string; steps: Step[] }
export interface ProgressState { runs: Run[]; notice: string }
export type ProgressEvent =
  | { type: "intent"; at: number; runId: string; title: string; steps: StepDef[] }
  | { type: "started"; at: number; runId: string; stepId: string }
  | { type: "detail"; at: number; runId: string; stepId: string; detail: string }
  | { type: "finished"; at: number; runId: string; stepId: string; outcome: "done" | "failed" | "needs_you" | "unsure"; detail: string; evidence?: string }
  | { type: "rejected"; at: number; runId: string; reason: string }

export const emptyProgress: ProgressState = { runs: [], notice: "" }

const ENDED: ReadonlySet<StepStatus> = new Set<StepStatus>(["done", "failed", "needs_you", "unsure"])

// A step that needs evidence (sending) is never started optimistically: it waits for "started".
const startOptimistically = (step: Step, at: number): Step =>
  step.status === "waiting" && !step.needsEvidence ? { ...step, status: "starting", startedAt: at } : step

export function reduce(state: ProgressState, event: ProgressEvent): ProgressState {
  if (event.type === "intent") {
    const steps = event.steps.map((def, i): Step => {
      const step: Step = { ...def, status: "waiting", detail: "" }
      return i === 0 ? startOptimistically(step, event.at) : step
    })
    const run: Run = { id: event.runId, title: event.title, steps }
    const known = state.runs.some((r) => r.id === run.id)
    const runs = known ? state.runs.map((r) => (r.id === run.id ? run : r)) : [...state.runs, run]
    return { runs, notice: "" }
  }

  const run = state.runs.find((r) => r.id === event.runId)
  if (!run) return state
  if (event.type === "rejected") return { runs: state.runs.filter((r) => r !== run), notice: event.reason }

  const index = run.steps.findIndex((s) => s.id === event.stepId)
  const step = run.steps[index]
  if (!step || ENDED.has(step.status)) return state

  const steps = [...run.steps]
  if (event.type === "started") {
    steps[index] = { ...step, status: "running", startedAt: step.startedAt ?? event.at }
  } else if (event.type === "detail") {
    steps[index] = { ...step, detail: event.detail }
  } else {
    // "done" on a step that needs evidence, without any, is not a success we can claim.
    const status = event.outcome === "done" && step.needsEvidence && !event.evidence ? "unsure" : event.outcome
    steps[index] = { ...step, status, detail: event.detail, endedAt: event.at, evidence: event.evidence }
    const next = steps[index + 1]
    if (status === "done" && next) steps[index + 1] = startOptimistically(next, event.at)
  }
  return { ...state, runs: state.runs.map((r) => (r === run ? { ...run, steps } : r)) }
}
