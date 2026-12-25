import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp, widthOf } from "tui"
import type { Frame } from "tui"
import { emptyProgress, reduce } from "../src/progress/model.ts"
import type { Run, Step, StepStatus } from "../src/progress/model.ts"
import { drawBatch, drawRun, STATUS_TEXT } from "../src/progress/view.ts"

const applySteps = [
  { id: "cv", label: "Tulis CV" },
  { id: "facts", label: "Periksa fakta" },
  { id: "form", label: "Buka formulir" },
  { id: "fill", label: "Isi data" },
  { id: "upload", label: "Unggah CV" },
  { id: "review", label: "Pemeriksaan Anda" },
  { id: "send", label: "Kirim", needsEvidence: true },
  { id: "confirm", label: "Konfirmasi situs" },
]
const step = (label: string, status: StepStatus, extra: Partial<Step> = {}): Step =>
  ({ id: label, label, status, detail: "", ...extra })
const run = (steps: Step[], title = "Reporting Analyst, Contoh Dua"): Run => ({ id: "r", title, steps })
const poolRun = (title: string, ...statuses: StepStatus[]): Run =>
  run(["Buka", "Halaman karier", "Daftar lowongan"].map((label, i) => step(label, statuses[i] ?? "waiting")), title)
const totals = { done: 214, total: 397, jobs: 1032, failed: 21 }

const screenApp = (view: (frame: Frame) => void) => createTestApp({ columns: 80, rows: 24, view })
const runApp = (value: Run, now = 0) => screenApp((frame) => drawRun(frame, frame.rect, value, now))
const batchApp = (runs: Run[]) => screenApp((frame) => drawBatch(frame, frame.rect, runs, totals))
const lineWith = (app: ReturnType<typeof screenApp>, part: string) => app.screen().find((l) => l.includes(part)) ?? ""
const spinnerOn = (line: string) => line.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/)?.[0]

function createApplyApp({ backend }: { backend: () => Promise<void> }) {
  let state = emptyProgress
  return createTestApp({
    columns: 80,
    rows: 24,
    view: (frame) => {
      const current = state.runs[0]
      if (current) drawRun(frame, frame.rect, current, 0)
    },
    keys: (key) => {
      if (key.text !== "a") return false
      state = reduce(state, { type: "intent", at: 0, runId: "r", title: "Reporting Analyst, Contoh Dua", steps: applySteps })
      void backend()
      return true
    },
  })
}

test("tombol bereaksi sebelum backend menjawab", () => {
  const backend = () => new Promise<void>(() => {})
  const app = createApplyApp({ backend })
  app.press("a")
  assert.ok(app.find("Tulis CV"))
  assert.ok(app.find("Memulai"))
  assert.ok(app.find("Konfirmasi situs"))
})

test("setiap langkah punya tanda, kata status, rincian, dan durasi", () => {
  const app = runApp(run([
    step("Tulis CV", "done", { detail: "1 halaman, 9 fakta dipakai", startedAt: 0, endedAt: 24_000 }),
    step("Isi data", "running", { detail: "7 dari 12: Nomor telepon", startedAt: 63_000 }),
    step("Unggah CV", "waiting"),
    step("Buka formulir", "failed"),
    step("Pemeriksaan Anda", "needs_you"),
  ]), 72_000)
  assert.match(lineWith(app, "Tulis CV"), /✓ Tulis CV +Selesai +1 halaman, 9 fakta dipakai +24 dtk$/)
  assert.match(lineWith(app, "Isi data"), /[⠋-⠿] Isi data +Berjalan +7 dari 12: Nomor telepon +9 dtk$/)
  assert.match(lineWith(app, "Unggah CV"), /· Unggah CV +Menunggu$/)
  assert.match(lineWith(app, "Buka formulir"), /✗ Buka formulir +Gagal$/)
  assert.match(lineWith(app, "Pemeriksaan Anda"), /! Pemeriksaan Anda +Butuh Anda$/)
  assert.match(lineWith(app, "Contoh Dua"), /Reporting Analyst, Contoh Dua +1 mnt 12 dtk$/)
})

test("durasi total berhenti setelah tidak ada langkah aktif", () => {
  const app = runApp(run([step("Tulis CV", "done", { startedAt: 1_000, endedAt: 25_000 })]), 999_000)
  assert.match(lineWith(app, "Contoh Dua"), / 24 dtk$/)
})

test("spinner bergerak selama starting atau running", () => {
  for (const status of ["starting", "running"] as const) {
    for (const app of [runApp(run([step("Tulis CV", status)])), batchApp([poolRun("Contoh Satu", "done", status)])]) {
      const before = spinnerOn(app.screen().join("\n"))
      assert.ok(before)
      app.advance(80)
      const after = spinnerOn(app.screen().join("\n"))
      assert.ok(after)
      assert.notEqual(after, before)
      assert.equal(app.frame.animating, true)
    }
  }
})

test("layar diam tidak digambar ulang", () => {
  const idle: StepStatus[] = ["waiting", "done", "failed", "needs_you", "unsure"]
  for (const status of idle) {
    let draws = 0
    const views = [
      (frame: Frame) => drawRun(frame, frame.rect, run([step("Tulis CV", status)]), 0),
      (frame: Frame) => drawBatch(frame, frame.rect, [poolRun("Contoh Satu", status)], totals),
    ]
    for (const view of views) {
      const app = screenApp((frame) => { draws++; view(frame) })
      const before = app.screen()
      const drawn = draws
      app.advance(80)
      assert.deepEqual(app.screen(), before)
      assert.equal(draws, drawn, status)
      assert.equal(app.frame.animating, false, status)
    }
  }
})

test("langkah selesai menampilkan centang", () => {
  const app = runApp(run([step("Tulis CV", "done")]))
  assert.match(lineWith(app, "Tulis CV"), /✓/)
})

test("nama panjang dan CJK tidak mendorong status keluar layar", () => {
  const title = "株式会社とても長い名前の会社".repeat(5)
  const detail = "situs meminta verifikasi ".repeat(8)
  const blocked = [step("Buka", "needs_you", { detail, startedAt: 0, endedAt: 72_000 })]
  const single = runApp(run(blocked, title))
  const batch = batchApp([
    run(blocked, title),
    { ...poolRun(title, "done", "running"), id: "r2" },
    run([step("Langkah dengan nama yang sangat panjang sekali".repeat(3), "running", { detail })], title),
  ])
  for (const app of [single, batch]) {
    for (const line of app.screen()) assert.ok(widthOf(line) <= 80, line)
    assert.ok(app.find("Butuh Anda"))
    assert.ok(app.find("…"))
  }
  assert.match(single.screen()[0]!, /… +1 mnt 12 dtk$/)
  assert.match(batch.screen()[3]!, /Berjalan$/)
  assert.match(batch.screen()[4]!, /… +Berjalan/)
})

test("terkirim tidak pernah tampil tanpa bukti", () => {
  const send = (status: StepStatus) => [step("Kirim", status, { needsEvidence: true })]
  for (const status of ["waiting", "starting", "running", "failed", "needs_you", "unsure"] as const) {
    for (const app of [runApp(run(send(status))), batchApp([run(send(status))])]) {
      assert.equal(app.find("Terkirim"), null, status)
      assert.equal(app.find("Selesai"), null, status)
      assert.ok(app.find(STATUS_TEXT[status]), status)
    }
  }
  for (const app of [runApp(run(send("done"))), batchApp([run(send("done"))])]) {
    assert.ok(app.find("Terkirim"))
  }
})

test("baris pengumpulan mengikuti sketsa dan selalu menulis status", () => {
  const app = batchApp([
    run([step("Buka", "done"), step("Halaman karier", "done"), step("Daftar lowongan", "running", { detail: "18" })], "Contoh Satu"),
    poolRun("Contoh Dua", "done", "running"),
    run([step("Buka", "needs_you", { detail: "situs meminta verifikasi" })], "Contoh Tiga"),
    poolRun("Contoh Empat", "starting"),
    poolRun("Contoh Lima", "done", "done", "done"),
    run([step("Buka", "failed", { detail: "waktu habis" })], "Contoh Enam"),
    run([step("Buka", "unsure")], "Contoh Tujuh"),
    poolRun("Contoh Delapan", "done"),
  ])
  const rows = app.screen().slice(2)
  assert.match(rows[0]!, /^ 1  Contoh Satu +✓ Buka  ✓ Halaman karier  . Daftar lowongan  Berjalan 18$/)
  assert.match(rows[1]!, /^ 2  Contoh Dua +✓ Buka  . Halaman karier  · Daftar lowongan  Berjalan$/)
  assert.match(rows[2]!, /^ 3  Contoh Tiga +! Butuh Anda: situs meminta verifikasi$/)
  assert.match(rows[3]!, /^ 4  Contoh Empat +[⠋-⠿] Memulai$/)
  assert.match(rows[4]!, /^ 5  Contoh Lima +✓ Buka  ✓ Halaman karier  ✓ Daftar lowongan  Selesai$/)
  assert.match(rows[5]!, /^ 6  Contoh Enam +✗ Gagal: waktu habis$/)
  assert.match(rows[6]!, /^ 7  Contoh Tujuh +\? Perlu dicek$/)
  assert.match(rows[7]!, /^ 8  Contoh Delapan +✓ Buka  · Halaman karier  · Daftar lowongan  Menunggu$/)
})

test("10 tab muat di 80x24", () => {
  const runs = Array.from({ length: 10 }, (_, i) => ({ ...poolRun(`Contoh ${i + 1}`, "done", "done", "running"), id: `tab-${i + 1}` }))
  const app = batchApp(runs)
  const screen = app.screen()
  for (let n = 1; n <= 10; n++) {
    assert.ok(screen.some((l) => new RegExp(`^ ${n} +Contoh ${n} .*Berjalan`).test(l)), `baris ${n}`)
  }
  assert.ok(app.find("Pengumpulan   214 dari 397 situs   1.032 lowongan   21 gagal"))
})

test("jumlah lowongan yang tidak diketahui tidak ditulis", () => {
  const app = screenApp((frame) => drawBatch(frame, frame.rect, [], { done: 3, total: 10, failed: 1 }))
  assert.equal(app.screen()[0], " Pengumpulan   3 dari 10 situs   1 gagal")
})
