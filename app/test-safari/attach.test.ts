import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, beforeEach, test } from "node:test"
import type { TestContext } from "node:test"
import type { SafariResult } from "../src/safari/client.ts"
import { startServer } from "./server.ts"
import type { TestServer } from "./server.ts"
import { assertSafariReady, createWatch } from "./windows.ts"

const PDF = "application/pdf"
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
const LIMIT = 10 * 1024 * 1024

let server: TestServer
let folder: string
const watch = createWatch()

before(async () => {
  await assertSafariReady()
  server = await startServer()
  folder = mkdtempSync(join(tmpdir(), "wfa-attach-"))
})
beforeEach(watch.start)
after(async () => {
  if (folder) rmSync(folder, { recursive: true })
  await server?.close()
})

function makeFile(name: string, size: number) {
  const bytes = randomBytes(size)
  const path = join(folder, name)
  writeFileSync(path, bytes)
  return { path, sha256: createHash("sha256").update(bytes).digest("hex") }
}

const failure = (r: SafariResult) => (r.ok ? "ok" : r.error)

interface Form {
  attach(selector: string, file: string, host?: string): Promise<SafariResult>
  /** Files per input, the events so far, and what a command left behind on the page. */
  state(): Promise<{ host: string; files: Record<string, string[]>; events: string; left: string[] }>
  submit(): Promise<void>
}
const NOTHING = { files: {}, events: "", left: [] }

/** Opens the form in a window of its own, and closes that window whatever happens. */
async function withForm(t: TestContext, query: string, work: (form: Form) => Promise<void>) {
  const run = (...args: string[]) => watch.exec(args, t.signal)
  const opened = await run("open", `${server.origin}/form${query}`, "--new-window")
  assert.ok(opened.ok, failure(opened))
  const target = ["--window", String(opened.windowId), "--tab", "1"]
  try {
    await work({
      attach: (selector, file, host = `127.0.0.1:${server.port}`) =>
        run("attach", "--selector", selector, "--file", file, ...target, "--expect-host", host),
      async state() {
        const r = await run("js", ...target, "--code", `
          const files = {}
          for (const el of document.querySelectorAll("input[type=file]")) if (el.files.length) files[el.id] = Array.from(el.files, (f) => f.name)
          return { host: location.host, files, events: document.querySelector("#events").value.trim(), left: Object.keys(window).filter((k) => k.startsWith("__mbc_attach")) }`)
        assert.ok(r.ok, failure(r))
        return r.value as Awaited<ReturnType<Form["state"]>>
      },
      async submit() {
        const r = await run("click", "--selector", "#send", "--wait-nav", ...target)
        assert.ok(r.ok, failure(r))
      },
    })
  } finally {
    // Not with the test's signal: the window must also close after a timeout.
    await watch.exec(["close", "--window", String(opened.windowId)])
  }
  await watch.assertOnlyOwnWindowsChanged(server.port)
}

for (const { label, disk, name, type, size } of [
  { label: "300 KB", disk: "CV Zoë Ünal.pdf".normalize("NFD"), name: "CV Zoë Ünal.pdf".normalize("NFC"), type: PDF, size: 300 * 1024 },
  { label: "tepat 10 MB", disk: "CV Zoë.DOCX", name: "CV Zoë.DOCX", type: DOCX, size: LIMIT },
  { label: "1 byte", disk: "satu.Pdf", name: "satu.Pdf", type: PDF, size: 1 },
]) {
  test(`byte dan nama file sampai utuh: ${label}`, { timeout: 120_000 }, async (t) => {
    const { path, sha256 } = makeFile(disk, size)
    await withForm(t, "", async (form) => {
      const startedAt = Date.now()
      const result = await form.attach("#cv", path)
      t.diagnostic(`attach ${label}: ${((Date.now() - startedAt) / 1000).toFixed(2)} detik`)
      assert.deepEqual(result, { ok: true, name, size, type })
      const { files, events, left } = await form.state()
      assert.deepEqual({ files, events, left }, { files: { cv: [name] }, events: "input:cv change:cv", left: [] })
      const before = server.submissions.length
      await form.submit()
      assert.deepEqual(server.submissions.slice(before), [{ files: [{ name, type, size, sha256 }], events: "input:cv change:cv" }])
    })
  })
}

test("file kosong, terlalu besar, salah jenis, atau bukan file ditolak", { timeout: 120_000 }, async (t) => {
  mkdirSync(join(folder, "folder.pdf"))
  await withForm(t, "", async (form) => {
    for (const [path, error] of [
      [makeFile("kosong.pdf", 0).path, /empty/],
      [makeFile("besar.pdf", LIMIT + 1).path, /10 MB/],
      [makeFile("program.exe", 10).path, /\.pdf or \.docx/],
      [join(folder, "tidak-ada.pdf"), /not found/],
      [join(folder, "folder.pdf"), /not a regular file/],
    ] as const) assert.match(failure(await form.attach("#cv", path)), error)
    const { files, events, left } = await form.state()
    assert.deepEqual({ files, events, left }, NOTHING)
  })
})

test("selector atau accept yang tidak cocok ditolak", { timeout: 120_000 }, async (t) => {
  const { path } = makeFile("cv.pdf", 100)
  const docx = makeFile("cv.docx", 100).path
  await withForm(t, "", async (form) => {
    for (const [selector, file, error] of [
      ["#text", path, /not an <input type="file">/],
      ["#tidak-ada", path, /matched 0 elements/],
      ["#cv, #many", path, /matched 2 elements/],
      ["#disabled", path, /disabled/],
      ["#in-disabled", path, /disabled/],
      ["#only-docx", path, /accepts only/],
      ["#only-pdf", docx, /accepts only/],
      ["#[", path, /page error/],
    ] as const) assert.match(failure(await form.attach(selector, file)), error, selector)
    const { files, events, left } = await form.state()
    assert.deepEqual({ files, events, left }, NOTHING)

    for (const [selector, file] of [["#only-pdf", path], ["#only-docx", docx], ["#any-application", path]] as const) {
      assert.equal(failure(await form.attach(selector, file)), "ok", selector)
    }
  })
})

test("file lama diganti, bukan ditambah", { timeout: 120_000 }, async (t) => {
  await withForm(t, "", async (form) => {
    assert.equal(failure(await form.attach("#many", makeFile("lama.pdf", 100).path)), "ok")
    assert.equal(failure(await form.attach("#many", makeFile("baru.pdf", 100).path)), "ok")
    assert.deepEqual((await form.state()).files, { many: ["baru.pdf"] })
  })
})

test("halaman yang mengosongkan input menghasilkan ok false", { timeout: 120_000 }, async (t) => {
  await withForm(t, "?clear", async (form) => {
    assert.match(failure(await form.attach("#cv", makeFile("cv.pdf", 100).path)), /does not hold the file/)
    const { files, left } = await form.state()
    assert.deepEqual({ files, left }, { files: {}, left: [] })
  })
})

test("host yang salah ditolak, juga saat halaman pindah di tengah pengiriman", { timeout: 120_000 }, async (t) => {
  const { path } = makeFile("cv.pdf", LIMIT)
  const other = `localhost:${server.port}`
  await withForm(t, `?leave=${encodeURIComponent(`http://${other}`)}`, async (form) => {
    assert.match(failure(await form.attach("#cv", path, other)), /wrong tab/)
    const before = await form.state()
    assert.deepEqual(before, { host: `127.0.0.1:${server.port}`, ...NOTHING })

    assert.match(failure(await form.attach("#cv", path)), /changed while the file was being sent/)
    assert.deepEqual(await form.state(), { host: other, ...NOTHING })
  })
})
