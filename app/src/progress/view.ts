import { text, truncate, widthOf } from "tui"
import type { Frame } from "tui"
import type { Run, Step, StepStatus } from "./model.ts"

type Rect = Frame["rect"]

export const STATUS_TEXT: Record<StepStatus, string> = {
  waiting: "Menunggu",
  starting: "Memulai",
  running: "Berjalan",
  done: "Selesai",
  failed: "Gagal",
  needs_you: "Butuh Anda",
  unsure: "Perlu dicek",
}

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
const MARKS = { waiting: "·", done: "✓", failed: "✗", needs_you: "!", unsure: "?" }

const isActive = (step: Step) => step.status === "starting" || step.status === "running"
const isProblem = (step: Step) => step.status === "failed" || step.status === "needs_you" || step.status === "unsure"
// The model only lets a step that needs evidence reach "done" when it has some.
const statusWord = (step: Step) => (step.status === "done" && step.needsEvidence ? "Terkirim" : STATUS_TEXT[step.status])

const mark = (frame: Frame, step: Step) =>
  step.status === "starting" || step.status === "running"
    ? SPINNER[Math.floor(frame.time / 80) % SPINNER.length]!
    : MARKS[step.status]

export function styleOf(frame: Frame, status: StepStatus) {
  if (status === "waiting") return frame.theme.muted
  if (status === "done") return frame.theme.success
  if (status === "failed") return frame.theme.destructive
  if (status === "needs_you" || status === "unsure") return frame.theme.warning
  return frame.theme.primary
}

function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes} mnt ${seconds % 60} dtk` : `${seconds} dtk`
}

// From the first start to the last end; `now` stands in for the end while a step is active.
function elapsed(steps: Step[], now: number): string {
  const starts = steps.flatMap((s) => s.startedAt ?? [])
  if (!starts.length) return ""
  const end = steps.some(isActive) ? now : Math.max(...steps.flatMap((s) => s.endedAt ?? []))
  return Number.isFinite(end) ? duration(end - Math.min(...starts)) : ""
}

export function drawRun(frame: Frame, rect: Rect, run: Run, now: number): void {
  const right = rect.x + rect.columns - 1
  const put = (x: number, y: number, value: string, style = {}) => text(frame, x, y, value, style, rect)
  const putRight = (y: number, value: string) => put(right - widthOf(value), y, value, frame.theme.muted)

  const total = elapsed(run.steps, now)
  put(rect.x + 1, rect.y, truncate(run.title, right - rect.x - 3 - widthOf(total)), frame.theme.heading)
  putRight(rect.y, total)

  run.steps.forEach((step, i) => {
    const y = rect.y + 2 + i
    const style = styleOf(frame, step.status)
    const time = elapsed([step], now)
    const detailX = rect.x + 36
    put(rect.x + 1, y, mark(frame, step), style)
    put(rect.x + 3, y, truncate(step.label, 20))
    put(rect.x + 24, y, statusWord(step), style)
    put(detailX, y, truncate(step.detail, right - detailX - (time ? widthOf(time) + 2 : 0)))
    putRight(y, time)
  })
  if (run.steps.some(isActive)) frame.animate()
}

export function drawBatch(
  frame: Frame,
  rect: Rect,
  runs: Run[],
  totals: { done: number; total: number; jobs?: number; failed: number },
): void {
  const right = rect.x + rect.columns - 1
  const put = (x: number, y: number, value: string, style = {}) => text(frame, x, y, value, style, rect)
  const count = (n: number) => n.toLocaleString("id-ID")
  const jobs = totals.jobs === undefined ? "" : `${count(totals.jobs)} lowongan   `
  put(
    rect.x + 1,
    rect.y,
    `Pengumpulan   ${count(totals.done)} dari ${count(totals.total)} situs   ${jobs}${count(totals.failed)} gagal`,
    frame.theme.heading,
  )

  runs.forEach((run, i) => {
    const y = rect.y + 2 + i
    put(rect.x + 1, y, String(i + 1))
    put(rect.x + 4, y, truncate(run.title, 15))
    drawRow(frame, rect, rect.x + 20, y, right, run.steps)
  })
  if (runs.some((run) => run.steps.some(isActive))) frame.animate()
}

// One tab's steps from `x`. The status is always written in words, and the text around it gives way.
function drawRow(frame: Frame, rect: Rect, x: number, y: number, right: number, steps: Step[]): void {
  const put = (at: number, value: string, style = {}) => text(frame, at, y, value, style, rect)

  const problem = steps.find(isProblem)
  if (problem) {
    const head = `${mark(frame, problem)} ${statusWord(problem)}`
    const end = put(x, head, styleOf(frame, problem.status))
    if (problem.detail) put(end, truncate(`: ${problem.detail}`, right - end))
    return
  }

  const active = steps.find(isActive)
  if (active && active === steps[0] && active.status === "starting") {
    put(x, `${mark(frame, active)} ${statusWord(active)}`, styleOf(frame, active.status))
    return
  }

  const allDone = steps.length > 0 && steps.every((s) => s.status === "done")
  const current = active ?? (allDone ? steps.at(-1) : undefined)
  const word = current ? statusWord(current) : STATUS_TEXT.waiting
  // Cut the step list so that the word after it always fits.
  const list = truncate(steps.map((s) => `${mark(frame, s)} ${s.label}`).join("  "), right - x - widthOf(word) - 2)
  const wordX = put(x, list) + 2
  const end = put(wordX, word, styleOf(frame, current?.status ?? "waiting"))
  if (current?.detail) put(end + 1, truncate(current.detail, right - end - 1))
}
