import type { ProgressEvent, StepDef } from "../progress/model.ts"
import { NOT_STARTED } from "./client.ts"
import type { SafariClient, SafariResult } from "./client.ts"

export interface Site { id: string; url: string; allowedHosts: string[] }
export type SiteResult =
  | { site: Site; ok: true; url: string; title: string; text: string }
  | { site: Site; ok: false; reason: "redirected" | "timeout" | "blocked" | "window_closed" | "error"; detail: string }

type Reason = Extract<SiteResult, { ok: false }>["reason"]
type Failed = Extract<SafariResult, { ok: false }>

export const MAX_TABS = 10
const POLL_MS = 500
const INTERACTIVE_MS = 8000        // pages with ads or trackers may never become "complete"
const PAGE_SECONDS = "10"
const MAX_TEXT = "200000"
export const STEPS: StepDef[] = [{ id: "open", label: "Buka" }, { id: "read", label: "Baca" }]
/** The run a tab's events belong to, numbered from 1. The first tabs take the first sites, in order. */
export const tabRunId = (slot: number) => `tab-${slot}`
/** The extra run for a window that could not be closed. */
export const WINDOW_RUN_ID = "window"

const WINDOW_GONE = /Safari window \S+ not found/
const TAB_GONE = /tab \S+ not found in window/
const NO_PERMISSION = /Allow JavaScript from Apple Events|-1743|not authori[sz]ed/i
const NO_WINDOW_MADE = /did not open a new window|instead of a new window/
const UNSURE_WINDOW = /cannot tell which new window is ours/
const TRIES = 3
const WRONG_HOST = /^wrong tab: host is "([^"]*)"/
const NAVIGATED = /navigated away|did not run the code/

interface Probe {
  state: "loading" | "interactive" | "complete"
  href: string
  origin: number                   // when this document's navigation began
  old: boolean                     // still the document that "open" is replacing
  status: number | null            // null while unknown but being checked, 0 when it cannot be known
  error?: string                   // text of Safari's own error page
  mark?: string                    // the slot that first looked at this document
}
interface Listed { windowId: number; tabs: { url: string }[] }

// __mbcNav is planted by the CLI's "open" in the document it leaves behind.
// Safari may lack responseStatus. A block page is short, so for a short page on an allowed host the same address is
// asked once more from the page, in the background: waiting for it here would hold up the queue.
const PROBE = `
const nav = performance.getEntriesByType("navigation")[0];
const text = document.body ? document.body.innerText : "";
const page = { state: document.readyState, href: location.href, origin: performance.timeOrigin,
  old: window.__mbcNav !== undefined, status: (nav && nav.responseStatus) || 0 };
if (!page.old) page.mark = window.__wfaSlot = window.__wfaSlot || args.mark;
if (location.protocol === "safari-resource:") page.error = text.replace(/\\s+/g, " ").trim().slice(0, 500);
else if (!page.status && !page.old && page.state !== "loading" && args.hosts.includes(location.hostname) && text.length < 2000) {
  if (window.__wfaStatus === undefined) {
    window.__wfaStatus = null;
    fetch(location.href, { cache: "force-cache", credentials: "include", signal: AbortSignal.timeout(5000) })
      .then((r) => { window.__wfaStatus = r.status; if (r.body) r.body.cancel(); }, () => { window.__wfaStatus = 0; });
  }
  page.status = window.__wfaStatus;
}
return page;`

const why = (r: Failed) => (r.hint ? `${r.error} (${r.hint})` : r.error)
const urlOf = (value: unknown) => URL.parse(String(value))
const isBlankOr = (shown: string | undefined, url: string) =>
  shown !== undefined && ["", "about:blank", "favorites://", url, urlOf(url)?.href].includes(shown)

/** Reads every site in at most ten tabs of one window that this call opens, and closes again. */
export async function runPool(client: SafariClient, sites: Site[], opts: {
  size: number; timeoutMs: number; signal: AbortSignal; onEvent: (e: ProgressEvent) => void
}): Promise<SiteResult[]> {
  const { size, timeoutMs, signal, onEvent } = opts
  if (!Number.isInteger(size) || size < 1 || size > MAX_TABS) {
    throw new RangeError(`size harus bilangan bulat 1 sampai ${MAX_TABS}, bukan ${size}`)
  }

  const results = new Array<SiteResult>(sites.length)
  let next = 0
  let windowId: string | undefined
  let windowGone = false
  let tabCount = 0                 // tabs this call opened in its window
  const windowSettled = Promise.withResolvers<void>()

  // Once halted, no command is sent any more and every remaining site ends with this reason.
  let halted: { reason: Reason; detail: string } | undefined
  const stop = new AbortController()
  const halt = (reason: Reason, detail: string) => {
    halted ??= { reason, detail }
    stop.abort()
    windowSettled.resolve()        // nobody may keep waiting for a window that will not come
  }
  const onAbort = () => halt("error", "Dibatalkan sebelum situs ini selesai dibaca")

  const call = (...args: string[]) => client.call(args, stop.signal)

  // A window closed halfway through a command gives vague errors such as "Can't get object.": ask again.
  async function explain(failed: Failed, tab = "1"): Promise<Failed> {
    if (halted || windowId === undefined || WINDOW_GONE.test(failed.error) || TAB_GONE.test(failed.error)) return failed
    const again = await call("js", "--window", windowId, "--tab", tab, "--code", "return 1", "--timeout", PAGE_SECONDS)
    return !again.ok && (WINDOW_GONE.test(again.error) || TAB_GONE.test(again.error)) ? again : failed
  }

  // Stops the whole pool when a failed command means that no site can go on.
  function isFatal(cause: Failed): boolean {
    if (WINDOW_GONE.test(cause.error)) {
      windowGone = true
      halt("window_closed", `Jendela Safari ditutup atau disembunyikan: ${why(cause)}`)
    } else if (TAB_GONE.test(cause.error)) {
      // The tabs after a closed one move up a number, so a page could be taken for another site's.
      halt("window_closed", `Tab di jendela Safari ditutup, nomor tab lain bergeser: ${why(cause)}`)
    } else if (NO_PERMISSION.test(cause.error)) {
      halt("error", `Safari menolak perintah: ${why(cause)}`)
    }
    return halted !== undefined
  }

  const haltCount = (count: unknown) => halt("window_closed",
    `Jumlah tab di jendela Safari berubah menjadi ${count}, seharusnya ${tabCount}, jadi nomor tab tidak bisa dipercaya lagi`)

  // A tab number is only good while the window holds exactly the tabs opened here: when the user closes or adds one,
  // the others move. Runs `command` right after that check, with nothing in between, and only if it passed.
  async function withTabsChecked(command?: string[]): Promise<SafariResult> {
    for (let tries = 1; ; tries++) {
      const gate = new AbortController()
      // The commands run one by one, so tabCount is compared here, before the next one can change it.
      const checking = client.call(["tabs", "--window", String(windowId)], stop.signal).then((counted) => {
        if (!counted.ok) gate.abort()
        else if (counted.tabCount !== tabCount) haltCount(counted.tabCount)
        return counted
      })
      const running = command && client.call(command, AbortSignal.any([stop.signal, gate.signal]))
      const counted = await checking
      const result = await running
      if (counted.ok) return result ?? counted
      if (halted || isFatal(counted) || tries === TRIES) return counted
    }
  }

  // Whether a failed --new-tab left its tab behind. Only a tab at the end leaves the other numbers alone; one that the
  // user added between ours gives the same count. Returns why the answer cannot be used, if so.
  function settleNewTab(listed: SafariResult, url: string): string | undefined {
    if (!listed.ok) return why(listed)
    const tabs = (listed.windows as Listed[]).find((w) => String(w.windowId) === windowId)?.tabs
    if (!tabs?.length) return `window ${windowId} is not in the list, or its tabs could not be read`
    if (tabs.length === tabCount + 1 && isBlankOr(tabs.at(-1)?.url, url)) tabCount++
    else if (tabs.length !== tabCount) haltCount(tabs.length)
  }

  // The CLI adds the tab before it navigates, so a failed command may still have left one. The listings are queued right
  // behind it, before anything else can run, and dropped as soon as they are not needed.
  async function openTab(url: string): Promise<SafariResult> {
    const settled = new AbortController()
    const opening = call("open", url, "--new-tab", "--window", String(windowId), "--no-wait").then((opened) => {
      if (opened.ok) tabCount++
      // Without its window there is nothing to list, and a listing would start Safari again if the user quit it.
      if (opened.ok || WINDOW_GONE.test(opened.error)) settled.abort()
      return opened
    })
    const listings = Array.from({ length: TRIES }, (_, i) =>
      client.call(["tabs"], AbortSignal.any([stop.signal, settled.signal])).then((listed) => {
        if (halted || settled.signal.aborted) return
        const unusable = settleNewTab(listed, url)
        if (unusable === undefined) settled.abort()
        else if (i === TRIES - 1) halt("window_closed", `Tab di jendela Safari tidak bisa diperiksa setelah satu tab gagal dibuka: ${unusable}`)
      }))
    await Promise.all(listings)
    return opening
  }

  async function openWindow(url: string): Promise<SafariResult> {
    // Remembered so that a window that was already there is never mistaken for ours.
    const listed = await call("tabs")
    const before = listed.ok ? new Set((listed.windows as Listed[]).map((w) => w.windowId)) : undefined
    const opened = await call("open", url, "--new-window", "--no-wait")
    if (opened.ok) {
      windowId = String(opened.windowId)
      tabCount = 1
      windowSettled.resolve()
      return opened
    }
    halt("error", `Jendela Safari gagal dibuka: ${why(opened)}`)
    if (UNSURE_WINDOW.test(opened.error)) reportWindow(onEvent, "Mungkin ada jendela Safari kosong yang tertinggal. Tutup sendiri bila tidak dipakai")
    else if (opened.error !== NOT_STARTED && !NO_WINDOW_MADE.test(opened.error) && !NO_PERMISSION.test(opened.error)) {
      await closeOrphan(client, url, before, onEvent)
    }
    return opened
  }

  async function runSlot(slot: number): Promise<void> {
    const runId = tabRunId(slot)
    let tab: string | undefined

    async function visit(site: Site): Promise<SiteResult> {
      let step = "open"
      const fail = (reason: Reason, detail: string): SiteResult => {
        onEvent({ type: "finished", at: Date.now(), runId, stepId: step, outcome: "failed", detail })
        return { site, ok: false, reason, detail }
      }
      const failHalted = () => fail(halted?.reason ?? "error", halted?.detail ?? "")
      // For a verdict taken from what the page shows: it only counts if the page is this site's.
      const failChecked = async (reason: Reason, detail: string) => {
        await withTabsChecked()
        return halted ? failHalted() : fail(reason, detail)
      }
      const redirected = (host: string) => failChecked("redirected", `Dialihkan ke ${host || "alamat lain"}, bukan situs yang dituju`)
      const isAllowed = (url: URL | null) => url !== null && site.allowedHosts.includes(url.hostname)

      onEvent({ type: "intent", at: Date.now(), runId, title: site.id, steps: STEPS })
      if (halted) return failHalted()

      if (slot > 1) await windowSettled.promise
      if (halted) return failHalted()
      const openedAt = Date.now()
      let opened: SafariResult
      if (windowId === undefined) opened = await openWindow(site.url)
      else if (tab === undefined) opened = await openTab(site.url)
      else opened = await withTabsChecked(["open", site.url, "--window", windowId, "--tab", tab, "--no-wait"])
      if (!opened.ok) {
        if (isFatal(await explain(opened, tab))) return failHalted()
        return fail("error", `Halaman gagal dibuka: ${why(opened)}`)
      }
      tab = String(opened.tab)
      onEvent({ type: "started", at: Date.now(), runId, stepId: "open" })

      const target = ["--window", String(windowId), "--tab", tab]
      const deadline = Date.now() + timeoutMs
      let interactiveSince: number | undefined
      let last = "halaman belum menjawab"
      for (;;) {
        if (halted) return failHalted()
        const probed = await call("js", ...target, "--code", PROBE,
          "--args", JSON.stringify({ hosts: site.allowedHosts, mark: runId }), "--timeout", PAGE_SECONDS)
        const late = Date.now() >= deadline
        if (!probed.ok) {
          if (isFatal(probed)) return failHalted()      // a vague error is asked again by the next probe
          last = why(probed)
        } else {
          const page = probed.value as Probe
          if (page.mark !== undefined && page.mark !== runId) {
            halt("window_closed", "Urutan tab di jendela Safari berubah, jadi nomor tab tidak bisa dipercaya lagi")
            return failHalted()
          }
          const isNew = !page.old && page.origin >= openedAt
          last = isNew ? `status ${page.state}` : "situs belum menjawab"
          if (isNew && page.error !== undefined) return failChecked("error", `Safari tidak bisa membuka halaman: ${page.error}`)

          if (!isNew || page.state !== "interactive") interactiveSince = undefined
          else interactiveSince ??= Date.now()
          const url = urlOf(page.href)
          const isWeb = url?.protocol === "https:" || url?.protocol === "http:"
          const isLoaded = page.state === "complete"
            || (interactiveSince !== undefined && Date.now() - interactiveSince >= INTERACTIVE_MS)
          if (isNew && isWeb && isLoaded && (page.status !== null || late)) {
            if (!isAllowed(url)) return redirected(url.host)
            if (page.status === 403 || page.status === 429) return failChecked("blocked", `Situs menolak dengan status ${page.status}`)
            if (step === "open") {
              onEvent({ type: "finished", at: Date.now(), runId, stepId: "open", outcome: "done", detail: "" })
              step = "read"      // shown as "Memulai" until the text is really here
            }

            const read = await call("extract", ...target, "--mode", "text", "--max-chars", MAX_TEXT,
              "--expect-host", url.host, "--timeout", PAGE_SECONDS)
            if (read.ok) {
              // The page can still move between the CLI's host check and its read; this address came with the text.
              const from = urlOf(read.url)
              if (!isAllowed(from)) return redirected(from?.host ?? "")
              const text = String(read.text)
              // Some pages fill in their text after they have loaded. Without any, nothing has been read.
              if (/\S/.test(text)) {
                const checked = await withTabsChecked()
                if (halted) return failHalted()
                if (!checked.ok) return fail("error", `Isi halaman tidak bisa dipastikan milik situs ini: ${why(checked)}`)
                const detail = `${text.length.toLocaleString("id-ID")} karakter`
                onEvent({ type: "finished", at: Date.now(), runId, stepId: "read", outcome: "done", detail })
                return { site, ok: true, url: String(read.url), title: String(read.title), text }
              }
              last = "halaman belum menampilkan teks"
            } else {
              const wrongHost = WRONG_HOST.exec(read.error)
              if (wrongHost) return redirected(wrongHost[1] ?? "")
              if (!NAVIGATED.test(read.error)) {
                if (isFatal(await explain(read, tab))) return failHalted()
                return fail("error", `Halaman gagal dibaca: ${why(read)}`)
              }
              last = why(read)
            }
          }
        }
        if (late) return fail("timeout", `Halaman belum siap setelah ${(timeoutMs / 1000).toLocaleString("id-ID")} detik (${last})`)
        await sleep(POLL_MS, stop.signal)
      }
    }

    while (next < sites.length) {
      const index = next++
      const site = sites[index] as Site
      results[index] = await visit(site)
      // Trying again could leave an extra tab behind. The first slot always has one, so every site still gets its turn.
      if (tab === undefined && !halted) return
    }
  }

  if (signal.aborted) onAbort()
  else signal.addEventListener("abort", onAbort, { once: true })
  try {
    const slots = Array.from({ length: Math.min(size, sites.length) }, (_, i) => runSlot(i + 1).catch((error: unknown) => {
      halt("error", `Berhenti karena galat: ${String(error)}`)
      throw error
    }))
    const broken = (await Promise.allSettled(slots)).find((s) => s.status === "rejected")
    if (broken) throw broken.reason
  } finally {
    signal.removeEventListener("abort", onAbort)
    if (windowId !== undefined && !windowGone) await closeWindow(client, windowId, onEvent)
  }
  return results
}

async function closeWindow(client: SafariClient, windowId: string, onEvent: (e: ProgressEvent) => void) {
  let closed = await client.call(["close", "--window", windowId])
  if (!closed.ok && !WINDOW_GONE.test(closed.error)) closed = await client.call(["close", "--window", windowId])
  if (closed.ok || WINDOW_GONE.test(closed.error)) return
  reportWindow(onEvent, `Jendela belum tertutup: ${why(closed)}`)
}

// A window left behind does not change the results, so it gets a row of its own.
function reportWindow(onEvent: (e: ProgressEvent) => void, detail: string) {
  const at = Date.now()
  onEvent({ type: "intent", at, runId: WINDOW_RUN_ID, title: "Jendela Safari", steps: [{ id: "close", label: "Tutup jendela" }] })
  onEvent({ type: "finished", at, runId: WINDOW_RUN_ID, stepId: "close", outcome: "failed", detail })
}

// "open --new-window" can fail after making the window, and then its id is unknown. The CLI's own list of windows it
// opened can be stale, so a window is closed only if it is the single one that was not there before, and holds nothing else.
async function closeOrphan(client: SafariClient, url: string, before: Set<number> | undefined, onEvent: (e: ProgressEvent) => void) {
  const listed = before ? await client.call(["tabs"]) : undefined
  if (before && listed?.ok) {
    const unseen = (listed.windows as Listed[]).filter((w) => !before.has(w.windowId))
    const [only] = unseen
    if (!only) return
    if (unseen.length === 1 && only.tabs.length === 1 && isBlankOr(only.tabs[0]?.url, url)) {
      return closeWindow(client, String(only.windowId), onEvent)
    }
  }
  reportWindow(onEvent, "Mungkin ada jendela Safari yang tertinggal. Tutup sendiri bila tidak dipakai")
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const wake = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", wake)
      resolve()
    }
    const timer = setTimeout(wake, ms)
    signal.addEventListener("abort", wake)
  })
}
