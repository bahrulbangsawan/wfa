import { matchesShortcut, text, truncate, wrap } from "tui"
import type { Frame, Key } from "tui"
import { emptyProgress, reduce } from "./progress/model.ts"
import type { ProgressEvent, ProgressState, StepStatus } from "./progress/model.ts"
import { drawBatch, STATUS_TEXT, styleOf } from "./progress/view.ts"
import type { SafariClient, SafariResult } from "./safari/client.ts"
import { MAX_TABS, runPool, STEPS, tabRunId, WINDOW_RUN_ID } from "./safari/pool.ts"
import type { Site, SiteResult } from "./safari/pool.ts"

export interface RunRecord { startedAt: string; endedAt: string; stopped: boolean; results: SiteResult[] }
export interface Demo {
  view: (frame: Frame) => void
  keys: (key: Key) => boolean
  /** Stops a run, waits until its Safari window is closed, then calls onQuit. Asking again changes nothing. */
  quit: () => void
  /** The user's ctrl+c: quits, and when repeated later no longer waits. */
  interrupt: () => void
}

interface Outcome { status: "done" | "failed"; detail: string }
type Phase = "idle" | "setup" | "running" | "stopping"

const PAGE_TIMEOUT_MS = 30_000
const FORCE_AFTER_MS = 1000        // a held key, or a SIGINT that npm passes on as well, is not a second decision
const PHASE_TEXT: Record<Phase, string> = {
  idle: "Siap", setup: "Memeriksa Safari", running: "Berjalan", stopping: "Menghentikan",
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Why Safari cannot be used yet, or undefined when it can.
function refusalOf(setup: SafariResult): string | undefined {
  if (!setup.ok) return `Safari belum siap: ${setup.error}${setup.hint ? `. ${setup.hint}` : ""}`
  if (setup.ready === true) return undefined
  const [automation, javascript] = (setup.steps ?? []) as { status: string }[]
  if (automation?.status !== "done") {
    return "Safari belum siap: aplikasi terminal ini belum diizinkan mengendalikan Safari. "
      + "Izinkan di Pengaturan Sistem > Privasi & Keamanan > Automation, lalu tekan s lagi."
  }
  if (javascript?.status === "todo") {
    return "Safari belum siap: nyalakan \"Allow JavaScript from Apple Events\" di menu Develop Safari, lalu tekan s lagi."
  }
  return "Safari belum bisa diperiksa: tab depannya bukan halaman web. Buka satu halaman https di Safari, lalu tekan s lagi."
}

export function createDemo({ sites, client, save, savedAs, onChange, onQuit }: {
  sites: Site[]
  client: SafariClient
  save: (record: RunRecord) => Promise<void>
  savedAs: string                  // shown to the user
  onChange: () => void
  onQuit: (farewell: string[]) => void
}): Demo {
  let screen: "sites" | "batch" = "sites"
  let phase: Phase = "idle"
  let selected = 0
  let progress: ProgressState = emptyProgress
  let latest = new Map<string, Outcome>()      // by site id, over all runs
  let counted = new Map<string, Outcome>()     // by site id, in the run on show
  let message = ""
  let report = ""                              // how the last run ended
  const leftovers = new Set<string>()          // windows the pool could not close
  let control = new AbortController()
  let current: Promise<void> = Promise.resolve()
  let quittingSince: number | undefined
  let hasQuit = false

  function onEvent(event: ProgressEvent) {
    if (event.runId === WINDOW_RUN_ID) {
      if (event.type === "finished") leftovers.add(`Jendela Safari: ${event.detail}`)
      return onChange()
    }
    progress = reduce(progress, event)
    if (event.type === "finished" && (event.outcome === "failed" || event.stepId === STEPS.at(-1)?.id)) {
      const site = progress.runs.find((r) => r.id === event.runId)?.title
      const outcome: Outcome = { status: event.outcome === "done" ? "done" : "failed", detail: event.detail }
      if (site !== undefined) {
        latest.set(site, outcome)
        counted.set(site, outcome)
      }
    }
    onChange()
  }

  // Everything up to the first await happens within the key press.
  async function run(signal: AbortSignal) {
    const before = { screen, progress, counted }
    const startedAt = new Date()
    phase = "setup"
    screen = "batch"
    message = ""
    progress = emptyProgress
    counted = new Map()
    const first = sites.slice(0, MAX_TABS)
    first.forEach((site, i) =>
      onEvent({ type: "intent", at: Date.now(), runId: tabRunId(i + 1), title: site.id, steps: STEPS }))

    const setup = await client.call(["setup"], signal)
    const refusal = signal.aborted ? "Dihentikan sebelum Safari dibuka." : refusalOf(setup)
    if (refusal !== undefined) {
      first.forEach((_, i) => onEvent({ type: "rejected", at: Date.now(), runId: tabRunId(i + 1), reason: refusal }))
      message = progress.notice
      progress = before.progress
      counted = before.counted
      if (screen === "batch") screen = before.screen
      return
    }

    phase = "running"
    onChange()
    let results: SiteResult[]
    try {
      results = await runPool(client, sites, { size: MAX_TABS, timeoutMs: PAGE_TIMEOUT_MS, signal, onEvent })
    } catch (error) {
      const detail = `Pengumpulan berhenti karena galat: ${messageOf(error)}`
      for (const { id, steps } of progress.runs) {
        const open = steps.find((s) => s.status === "starting" || s.status === "running")
        if (open) onEvent({ type: "finished", at: Date.now(), runId: id, stepId: open.id, outcome: "failed", detail })
      }
      message = report = `${detail}. Hasil tidak disimpan.`
      return
    }

    const endedAt = new Date()
    const read = results.filter((r) => r.ok).length
    const seconds = Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)
    const summary = `${signal.aborted ? "Dihentikan" : "Proses berakhir"}: ${read} situs dibaca, ${results.length - read} gagal, ${seconds} dtk.`
    try {
      await save({ startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString(), stopped: signal.aborted, results })
      message = report = `${summary} Hasil: ${savedAs}`
    } catch (error) {
      message = report = `${summary} Hasil gagal disimpan: ${messageOf(error)}`
    }
  }

  function start() {
    if (phase !== "idle" || quittingSince !== undefined) return
    control = new AbortController()
    current = run(control.signal)
      .catch((error: unknown) => { message = report = `Galat: ${messageOf(error)}` })
      .finally(() => {
        phase = "idle"
        onChange()
      })
  }

  function stop() {
    if (phase === "idle" || phase === "stopping") return
    phase = "stopping"
    control.abort()
  }

  function leave(extra: string[] = []) {
    if (hasQuit) return
    hasQuit = true
    onQuit([...(report ? [report] : []), ...leftovers, ...extra])
  }

  function interrupt() {
    if (quittingSince === undefined) return quit()
    if (Date.now() - quittingSince < FORCE_AFTER_MS) return
    leave(["Keluar paksa: jendela Safari milik alat ini mungkin masih terbuka. Tutup sendiri bila masih ada."])
  }

  function quit() {
    if (quittingSince !== undefined) return
    quittingSince = Date.now()
    if (phase === "idle") return leave()
    stop()
    void current.then(() => leave())
    onChange()
  }

  function keys(key: Key): boolean {
    const last = sites.length - 1
    if (matchesShortcut(key, "ctrl+c")) interrupt()
    // Suspended, the app could not close its Safari window.
    else if (matchesShortcut(key, "ctrl+z")) return true
    else if (key.text === "q") quit()
    else if (key.text === "1") screen = "sites"
    else if (key.text === "2") screen = "batch"
    else if (key.text === "s") start()
    else if (key.name === "escape") stop()
    else if (screen !== "sites") return false
    else if (key.name === "up") selected = Math.max(0, selected - 1)
    else if (key.name === "down") selected = Math.min(last, selected + 1)
    else if (key.name === "pageup") selected = Math.max(0, selected - 10)
    else if (key.name === "pagedown") selected = Math.min(last, selected + 10)
    else if (key.name === "home") selected = 0
    else if (key.name === "end") selected = last
    else return false
    return true
  }

  function siteState(site: Site): { word: string; status: StepStatus; detail: string } {
    const steps = progress.runs.find((r) => r.title === site.id)?.steps
    const active = steps?.find((s) => s.status === "starting" || s.status === "running")
    if (active) return { word: STATUS_TEXT[active.status], status: active.status, detail: "" }
    const outcome = latest.get(site.id)
    return outcome ? { word: STATUS_TEXT[outcome.status], ...outcome } : { word: "Belum dibaca", status: "waiting", detail: "" }
  }

  function drawSites(frame: Frame, rect: Frame["rect"]) {
    const right = rect.x + rect.columns - 1
    const put = (x: number, y: number, value: string, style = {}) =>
      text(frame, x, y, truncate(value, right - x), style, rect)
    const rows = Math.max(1, rect.rows - 4)
    const from = Math.max(0, Math.min(selected - Math.floor(rows / 2), sites.length - rows))
    sites.slice(from, from + rows).forEach((site, i) => {
      const y = rect.y + i
      const { word, status, detail } = siteState(site)
      if (from + i === selected) put(rect.x, y, ">")
      put(rect.x + 1, y, String(from + i + 1))
      put(rect.x + 6, y, truncate(site.id, 24))
      put(rect.x + 32, y, word, styleOf(frame, status))
      put(rect.x + 46, y, detail)
    })
    const site = sites[selected]
    if (!site) return
    // The row cuts a long reason off; the selected site shows all of it.
    const y = rect.y + rect.rows - 3
    put(rect.x + 1, y, site.url, frame.theme.muted)
    wrap(siteState(site).detail, rect.columns - 2).slice(0, 2).forEach((line, i) => put(rect.x + 1, y + 1 + i, line))
  }

  function view(frame: Frame) {
    const { x, y, columns, rows } = frame.rect
    const put = (row: number, value: string, style = {}) => text(frame, x + 1, y + row, truncate(value, columns - 2), style)
    const rule = (row: number) => text(frame, x, y + row, "─".repeat(columns), frame.theme.muted)
    const quitting = quittingSince !== undefined

    put(0, `wfa tahap 0   ${quitting ? "Keluar" : PHASE_TEXT[phase]}`, frame.theme.heading)
    const batchX = text(frame, x + 1, y + 1, "1 Situs", screen === "sites" ? frame.theme.primary : frame.theme.muted) + 3
    text(frame, batchX, y + 1, "2 Pengumpulan", screen === "batch" ? frame.theme.primary : frame.theme.muted)
    rule(2)

    const note = quitting ? "Menutup jendela Safari milik alat ini, lalu keluar." : message
    const warnings = [...leftovers].slice(-1).flatMap((l) => wrap(l, columns - 2).slice(0, 3))
    const notes = wrap(note, columns - 2).slice(0, 3)
    const footer = rows - 2 - warnings.length - notes.length
    const body = { x, y: y + 3, columns, rows: Math.max(0, footer - 3) }
    if (screen === "sites") drawSites(frame, body)
    else {
      const failed = [...counted.values()].filter((o) => o.status === "failed").length
      drawBatch(frame, body, progress.runs, { done: counted.size, total: sites.length, failed })
    }

    rule(footer)
    warnings.forEach((line, i) => put(footer + 1 + i, line, frame.theme.warning))
    notes.forEach((line, i) => put(footer + 1 + warnings.length + i, line))
    const available = quitting ? ["ctrl+c keluar paksa"]
      : [...(phase === "idle" ? ["s mulai"] : phase === "stopping" ? [] : ["esc hentikan"]),
          "1 Situs", "2 Pengumpulan", ...(screen === "sites" ? ["↑↓ pilih"] : []), "q keluar"]
    put(rows - 1, available.join("   "), frame.theme.muted)
  }

  return { view, keys, quit, interrupt }
}
