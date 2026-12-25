import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { createTestApp } from "tui"
import { createDemo } from "../src/demo.ts"
import type { RunRecord } from "../src/demo.ts"
import { readSites, resultsFileFor, writeResults } from "../src/main.ts"
import { NOT_STARTED } from "../src/safari/client.ts"
import type { SafariClient, SafariResult } from "../src/safari/client.ts"
import type { Site } from "../src/safari/pool.ts"

const READY: SafariResult = { ok: true, ready: true }
const CLOSE_FAILS: SafariResult = { ok: false, error: "Safari sibuk" }
const siteAt = (n: number): Site => ({ id: `Contoh ${n}`, url: `https://s${n}.example/karier`, allowedHosts: [`s${n}.example`] })
const sitesTo = (count: number) => Array.from({ length: count }, (_, i) => siteAt(i + 1))
const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

async function until(what: string, check: () => boolean) {
  const deadline = Date.now() + 5000
  while (!check()) {
    assert.ok(Date.now() < deadline, `tidak terjadi: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// Answers like the CLI for one window. `answer` can replace any answer, or hold it back.
class FakeClient implements SafariClient {
  calls: string[][] = []
  signals: (AbortSignal | undefined)[] = []
  tabs: string[] = []
  answer: (args: string[], signal?: AbortSignal) => SafariResult | Promise<SafariResult> | undefined = () => undefined

  async call(args: string[], signal?: AbortSignal): Promise<SafariResult> {
    if (signal?.aborted) return { ok: false, error: NOT_STARTED }
    this.calls.push(args)
    this.signals.push(signal)
    return (await this.answer(args, signal)) ?? this.usual(args)
  }

  usual(args: string[]): SafariResult {
    const flag = (name: string) => args[args.indexOf(`--${name}`) + 1] ?? ""
    const url = this.tabs[Number(flag("tab")) - 1] ?? ""
    switch (args[0]) {
      case "setup": return READY
      case "tabs": return args.includes("--window") ? { ok: true, tabCount: this.tabs.length } : { ok: true, windows: [] }
      case "open": {
        if (args.includes("--new-window")) this.tabs = []
        const tab = args.includes("--tab") ? Number(flag("tab")) : this.tabs.length + 1
        this.tabs[tab - 1] = args[1] ?? ""
        return { ok: true, windowId: 7, tab }
      }
      case "js": return { ok: true, value: { state: "complete", href: url, origin: Date.now() + 1000, old: false, status: 200 } }
      case "extract": return { ok: true, url, title: "Judul", text: "Isi halaman" }
      default: return { ok: true }
    }
  }

  count = (name: string) => this.calls.filter((c) => c[0] === name).length
}

const untilAborted = (signal?: AbortSignal) => new Promise<SafariResult>((resolve) =>
  signal?.addEventListener("abort", () => resolve({ ok: false, error: "dibatalkan" }), { once: true }))

function start(sites = sitesTo(12), save: (record: RunRecord) => Promise<void> = async () => {}) {
  const client = new FakeClient()
  const saved: RunRecord[] = []
  const farewells: string[][] = []
  const demo = createDemo({
    sites, client, savedAs: "daftar.hasil.json",
    save: async (record) => { saved.push(record); await save(record) },
    onChange: () => app.frame.redraw(),
    onQuit: (lines) => farewells.push(lines),
  })
  const app = createTestApp({ columns: 80, rows: 24, view: demo.view, keys: demo.keys })
  // Long messages are wrapped, so they are looked for without the line breaks.
  const shown = () => app.screen().map((l) => l.trim()).join(" ")
  const sees = (part: string) => shown().includes(part)
  const linesWith = (part: string) => app.screen().filter((l) => l.includes(part))
  return { app, client, demo, saved, farewells, shown, sees, linesWith }
}

test("layar awal menampilkan situs dan tombol yang tersedia", () => {
  const { sees, linesWith } = start()
  assert.equal(linesWith("Belum dibaca").length, 12)
  for (const part of ["1 Situs", "2 Pengumpulan", "s mulai", "q keluar"]) assert.ok(sees(part), part)
  assert.ok(!sees("esc hentikan"))
})

test("s langsung menampilkan 10 baris Memulai", async () => {
  const { app, client, linesWith, sees } = start()
  client.answer = () => new Promise(() => {})
  app.press("s")
  assert.equal(linesWith("Memulai").length, 10)
  assert.ok(sees("0 dari 12 situs"))
  assert.ok(!sees("Selesai"))
  assert.ok(sees("esc hentikan"))
  await turn()
  assert.deepEqual(client.calls, [["setup"]])
})

test("s kedua selama pemeriksaan atau proses tidak melakukan apa pun", async () => {
  const { app, client } = start()
  const setup = Promise.withResolvers<SafariResult>()
  client.answer = (args, signal) => (args[0] === "setup" ? setup.promise : args[0] === "js" ? untilAborted(signal) : undefined)
  app.press("s")
  app.press("s")
  setup.resolve(READY)
  await until("situs dibuka", () => client.count("js") > 0)
  app.press("s")
  await turn()
  assert.equal(client.count("setup"), 1)
  app.press("escape")
})

test("esc menghentikan proses dan tombol tetap jalan", async () => {
  const { app, client, sees, saved } = start()
  let running: AbortSignal | undefined
  client.answer = (args, signal) => {
    if (args[0] !== "js") return undefined
    running = signal
    return untilAborted(signal)
  }
  app.press("s")
  await until("halaman diperiksa", () => running !== undefined)
  app.press("1")
  assert.ok(sees("Belum dibaca"))
  app.press("2")
  assert.ok(sees("0 dari 12 situs"))

  app.press("escape")
  assert.equal(running?.aborted, true)
  assert.ok(sees("Menghentikan"))
  app.press("1")
  assert.ok(sees("Belum dibaca"))
  await until("proses berakhir", () => saved.length === 1)
  assert.equal(client.count("close"), 1)
  await until("s tersedia lagi", () => sees("s mulai"))
  assert.ok(sees("Dihentikan"))

  client.answer = () => undefined
  app.press("s")
  await until("proses kedua selesai", () => saved.length === 2)
  assert.ok(saved[1]?.results.every((r) => r.ok))
})

test("setup Safari yang belum siap mengembalikan tampilan", async () => {
  const { app, client, sees, linesWith, saved } = start()
  const setup = Promise.withResolvers<SafariResult>()
  client.answer = () => setup.promise
  const before = app.screen().slice(0, 16)
  app.press("s")
  assert.equal(linesWith("Memulai").length, 10)
  setup.resolve({ ok: false, error: "Safari menolak", hint: "Izinkan aplikasi ini di Pengaturan Sistem" })
  await until("alasan terlihat", () => sees("Izinkan aplikasi ini di Pengaturan Sistem"))
  assert.deepEqual(app.screen().slice(0, 16), before)
  assert.equal(client.count("open"), 0)
  assert.equal(saved.length, 0)
  app.press("2")
  assert.ok(sees("Izinkan aplikasi ini di Pengaturan Sistem"))
  assert.equal(linesWith("Memulai").length, 0)
})

test("penolakan setelah satu proses selesai mengembalikan hasil proses itu", async () => {
  const { app, client, saved, linesWith, sees } = start(sitesTo(3))
  app.press("s")
  await until("proses selesai", () => saved.length === 1 && sees("s mulai"))
  assert.equal(linesWith("Selesai").filter((l) => l.includes("Baca")).length, 3)
  client.answer = () => ({ ok: false, error: "Safari menolak" })
  app.press("s")
  assert.equal(linesWith("Memulai").length, 3)
  await until("alasan terlihat", () => sees("Safari menolak"))
  assert.equal(linesWith("Selesai").filter((l) => l.includes("Baca")).length, 3)
  assert.ok(sees("3 dari 3 situs"))
})

for (const [name, statuses, reason] of [
  ["izin Automation", ["todo", "todo"], "Automation"],
  ["JavaScript dari Apple Events", ["done", "todo"], "Allow JavaScript from Apple Events"],
  ["tab depan bukan halaman web", ["done", "unknown"], "halaman https"],
] as const) {
  test(`setup yang belum siap menjelaskan yang kurang: ${name}`, async () => {
    const { app, client, sees } = start()
    client.answer = () => ({ ok: true, ready: false, steps: statuses.map((status, i) => ({ step: i + 1, status })) })
    app.press("s")
    await until("alasan terlihat", () => sees(reason))
    assert.equal(client.count("open"), 0)
  })
}

test("esc selama pemeriksaan Safari: tidak ada jendela yang dibuka sesudahnya", async () => {
  const { app, client, sees, saved } = start()
  const setup = Promise.withResolvers<SafariResult>()
  client.answer = () => setup.promise
  app.press("s")
  await turn()
  app.press("escape")
  assert.equal(client.signals[0]?.aborted, true)
  setup.resolve(READY)
  await until("berhenti", () => sees("Dihentikan sebelum Safari dibuka"))
  assert.equal(client.count("open"), 0)
  assert.equal(saved.length, 0)
  assert.ok(sees("s mulai"))
})

test("jumlah menghitung situs, bukan tab, dan alasan gagal terlihat di layar Situs", async () => {
  const { app, client, saved, sees, linesWith } = start()
  client.answer = (args) => {
    const url = client.tabs[Number(args[args.indexOf("--tab") + 1]) - 1]
    return args[0] === "js" && url === siteAt(3).url
      ? { ok: true, value: { state: "complete", href: url, origin: Date.now() + 1000, old: false, status: 403 } } : undefined
  }
  app.press("s")
  await until("proses selesai", () => saved.length === 1 && sees("s mulai"))
  assert.ok(sees("12 dari 12 situs"))
  assert.ok(sees("1 gagal"))
  assert.ok(!sees("lowongan"))
  assert.ok(sees("daftar.hasil.json"))
  assert.equal(saved[0]?.results.length, 12)
  app.press("1")
  assert.equal(linesWith("Selesai").filter((l) => l.includes("11 karakter")).length, 11)
  app.press("down")
  app.press("down")
  assert.ok(linesWith(">")[0]?.includes("Contoh 3"))
  assert.ok(sees("Situs menolak dengan status 403"))
})

test("daftar panjang bisa digulir", () => {
  const { app, sees } = start(sitesTo(397))
  assert.ok(!sees("Contoh 397"))
  app.press("end")
  assert.ok(sees("Contoh 397"))
  app.press("home")
  assert.ok(sees("Contoh 1 "))
})

test("jendela yang tidak tertutup terlihat jelas dan tidak dihitung sebagai situs", async () => {
  const { app, client, saved, sees, demo, farewells } = start(sitesTo(2))
  client.answer = (args) => (args[0] === "close" ? CLOSE_FAILS : undefined)
  app.press("s")
  await until("proses selesai", () => saved.length === 1 && sees("s mulai"))
  assert.ok(sees("2 dari 2 situs"))
  assert.ok(sees("0 gagal"))
  assert.ok(sees("Jendela Safari: Jendela belum tertutup"))
  app.press("1")
  assert.ok(sees("Jendela Safari: Jendela belum tertutup"))
  demo.quit()
  await until("keluar", () => farewells.length === 1)
  assert.match(farewells[0]!.join("\n"), /Jendela belum tertutup/)
})

test("gagal menulis hasil ditampilkan", async () => {
  const { app, sees } = start(sitesTo(1), async () => { throw new Error("disk penuh") })
  app.press("s")
  await until("galat terlihat", () => sees("disk penuh"))
  assert.ok(sees("s mulai"))
})

test("galat dari runPool ditampilkan dan tidak ada baris yang tetap berjalan", async () => {
  const { app, client, sees, linesWith } = start(sitesTo(2))
  client.answer = (args) => { if (args[0] === "js") throw new Error("rusak di tengah"); return undefined }
  app.press("s")
  await until("galat terlihat", () => sees("rusak di tengah") && sees("s mulai"))
  assert.equal(linesWith("Memulai").length + linesWith("Berjalan").length, 0)
  assert.equal(client.count("close"), 1)
})

test("keluar menunggu jendela Safari ditutup", async () => {
  const { app, client, farewells, sees } = start()
  const closing = Promise.withResolvers<SafariResult>()
  client.answer = (args, signal) => (args[0] === "js" ? untilAborted(signal) : args[0] === "close" ? closing.promise : undefined)
  app.press("s")
  await until("halaman diperiksa", () => client.count("js") > 0)
  app.press("q")
  assert.ok(sees("Menutup jendela Safari"))
  await until("jendela sedang ditutup", () => client.count("close") === 1)
  app.press("s")
  app.press("q")
  assert.ok(!farewells.length)
  closing.resolve({ ok: true })
  await until("keluar", () => farewells.length === 1)
  assert.equal(client.count("setup"), 1)
  assert.doesNotMatch(farewells[0]!.join("\n"), /mungkin masih terbuka/)
})

test("ctrl+c kedua keluar paksa dan mengatakan keadaan jendela", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 })
  const { app, client, farewells } = start()
  client.answer = (args) => (args[0] === "open" ? new Promise(() => {}) : undefined)
  app.press("s")
  for (let i = 0; i < 20 && !client.count("open"); i++) await turn()
  assert.equal(client.count("open"), 1)
  app.press("ctrl+c")
  app.press("ctrl+c")                 // a held key is not a second decision
  assert.ok(!farewells.length)
  t.mock.timers.tick(1500)
  app.press("ctrl+c")
  assert.match(farewells[0]!.join("\n"), /mungkin masih terbuka/)
})

test("permintaan keluar yang diulang tetap menunggu, kecuali ctrl+c", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 })
  const { app, client, demo, farewells } = start()
  client.answer = (args) => (args[0] === "open" ? new Promise(() => {}) : undefined)
  app.press("s")
  for (let i = 0; i < 20 && !client.count("open"); i++) await turn()
  demo.quit()
  t.mock.timers.tick(1500)
  demo.quit()
  app.press("q")
  assert.ok(!farewells.length)
  app.press("ctrl+c")
  assert.match(farewells.flat().join("\n"), /mungkin masih terbuka/)
})

test("q saat diam langsung keluar", () => {
  const { app, farewells } = start()
  app.press("q")
  assert.deepEqual(farewells, [[]])
})

// Files

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "wfa-main-"))
  t.after(() => rmSync(dir, { recursive: true }))
  return dir
}

test("file situs yang benar dibaca apa adanya", (t) => {
  const file = join(folder(t), "daftar.json")
  writeFileSync(file, JSON.stringify(sitesTo(2)))
  assert.deepEqual(readSites(file), sitesTo(2))
})

for (const [name, content, message] of [
  ["tidak ada", undefined, /tidak ditemukan/],
  ["bukan JSON", "{", /bukan JSON/],
  ["bukan daftar", "{}", /daftar situs/],
  ["kosong", "[]", /kosong/],
  ["kolom hilang", JSON.stringify([siteAt(1), { id: "x", url: "https://x.example" }]), /situs ke-2.*allowedHosts/],
  ["alamat bukan http", JSON.stringify([{ ...siteAt(1), url: "file:///etc/hosts" }]), /situs ke-1.*url.*http/],
  ["bukan alamat", JSON.stringify([{ ...siteAt(1), url: "contoh" }]), /situs ke-1.*url.*http/],
  ["host salah", JSON.stringify([{ ...siteAt(1), allowedHosts: ["https://s1.example/"] }]), /situs ke-1.*allowedHosts.*nama host/],
  ["id ganda", JSON.stringify([siteAt(1), siteAt(2), siteAt(1)]), /situs ke-3.*"Contoh 1".*dipakai/],
] as const) {
  test(`file situs ditolak dengan alasan jelas: ${name}`, (t) => {
    const file = join(folder(t), "daftar.json")
    if (content !== undefined) writeFileSync(file, content)
    assert.throws(() => readSites(file), message)
  })
}

test("hasil ditulis di sebelah file masukan", async (t) => {
  const dir = folder(t)
  const target = resultsFileFor(join(dir, "daftar.json"))
  assert.match(target, /daftar\.hasil\.json$/)
  const record: RunRecord = { startedAt: "a", endedAt: "b", stopped: false, results: [] }
  await writeResults(target, record)
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), record)
  assert.deepEqual(readdirSync(dir), ["daftar.hasil.json"])
})

test("hasil di dalam repo ditolak, juga lewat symlink", (t) => {
  assert.throws(() => resultsFileFor(join(import.meta.dirname, "daftar.json")), /di dalam repo/)
  const link = join(folder(t), "tautan")
  symlinkSync(import.meta.dirname, link)
  assert.throws(() => resultsFileFor(join(link, "daftar.json")), /di dalam repo/)
  const other = join(folder(t), "wfa")
  mkdirSync(other)
  assert.ok(resultsFileFor(join(other, "daftar.json")))
})
