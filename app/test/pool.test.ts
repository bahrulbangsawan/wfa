import assert from "node:assert/strict"
import { test } from "node:test"
import type { TestContext } from "node:test"
import type { ProgressEvent } from "../src/progress/model.ts"
import { createClient } from "../src/safari/client.ts"
import type { SafariResult } from "../src/safari/client.ts"
import { runPool } from "../src/safari/pool.ts"
import type { Site, SiteResult } from "../src/safari/pool.ts"

const WINDOW = 7
const GONE: SafariResult = { ok: false, error: `Safari window ${WINDOW} not found (closed?)`, hint: "Run `tabs`" }

interface Page {
  after?: number            // ms until the new document replaces the old one; Infinity: never
  state?: string
  lands?: string            // final address after redirects
  status?: number | null
  error?: string            // Safari's own error page
  extract?: (read: number) => SafariResult
}
interface Tab { url: string; openedAt: number; reads: number; mark?: string }
interface UserWindow { windowId: number; tabs: { url: string }[] }

// Behaves like the real CLI in the ways the pool depends on: one window, numbered tabs, and the old
// document staying in place until the new one arrives.
class FakeSafari {
  commands: string[][] = []
  tabs: Tab[] = []
  open = false
  others: UserWindow[] = [{ windowId: 3, tabs: [{ url: "https://milik-pengguna.example/" }] }]
  override: (args: string[]) => SafariResult | Promise<SafariResult> | undefined = () => undefined
  pages: Record<string, Page>
  constructor(pages: Record<string, Page> = {}) { this.pages = pages }

  exec = async (args: string[]): Promise<SafariResult> => {
    this.commands.push(args)
    const at = Date.now()
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    return (await this.override(args)) ?? this.answer(args, at)
  }

  answer(args: string[], at: number): SafariResult {
    const flag = (name: string) => args[args.indexOf(`--${name}`) + 1]
    const has = (name: string) => args.includes(`--${name}`)
    if (args[0] === "open") {
      if (has("new-window")) this.open = true
      else if (!this.open) return has("new-tab") ? { ok: false, error: "Can't get object." } : GONE
      const tab: Tab = { url: args[1] ?? "", openedAt: at, reads: 0 }
      const n = has("tab") ? Number(flag("tab")) : this.tabs.length + 1
      this.tabs[n - 1] = tab
      return { ok: true, windowId: WINDOW, tab: n, ownWindow: true }
    }
    if (args[0] === "tabs" && has("window")) return this.open ? { ok: true, windowId: WINDOW, tabCount: this.tabs.length } : GONE
    if (args[0] === "tabs") {
      const own = this.open ? [{ windowId: WINDOW, tabs: this.tabs.map((t) => ({ url: t.url })) }] : []
      return { ok: true, windows: [...own, ...this.others] }
    }
    if (!this.open) return GONE
    if (args[0] === "close") {
      this.open = false
      return { ok: true, closed: "window" }
    }
    const tab = this.tabs[Number(flag("tab")) - 1]
    if (!tab) return { ok: false, error: `tab ${flag("tab")} not found in window ${WINDOW}` }
    const page = this.pages[tab.url] ?? {}
    const href = page.error ? "safari-resource:/ErrorPage.html" : page.lands ?? tab.url
    if (args[0] === "js") {
      const isNew = Date.now() >= tab.openedAt + (page.after ?? 0)
      if (isNew && has("args")) tab.mark ??= (JSON.parse(flag("args") ?? "") as { mark: string }).mark
      return { ok: true, value: isNew
        ? { state: page.state ?? "complete", href, origin: tab.openedAt + 1, old: false, mark: tab.mark, status: page.status === undefined ? 200 : page.status, error: page.error }
        : { state: "complete", href: "https://sebelumnya.example/", origin: tab.openedAt - 5000, old: true, status: 200 } }
    }
    assert.equal(args[0], "extract")
    if (page.extract) return page.extract(++tab.reads)
    const host = new URL(href).host
    if (host !== flag("expect-host")) return { ok: false, error: `wrong tab: host is "${host}", expected "${flag("expect-host")}"` }
    return { ok: true, url: href, title: `Judul ${tab.url}`, text: `Isi ${tab.url}` }
  }

  names = () => this.commands.map((c) => c[0])
  closes = () => this.commands.filter((c) => c[0] === "close").map((c) => c[2])
}

const leftover = (events: ProgressEvent[]) => events.filter((e) => e.runId === "window" && e.type === "finished")
const siteAt = (n: number): Site => ({ id: `Situs ${n}`, url: `https://s${n}.example/karier`, allowedHosts: [`s${n}.example`] })
const sitesTo = (count: number) => Array.from({ length: count }, (_, i) => siteAt(i + 1))

function start(t: TestContext, safari: FakeSafari, sites: Site[], options: { size?: number; timeoutMs?: number } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
  const events: ProgressEvent[] = []
  const abort = new AbortController()
  const promise = runPool(createClient(safari.exec), sites, {
    size: options.size ?? 10, timeoutMs: options.timeoutMs ?? 20_000, signal: abort.signal, onEvent: (e) => events.push(e),
  })
  // Moves the mocked clock until the pool settles; a pool that hangs fails here instead of blocking the suite.
  const finish = async (onStep: () => void = () => {}) => {
    let settled = false
    const mark = () => { settled = true }
    promise.then(mark, mark)
    for (let i = 0; i < 40_000; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (settled) return promise
      onStep()
      t.mock.timers.tick(10)
    }
    throw new Error("runPool did not settle")
  }
  return { events, abort, finish, promise }
}

const failure = (result: SiteResult | undefined) => {
  assert.ok(result && !result.ok, "expected a failed site")
  return result
}

// Every site ends exactly once in the events, the same way as in its result.
function assertEventsMatch(events: ProgressEvent[], results: SiteResult[]) {
  const titles = new Map<string, string>()
  const ends = new Map<string, string[]>()
  for (const e of events) {
    if (e.runId === "window") continue
    if (e.type === "intent") {
      titles.set(e.runId, e.title)
      assert.deepEqual(e.steps, [{ id: "open", label: "Buka" }, { id: "read", label: "Baca" }])
    } else if (e.type === "finished" && (e.outcome !== "done" || e.stepId === "read")) {
      const title = titles.get(e.runId) ?? ""
      ends.set(title, [...(ends.get(title) ?? []), e.outcome === "done" ? "done" : `failed: ${e.detail}`])
    }
  }
  assert.equal(ends.size, results.length)
  for (const r of results) assert.deepEqual(ends.get(r.site.id), [r.ok ? "done" : `failed: ${r.detail}`])
}

test("pool tidak melebihi ukuran dan menolak size di luar 1..10", async (t) => {
  const safari = new FakeSafari()
  const sites = sitesTo(25)
  const { events, finish } = start(t, safari, sites)
  // Before Safari has answered anything, the first ten are already announced.
  assert.deepEqual(events.map((e) => [e.type, e.runId]), Array.from({ length: 10 }, (_, i) => ["intent", `tab-${i + 1}`]))
  let most = 0
  const results = await finish(() => {
    const busy = new Map<string, boolean>()
    for (const e of events) {
      if (e.type === "started") busy.set(e.runId, true)
      if (e.type === "finished" && e.stepId === "read") busy.set(e.runId, false)
    }
    most = Math.max(most, [...busy.values()].filter(Boolean).length)
  })
  assert.equal(most, 10)
  assert.equal(safari.tabs.length, 10)
  assert.deepEqual(results.map((r) => r.site), sites)
  assert.deepEqual(results.map((r) => r.ok && r.text), sites.map((s) => `Isi ${s.url}`))
  assertEventsMatch(events, results)

  const opens = safari.commands.filter((c) => c[0] === "open")
  assert.equal(safari.names()[0], "tabs")
  assert.deepEqual(opens[0], ["open", sites[0]?.url, "--new-window", "--no-wait"])
  assert.equal(opens.filter((c) => c.includes("--new-tab") && c.includes(String(WINDOW))).length, 9)
  assert.ok(!safari.names().includes("wait"))
  assert.deepEqual(safari.commands.at(-1), ["close", "--window", String(WINDOW)])

  const client = createClient(safari.exec)
  const opts = { timeoutMs: 1000, signal: new AbortController().signal, onEvent: () => {} }
  for (const size of [0, 11, 2.5, NaN]) await assert.rejects(async () => runPool(client, sites, { ...opts, size }), RangeError)
})

test("tanpa situs tidak membuka jendela", async (t) => {
  const safari = new FakeSafari()
  assert.deepEqual(await start(t, safari, []).finish(), [])
  assert.deepEqual(safari.commands, [])
})

test("halaman lambat tidak menahan yang lain", async (t) => {
  const sites = sitesTo(12)
  const safari = new FakeSafari({ [siteAt(1).url]: { after: Infinity } })
  const { events, finish } = start(t, safari, sites, { size: 3, timeoutMs: 15_000 })
  const results = await finish()
  assert.equal(failure(results[0]).reason, "timeout")
  assert.match(failure(results[0]).detail, /15 detik/)
  assert.ok(results.slice(1).every((r) => r.ok))
  const last = events.findLast((e) => e.type === "finished")
  assert.deepEqual([last?.runId, last?.type === "finished" && last.outcome], ["tab-1", "failed"])
  assertEventsMatch(events, results)
})

test("isi halaman sebelumnya di tab yang sama tidak pernah dibaca", async (t) => {
  // Both sites live on one host, so only the age of the document tells them apart.
  const sites = [1, 2].map((n): Site => ({ id: `Halaman ${n}`, url: `https://satu.example/${n}`, allowedHosts: ["satu.example"] }))
  const safari = new FakeSafari({ "https://satu.example/2": { after: 3000 } })
  const { finish } = start(t, safari, sites, { size: 1 })
  let extractAt = 0
  const results = await finish(() => {
    if (!extractAt && safari.names().filter((n) => n === "extract").length === 2) extractAt = Date.now()
  })
  assert.deepEqual(results.map((r) => r.ok && r.text), ["Isi https://satu.example/1", "Isi https://satu.example/2"])
  assert.ok(extractAt >= (safari.tabs[0]?.openedAt ?? Infinity) + 3000)
})

test("halaman yang tertahan di interactive dibaca setelah 8 detik", async (t) => {
  const safari = new FakeSafari({ [siteAt(1).url]: { state: "interactive" }, [siteAt(2).url]: { state: "loading" } })
  const { finish } = start(t, safari, sitesTo(2), { size: 2 })
  let readAt = 0
  const results = await finish(() => { if (!readAt && safari.names().includes("extract")) readAt = Date.now() })
  assert.equal(results[0]?.ok, true)
  assert.ok(readAt - 1_000_000 >= 8000 && readAt - 1_000_000 < 10_000, `read after ${readAt - 1_000_000} ms`)
  assert.equal(failure(results[1]).reason, "timeout")
})

test("halaman tanpa teks ditunggu, dan tidak pernah menjadi berhasil", async (t) => {
  const page = (site: Site, text: string): SafariResult => ({ ok: true, url: site.url, title: "Judul", text })
  const safari = new FakeSafari({
    [siteAt(1).url]: { extract: (read) => page(siteAt(1), read < 3 ? " \n" : "Isi yang terlambat") },
    [siteAt(2).url]: { extract: () => page(siteAt(2), "") },
  })
  const { events, finish } = start(t, safari, sitesTo(2))
  const results = await finish()
  assert.equal(results[0]?.ok && results[0].text, "Isi yang terlambat")
  assert.equal(failure(results[1]).reason, "timeout")
  assert.match(failure(results[1]).detail, /belum menampilkan teks/)
  assertEventsMatch(events, results)
})

test("pengalihan ke host lain ditolak", async (t) => {
  const login = "https://login.example.net/masuk"
  const secret = { title: "Masuk", text: "Kata sandi" }
  const safari = new FakeSafari({
    [siteAt(1).url]: { lands: login },
    // Moves between the host check and the read: noticed by --expect-host, or only in the answer itself.
    [siteAt(2).url]: { extract: () => ({ ok: false, error: 'wrong tab: host is "login.example.net", expected "s2.example"' }) },
    [siteAt(3).url]: { extract: () => ({ ok: true, url: login, ...secret }) },
    [siteAt(4).url]: { lands: "https://www.s4.example/karier" },
  })
  const { events, finish } = start(t, safari, sitesTo(5))
  const results = await finish()
  for (const r of results.slice(0, 4)) {
    assert.equal(failure(r).reason, "redirected")
    assert.ok(!("text" in r) && !("title" in r))
  }
  assert.match(failure(results[0]).detail, /login\.example\.net/)
  assert.equal(results[4]?.ok, true)
  assert.ok(!safari.commands.some((c) => c[0] === "extract" && c.includes("login.example.net")))
  assert.ok(!JSON.stringify([results, events]).includes("Kata sandi"))
  assertEventsMatch(events, results)
})

test("halaman yang berpindah saat dibaca diperiksa ulang", async (t) => {
  const url = siteAt(1).url
  const safari = new FakeSafari({ [url]: { extract: (read) => read === 1
    ? { ok: false, error: "the page navigated away while the job was running; its result was lost" }
    : { ok: true, url, title: "Karier", text: "Lowongan" } } })
  const { events, finish } = start(t, safari, sitesTo(1))
  const results = await finish()
  assert.deepEqual(results, [{ site: siteAt(1), ok: true, url, title: "Karier", text: "Lowongan" }])
  assertEventsMatch(events, results)
})

test("host dibandingkan tanpa port, dan port diteruskan ke --expect-host", async (t) => {
  const site: Site = { id: "Lokal", url: "http://127.0.0.1:8123/1", allowedHosts: ["127.0.0.1"] }
  const safari = new FakeSafari()
  const results = await start(t, safari, [site]).finish()
  assert.equal(results[0]?.ok, true)
  assert.ok(safari.commands.some((c) => c[0] === "extract" && c.includes("127.0.0.1:8123")))
})

test("status 403 dan 429 menjadi blocked, halaman galat Safari menjadi error", async (t) => {
  const safari = new FakeSafari({
    [siteAt(1).url]: { status: 403 },
    [siteAt(2).url]: { status: 429 },
    [siteAt(3).url]: { error: "Safari can’t find the server “s3.example”." },
    [siteAt(4).url]: { status: 404 },
    [siteAt(5).url]: { status: null },
  })
  const { events, finish } = start(t, safari, sitesTo(5), { timeoutMs: 5000 })
  const results = await finish()
  assert.deepEqual(results.map((r) => (r.ok ? "ok" : r.reason)), ["blocked", "blocked", "error", "ok", "ok"])
  assert.match(failure(results[0]).detail, /403/)
  assert.match(failure(results[2]).detail, /can’t find the server/)
  assertEventsMatch(events, results)
})

test("jendela ditutup", async (t) => {
  const safari = new FakeSafari()
  const { events, finish } = start(t, safari, sitesTo(25), { size: 4 })
  const readDone = () => events.filter((e) => e.type === "finished" && e.stepId === "read" && e.outcome === "done").length
  let sentWhenClosed = 0
  const results = await finish(() => {
    if (!sentWhenClosed && readDone() >= 3) {
      safari.open = false
      sentWhenClosed = safari.commands.length
    }
  })
  assert.ok(results.filter((r) => r.ok).length >= 3)
  const rest = results.filter((r) => !r.ok)
  assert.ok(rest.length >= 18)
  for (const r of rest) {
    assert.equal(failure(r).reason, "window_closed")
    assert.match(failure(r).detail, /Safari window 7 not found/)
  }
  assert.ok(safari.commands.length <= sentWhenClosed + 3, "no more work is sent to a window that is gone")
  assertEventsMatch(events, results)
})

test("jendela ditutup saat tab baru dibuka tetap dikenali", async (t) => {
  // For a new tab the CLI only says "Can't get object.", so the pool has to ask what happened.
  const safari = new FakeSafari()
  safari.override = (args) => { if (args.includes("--new-tab")) safari.open = false; return undefined }
  const { events, finish } = start(t, safari, sitesTo(6), { size: 3 })
  const results = await finish()
  assert.ok(results.length === 6 && results.every((r) => !r.ok && r.reason === "window_closed"))
  assertEventsMatch(events, results)
})

test("Safari yang ditutup pengguna tidak dinyalakan lagi", async (t) => {
  // Quit before a new tab is opened, or while pages are being read.
  for (const moment of ["--new-tab", "js", "extract"]) {
    const safari = new FakeSafari()
    let sentWhenQuit = -1
    safari.override = (args) => {
      if (sentWhenQuit < 0 && args.includes(moment)) {
        safari.open = false
        sentWhenQuit = safari.commands.length
      }
      return sentWhenQuit < 0 ? undefined : GONE
    }
    const { events, finish } = start(t, safari, sitesTo(6), { size: 3 })
    const results = await finish()
    t.mock.timers.reset()
    assert.ok(results.every((r) => !r.ok && r.reason === "window_closed"), JSON.stringify(results))
    // Only a command without --window starts Safari, with a blank window.
    assert.ok(sentWhenQuit > 0 && safari.commands.slice(sentWhenQuit).every((c) => c.includes("--window")), moment)
    assert.deepEqual(leftover(events), [])
    assertEventsMatch(events, results)
  }
})

test("tab yang ditutup menghentikan semuanya karena nomor tab bergeser", async (t) => {
  const safari = new FakeSafari({ [siteAt(1).url]: { after: Infinity }, [siteAt(2).url]: { after: Infinity } })
  const { finish } = start(t, safari, sitesTo(4), { size: 2 })
  const results = await finish(() => { if (safari.tabs.length === 2) safari.tabs.length = 1 })
  assert.ok(results.every((r) => !r.ok && r.reason === "window_closed" && /tab 2 not found/.test(r.detail)))
  assert.deepEqual(safari.commands.at(-1), ["close", "--window", String(WINDOW)])
})

test("abort berhenti tanpa membuka situs baru", async (t) => {
  const safari = new FakeSafari()
  const { events, abort, finish } = start(t, safari, sitesTo(25), { size: 4 })
  let sent = -1
  const results = await finish(() => {
    if (sent < 0 && events.some((e) => e.type === "finished" && e.stepId === "read")) {
      abort.abort()
      sent = safari.commands.length
    }
  })
  assert.deepEqual(safari.commands.slice(sent), [["close", "--window", String(WINDOW)]])
  assert.equal(safari.open, false)
  assert.equal(results.length, 25)
  assert.ok(results.some((r) => r.ok))
  for (const r of results.filter((x) => !x.ok)) {
    assert.equal(failure(r).reason, "error")
    assert.match(failure(r).detail, /Dibatalkan/)
  }
  assertEventsMatch(events, results)
})

test("abort sebelum mulai tidak mengirim perintah apa pun", async () => {
  const safari = new FakeSafari()
  const events: ProgressEvent[] = []
  const results = await runPool(createClient(safari.exec), sitesTo(3), {
    size: 2, timeoutMs: 1000, signal: AbortSignal.abort(), onEvent: (e) => events.push(e),
  })
  assert.deepEqual(safari.commands, [])
  assert.ok(results.length === 3 && results.every((r) => !r.ok && r.reason === "error"))
  assertEventsMatch(events, results)
})

test("jendela yang sedang dibuat saat abort tetap ditutup", async (t) => {
  const safari = new FakeSafari()
  const { abort, finish } = start(t, safari, sitesTo(5))
  const results = await finish(() => { if (safari.names().at(-1) === "open") abort.abort() })
  assert.deepEqual(safari.names(), ["tabs", "open", "close"])
  assert.equal(safari.open, false)
  assert.ok(results.every((r) => !r.ok))
})

// "open --new-window" fails after `made` windows appeared; the answers of "close" can be replaced.
function failingOpen(made: UserWindow[], close: (id: string) => SafariResult = () => ({ ok: true })) {
  const safari = new FakeSafari()
  const url = siteAt(1).url
  // All of these were open before: a copy of the page with a lower and a higher id, and an empty window.
  safari.others = [{ windowId: 3, tabs: [{ url }] }, { windowId: 900, tabs: [{ url }] }, { windowId: 901, tabs: [{ url: "" }] }]
  safari.override = (args) => {
    if (args[0] === "open") {
      safari.others = [...made, ...safari.others]
      return { ok: false, error: "AppleEvent timed out. (-1712)", hint: "Safari may be showing a dialog" }
    }
    return args[0] === "close" ? close(args[2] ?? "") : undefined
  }
  return safari
}

test("jendela yang gagal dibuka sampai selesai ditutup bila hanya ada satu yang baru", async (t) => {
  const safari = failingOpen([{ windowId: 9, tabs: [{ url: siteAt(1).url }] }])
  const { events, finish } = start(t, safari, sitesTo(12), { size: 3 })
  const results = await finish()
  assert.deepEqual(safari.names(), ["tabs", "open", "tabs", "close"])
  assert.deepEqual(safari.closes(), ["9"])
  assert.deepEqual(leftover(events), [])
  for (const r of results) {
    assert.equal(failure(r).reason, "error")
    assert.match(failure(r).detail, /-1712.*Safari may be showing a dialog/)
  }
  assertEventsMatch(events, results)
})

test("jendela yang sudah ada sebelumnya tidak pernah ditutup", async (t) => {
  // The CLI would accept all of them: its list of owned ids can be stale.
  const safari = failingOpen([])
  const { finish } = start(t, safari, sitesTo(1))
  await finish()
  assert.deepEqual(safari.closes(), [])
})

for (const [name, made] of [
  ["lebih dari satu jendela baru", [{ windowId: 9, tabs: [{ url: siteAt(1).url }] }, { windowId: 10, tabs: [{ url: "" }] }]],
  ["jendela baru berisi hal lain", [{ windowId: 9, tabs: [{ url: "https://lain.example/" }] }]],
  ["jendela baru berisi dua tab", [{ windowId: 9, tabs: [{ url: "" }, { url: siteAt(1).url }] }]],
] as [string, UserWindow[]][]) {
  test(`${name}: dibiarkan dan dilaporkan`, async (t) => {
    const safari = failingOpen(made)
    const { events, finish } = start(t, safari, sitesTo(1))
    await finish()
    assert.deepEqual(safari.closes(), [])
    assert.equal(leftover(events).length, 1)
  })
}

test("tutup yang gagal samar padahal berhasil tidak berlanjut ke jendela lain", async (t) => {
  let closed = false
  const safari = failingOpen([{ windowId: 9, tabs: [{ url: siteAt(1).url }] }], () => {
    if (closed) return { ok: false, error: "Safari window 9 not found (closed?)" }
    closed = true
    return { ok: false, error: "Can't get object." }
  })
  const { events, finish } = start(t, safari, sitesTo(1))
  await finish()
  assert.deepEqual(new Set(safari.closes()), new Set(["9"]))
  assert.deepEqual(leftover(events), [])
})

test("daftar jendela yang gagal dibaca: tidak ada yang ditutup, sisa dilaporkan", async (t) => {
  for (const failAt of [1, 2]) {
    const safari = failingOpen([{ windowId: 9, tabs: [{ url: siteAt(1).url }] }])
    const inner = safari.override
    let lists = 0
    safari.override = (args) => (args[0] === "tabs" && ++lists === failAt ? { ok: false, error: "Can't get object." } : inner(args))
    const { events, finish } = start(t, safari, sitesTo(1))
    await finish()
    t.mock.timers.reset()
    assert.deepEqual(safari.closes(), [])
    assert.equal(leftover(events).length, 1)
  }
})

test("CLI tidak yakin jendela mana miliknya: tidak menutup apa pun, sisa dilaporkan", async (t) => {
  const safari = new FakeSafari()
  safari.override = (args) => {
    if (args[0] !== "open") return undefined
    safari.others = [{ windowId: 9, tabs: [{ url: "" }] }, ...safari.others]
    return { ok: false, error: "cannot tell which new window is ours; none was used" }
  }
  const { events, finish } = start(t, safari, sitesTo(2))
  const results = await finish()
  assert.deepEqual(safari.closes(), [])
  assert.equal(leftover(events).length, 1)
  assert.ok(results.every((r) => !r.ok && r.reason === "error"))
  assertEventsMatch(events, results)
})

// Two sites on one host: only the tab numbers tell them apart.
const twins = [1, 2, 3].map((n): Site => ({ id: `Kembar ${n}`, url: `https://satu.example/${n}`, allowedHosts: ["satu.example"] }))
const assertOwnText = (results: SiteResult[]) => {
  for (const r of results) if (r.ok) assert.deepEqual([r.url, r.text], [r.site.url, `Isi ${r.site.url}`])
}

test("tab yang ditutup pengguna tidak membuat isi situs lain terbaca", async (t) => {
  // Closed before the first look at site 1, or while its text is being read.
  for (const moment of ["js", "extract"]) {
    const safari = new FakeSafari()
    let closed = false
    safari.override = (args) => {
      if (!closed && safari.tabs.length === 2 && args[0] === moment) {
        closed = true
        safari.tabs.splice(0, 1)
      }
      return undefined
    }
    const { events, finish } = start(t, safari, twins.slice(0, 2), { size: 2 })
    const results = await finish()
    t.mock.timers.reset()
    assertOwnText(results)
    assert.ok(closed && results.every((r) => !r.ok && r.reason === "window_closed"), JSON.stringify(results))
    assertEventsMatch(events, results)
  }
})

test("tab tidak dipakai ulang setelah jumlah tab berubah", async (t) => {
  const safari = new FakeSafari()
  const { finish } = start(t, safari, twins, { size: 1 })
  // The user adds a tab of their own right after the first site has been verified.
  let verified = 0
  safari.override = (args) => {
    if (args[0] === "tabs" && safari.open && ++verified === 2) safari.tabs.unshift({ url: "https://milik-pengguna.example/", openedAt: 0, reads: 0 })
    return undefined
  }
  const results = await finish()
  assert.equal(results[0]?.ok, true)
  assert.ok(results.slice(1).every((r) => !r.ok && r.reason === "window_closed" && /2.*1/.test(r.detail)))
  assert.equal(safari.commands.filter((c) => c[0] === "open").length, 1)
  assert.equal(safari.tabs[0]?.url, "https://milik-pengguna.example/")
})

test("tab yang bertukar tempat dikenali dari tandanya", async (t) => {
  const safari = new FakeSafari(Object.fromEntries(twins.map((s) => [s.url, { state: "loading" }])))
  const { finish } = start(t, safari, twins.slice(0, 2), { size: 2 })
  let swapped = false
  const results = await finish(() => {
    if (!swapped && safari.tabs.length === 2 && safari.tabs.every((tab) => tab.mark)) {
      swapped = true
      safari.tabs.reverse()
      safari.pages = {}
    }
  })
  assert.ok(swapped && results.every((r) => !r.ok && r.reason === "window_closed"), JSON.stringify(results))
})

test("daftar tab yang gagal sesaat diulang, yang terus gagal tidak pernah menjadi ok", async (t) => {
  for (const failures of [1, Infinity]) {
    const safari = new FakeSafari()
    let failed = 0
    safari.override = (args) => (args[0] === "tabs" && safari.open && failed < failures
      ? (failed++, { ok: false, error: "Can't get object." }) : undefined)
    const { events, finish } = start(t, safari, sitesTo(2), { size: 1 })
    const results = await finish()
    t.mock.timers.reset()
    assert.deepEqual(results.map((r) => r.ok), failures === 1 ? [true, true] : [false, false])
    assertEventsMatch(events, results)
  }
})

test("tab yang gagal dibuka tidak dicoba lagi, situs lain tetap jalan", async (t) => {
  const safari = new FakeSafari()
  safari.override = (args) => (args.includes("--new-tab") ? { ok: false, error: "AppleEvent handler failed." } : undefined)
  const { events, finish } = start(t, safari, sitesTo(5), { size: 2 })
  const results = await finish()
  assert.deepEqual(results.map((r) => r.ok), [true, false, true, true, true])
  assert.match(failure(results[1]).detail, /AppleEvent handler failed/)
  assert.equal(safari.commands.filter((c) => c.includes("--new-tab")).length, 1)
  assertEventsMatch(events, results)
})

// The CLI adds the tab first, so "open --new-tab" can fail with the tab already there.
function failingNewTab(change: (tabs: Tab[], url: string) => void, failOn = 1) {
  const safari = new FakeSafari()
  let opens = 0
  safari.override = (args) => {
    if (!args.includes("--new-tab") || ++opens !== failOn) return undefined
    change(safari.tabs, args[1] ?? "")
    return { ok: false, error: "AppleEvent timed out. (-1712)" }
  }
  return safari
}
const addTab = (tabs: Tab[], url: string) => { tabs.push({ url, openedAt: Date.now(), reads: 0 }) }

test("tab yang sempat dibuat lalu gagal hanya menggagalkan situsnya sendiri", async (t) => {
  const safari = failingNewTab(addTab)
  const { events, finish } = start(t, safari, sitesTo(5), { size: 3 })
  const results = await finish()
  assert.deepEqual(results.map((r) => (r.ok ? "ok" : r.reason)), ["ok", "error", "ok", "ok", "ok"])
  assert.match(failure(results[1]).detail, /-1712/)
  assertOwnText(results)
  assertEventsMatch(events, results)
  // Listed again before anything else could run, and only once.
  const failed = safari.commands.findIndex((c) => c.includes("--new-tab"))
  assert.deepEqual(safari.commands[failed + 1], ["tabs"])
  assert.notDeepEqual(safari.commands[failed + 2], ["tabs"])
  // The tab that did open needs no listing.
  assert.notEqual(safari.commands[safari.commands.findLastIndex((c) => c.includes("--new-tab")) + 1]?.[0], "tabs")
})

test("tab kosong di ujung yang tersisa dari tab gagal tidak menghentikan yang lain", async (t) => {
  for (const url of ["", "about:blank", "favorites://"]) {
    const { finish } = start(t, failingNewTab((tabs) => addTab(tabs, url)), sitesTo(5), { size: 3 })
    const results = await finish()
    t.mock.timers.reset()
    assert.deepEqual(results.map((r) => (r.ok ? "ok" : r.reason)), ["ok", "error", "ok", "ok", "ok"])
  }
})

// Makes the listings that follow a failed --new-tab fail, `times` in a row.
function failingLists(safari: FakeSafari, times: number, answer: SafariResult = { ok: false, error: "AppleEvent timed out. (-1712)" }) {
  const inner = safari.override
  let failed = 0
  safari.override = (args) => (args[0] === "tabs" && !args.includes("--window") && safari.open && failed++ < times ? answer : inner(args))
}

test("daftar tab setelah tab gagal diulang seketika, lalu semuanya berhenti bila tetap tidak terbaca", async (t) => {
  // The CLI answers with no tabs, or without the window, when it could not read them.
  const unreadable: SafariResult[] = [
    { ok: false, error: "AppleEvent timed out. (-1712)" },
    { ok: true, windows: [{ windowId: WINDOW, tabs: [] }] },
    { ok: true, windows: [] },
  ]
  for (const answer of unreadable) {
    for (const times of [2, Infinity]) {
      const safari = failingNewTab(addTab)
      failingLists(safari, times, answer)
      const { events, finish } = start(t, safari, sitesTo(4), { size: 2 })
      const results = await finish()
      t.mock.timers.reset()
      const failed = safari.commands.findIndex((c) => c.includes("--new-tab"))
      assert.deepEqual(safari.commands.slice(failed + 1, failed + 4), [["tabs"], ["tabs"], ["tabs"]])
      if (times === 2) assert.deepEqual(results.map((r) => (r.ok ? "ok" : r.reason)), ["ok", "error", "ok", "ok"])
      else {
        assert.ok(results.every((r) => !r.ok && r.reason === "window_closed"), JSON.stringify(results))
        assert.ok(!safari.names().includes("extract"))
        assert.equal(safari.open, false)
      }
      assertEventsMatch(events, results)
    }
  }
})

test("tab pengguna yang menggeser tab kita tidak dikira tab yang gagal", async (t) => {
  const addUserTab = (tabs: Tab[]) => { tabs.splice(1, 0, { url: "https://satu.example/pengguna", openedAt: Date.now(), reads: 0 }) }
  // It appears while the third tab fails to open, or later, when the listings after that failure failed too.
  for (const later of [false, true]) {
    const safari = failingNewTab(later ? () => {} : addUserTab, 2)
    if (later) {
      failingLists(safari, Infinity)
      const inner = safari.override
      let added = false
      safari.override = (args) => {
        if (!added && args[0] === "js") {
          added = true
          addUserTab(safari.tabs)
        }
        return inner(args)
      }
    }
    const { events, finish } = start(t, safari, twins, { size: 3 })
    const results = await finish()
    t.mock.timers.reset()
    assertOwnText(results)
    assert.ok(results.every((r) => !r.ok && r.reason === "window_closed"), JSON.stringify(results))
    assertEventsMatch(events, results)
  }
})

test("setelah tab gagal dibuka, jumlah lain daripada tetap atau tambah satu menghentikan semuanya", async (t) => {
  const changes = [
    (tabs: Tab[], url: string) => { addTab(tabs, url); addTab(tabs, "https://milik-pengguna.example/") },
    (tabs: Tab[]) => { tabs.splice(0, 1) },
  ]
  for (const change of changes) {
    const safari = failingNewTab(change, 2)
    const { events, finish } = start(t, safari, sitesTo(5), { size: 3 })
    const results = await finish()
    t.mock.timers.reset()
    assert.ok(results.every((r) => !r.ok && r.reason === "window_closed" && /Jumlah tab/.test(r.detail)), JSON.stringify(results))
    assertEventsMatch(events, results)
  }
})

test("izin JavaScript yang mati menghentikan semua situs dengan sebabnya", async (t) => {
  const safari = new FakeSafari()
  safari.override = (args) => (args[0] === "js"
    ? { ok: false, error: "You must enable 'Allow JavaScript from Apple Events'", hint: "Develop menu" } : undefined)
  const results = await start(t, safari, sitesTo(20), { size: 2 }).finish()
  assert.ok(results.every((r) => !r.ok && r.reason === "error" && /Allow JavaScript.*Develop menu/.test(r.detail)))
  assert.equal(safari.open, false)
  assert.ok(safari.commands.length < 10)
})

test("jendela yang tidak bisa ditutup dilaporkan", async (t) => {
  const safari = new FakeSafari()
  safari.override = (args) => (args[0] === "close" ? { ok: false, error: "AppleEvent timed out." } : undefined)
  const { events, finish } = start(t, safari, sitesTo(1))
  const results = await finish()
  assert.equal(results[0]?.ok, true)
  const last = events.at(-1)
  assert.ok(last?.type === "finished" && last.runId === "window" && last.outcome === "failed")
  assert.match(last.detail, /AppleEvent timed out/)
})

test("onEvent yang melempar tetap menutup jendela dan galatnya sampai ke pemanggil", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
  const safari = new FakeSafari()
  const running = runPool(createClient(safari.exec), sitesTo(4), {
    size: 2, timeoutMs: 1000, signal: new AbortController().signal,
    onEvent: (e) => { if (e.type === "started") throw new Error("layar rusak") },
  })
  let error: unknown
  running.catch((e: unknown) => { error = e })
  for (let i = 0; i < 1000 && !error; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    t.mock.timers.tick(10)
  }
  assert.match(String(error), /layar rusak/)
  assert.equal(safari.open, false)
})

test("hanya jendela alat yang diperiksa: dua kali per tab yang dipakai ulang, tanpa daftar lengkap", async (t) => {
  const safari = new FakeSafari()
  const results = await start(t, safari, sitesTo(3), { size: 1 }).finish()
  assert.ok(results.every((r) => r.ok))
  const lists = safari.commands.filter((c) => c[0] === "tabs")
  const own = ["tabs", "--window", String(WINDOW)]
  assert.deepEqual(lists, [["tabs"], own, own, own, own, own])
  // Every reuse follows its own check with nothing in between.
  for (const [i, c] of safari.commands.entries()) if (c[0] === "open" && c.includes("--tab")) assert.deepEqual(safari.commands[i - 1], own)
})

test("pengalihan dan penolakan dari tab yang bergeser tidak dicatat untuk situs yang salah", async (t) => {
  for (const page of [{ status: 403 }, { lands: "https://login.example.net/" }, { error: "gagal" }]) {
    const safari = new FakeSafari({ [siteAt(1).url]: { after: Infinity }, [siteAt(2).url]: page })
    let closed = false
    safari.override = (args) => {
      if (!closed && safari.tabs.length === 2 && args[0] === "js") {
        closed = true
        safari.tabs.splice(0, 1)
      }
      return undefined
    }
    const results = await start(t, safari, sitesTo(2), { size: 2 }).finish()
    t.mock.timers.reset()
    assert.deepEqual(results.map((r) => !r.ok && r.reason), ["window_closed", "window_closed"])
  }
})

test("onEvent yang melempar pada intent pertama tidak menggantung", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 })
  const safari = new FakeSafari()
  let calls = 0
  const running = runPool(createClient(safari.exec), sitesTo(4), {
    size: 2, timeoutMs: 1000, signal: new AbortController().signal,
    onEvent: () => { if (++calls === 1) throw new Error("layar rusak") },
  })
  let error: unknown
  running.catch((e: unknown) => { error = e })
  for (let i = 0; i < 1000 && !error; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    t.mock.timers.tick(10)
  }
  assert.match(String(error), /layar rusak/)
  assert.deepEqual(safari.closes(), [])
})
