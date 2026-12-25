import assert from "node:assert/strict"
import { after, before, beforeEach, test } from "node:test"
import type { ProgressEvent } from "../src/progress/model.ts"
import { createClient } from "../src/safari/client.ts"
import type { SafariResult } from "../src/safari/client.ts"
import { runPool } from "../src/safari/pool.ts"
import type { Site, SiteResult } from "../src/safari/pool.ts"
import { PAGES, pageText, startServer } from "./server.ts"
import type { TestServer } from "./server.ts"
import { assertSafariReady, createWatch, exec } from "./windows.ts"

let server: TestServer
const watch = createWatch()
const { opened } = watch
const assertOnlyOwnWindowsChanged = () => watch.assertOnlyOwnWindowsChanged(server.port)

before(async () => {
  await assertSafariReady()
  server = await startServer()
})
beforeEach(watch.start)
after(() => server?.close())

const site = (id: string, path: string): Site => ({ id, url: server.origin + path, allowedHosts: ["127.0.0.1"] })
const outcome = (r: SiteResult | undefined) => (r?.ok ? "ok" : `${r?.reason}: ${r?.detail}`)

// The signal is the test's own: a test that times out must also stop its pool and close its window.
function run(sites: Site[], signal: AbortSignal, onEvent: (e: ProgressEvent) => void = () => {}) {
  return runPool(createClient(watch.exec), sites, { size: 10, timeoutMs: 30_000, signal, onEvent })
}

for (const round of ["1", "2", "3"]) {
  test(`22 situs dalam 10 tab, putaran ${round}`, { timeout: 300_000 }, async (t) => {
    const pages = Array.from({ length: PAGES }, (_, i) => site(`Halaman ${i + 1}`, `/page/${i + 1}?round=${round}`))
    const sites = [...pages.slice(0, 5), site("Ditolak", "/forbidden"), site("Diam", "/never"), ...pages.slice(5)]
    const startedAt = Date.now()
    const results = await run(sites, t.signal)
    t.diagnostic(`putaran ${round}: ${((Date.now() - startedAt) / 1000).toFixed(1)} detik`)

    assert.deepEqual(results.map((r) => r.site), sites)
    for (const r of results) {
      if (r.site.id === "Ditolak") assert.match(outcome(r), /^blocked: .*403/)
      else if (r.site.id === "Diam") assert.match(outcome(r), /^timeout: /)
      else {
        const page = Number(r.site.id.replace("Halaman ", ""))
        assert.ok(r.ok, `${r.site.id}: ${outcome(r)}`)
        assert.deepEqual([r.url, r.title, r.text], [r.site.url, r.site.id, pageText(page, round)])
      }
    }
    await assertOnlyOwnWindowsChanged()
  })
}

test("pengalihan dan halaman galat Safari tidak menjadi hasil", { timeout: 120_000 }, async (t) => {
  const closedPort = await startServer()
  await closedPort.close()
  const results = await run([
    site("Dialihkan", "/redirect"),
    { id: "Mati", url: `${closedPort.origin}/page/1`, allowedHosts: ["127.0.0.1"] },
    site("Halaman 1", "/page/1?round=a"),
  ], t.signal)
  assert.match(outcome(results[0]), /^redirected: .*localhost/)
  assert.match(outcome(results[1]), /^error: Safari tidak bisa membuka halaman/)
  assert.equal(outcome(results[2]), "ok")
  assert.ok(!JSON.stringify(results).includes("Silakan masuk"))
  await assertOnlyOwnWindowsChanged()
})

test("jendela yang ditutup di tengah jalan tidak menggantung", { timeout: 120_000 }, async (t) => {
  const sites = Array.from({ length: PAGES }, (_, i) => site(`Halaman ${i + 1}`, `/page/${i + 1}?round=b`))
  let closing: Promise<SafariResult> | undefined
  const results = await run(sites, t.signal, (e) => {
    if (closing || e.type !== "finished" || e.stepId !== "read") return
    // Outside the pool's queue, as a user would do it.
    closing = exec(["close", "--window", [...opened].at(-1) ?? "none"])
  })
  assert.deepEqual(await closing?.then((r) => r.ok), true)
  assert.equal(results[0] && results.length, PAGES)
  assert.ok(results.some((r) => r.ok))
  assert.ok(results.filter((r) => !r.ok).length > 0)
  for (const r of results) if (!r.ok) assert.equal(r.reason, "window_closed", outcome(r))
  await assertOnlyOwnWindowsChanged()
})

test("abort saat jendela sedang dibuka tetap menutup jendela itu", { timeout: 60_000 }, async (t) => {
  const abort = new AbortController()
  watch.onWindowOpening = () => { setTimeout(() => abort.abort(), 300) }
  t.after(() => { watch.onWindowOpening = () => {} })
  const running = run([site("Halaman 1", "/page/1?round=c")], AbortSignal.any([t.signal, abort.signal]))
  const windows = opened.size
  assert.match(outcome((await running)[0]), /^error: Dibatalkan/)
  assert.equal(opened.size, windows + 1)
  await assertOnlyOwnWindowsChanged()
})
