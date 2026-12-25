import assert from "node:assert/strict"
import { test } from "node:test"
import { emptyProgress, reduce } from "../src/progress/model.ts"
import type { ProgressEvent, ProgressState } from "../src/progress/model.ts"

const steps = [{ id: "cv", label: "Tulis CV" }, { id: "facts", label: "Periksa fakta" }, { id: "send", label: "Kirim", needsEvidence: true }]
const intent = { type: "intent", at: 0, runId: "r", title: "Lamaran", steps } as const
const after = (...events: ProgressEvent[]) => events.reduce(reduce, emptyProgress)
const statuses = (s: ProgressState) => s.runs[0]!.steps.map((x) => x.status)

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

test("intent langsung menampilkan semua langkah", () => {
  assert.deepEqual(statuses(after(intent)), ["starting", "waiting", "waiting"])
})
test("penolakan menghapus run dan menjelaskan alasannya", () => {
  const s = after(intent, { type: "rejected", at: 5, runId: "r", reason: "Safari belum diizinkan" })
  assert.deepEqual(s, { runs: [], notice: "Safari belum diizinkan" })
})
test("selesai memulai langkah berikutnya secara optimistis", () => {
  const s = after(intent, { type: "finished", at: 9, runId: "r", stepId: "cv", outcome: "done", detail: "1 halaman" })
  assert.deepEqual(statuses(s), ["done", "starting", "waiting"])
})
test("langkah kirim tidak pernah dimulai secara optimistis", () => {
  const s = after(intent, { type: "finished", at: 9, runId: "r", stepId: "facts", outcome: "done", detail: "" })
  assert.equal(s.runs[0]!.steps[2]!.status, "waiting")
})
test("langkah kirim tanpa bukti menjadi unsure", () => {
  const s = after(intent, { type: "finished", at: 9, runId: "r", stepId: "send", outcome: "done", detail: "" })
  assert.equal(s.runs[0]!.steps[2]!.status, "unsure")
})
test("kegagalan tidak memulai langkah berikutnya", () => {
  const s = after(intent, { type: "finished", at: 9, runId: "r", stepId: "cv", outcome: "failed", detail: "2 error" })
  assert.deepEqual(statuses(s), ["failed", "waiting", "waiting"])
})
test("event terlambat tidak mengubah langkah yang sudah berakhir", () => {
  const s = after(intent,
    { type: "finished", at: 9, runId: "r", stepId: "cv", outcome: "failed", detail: "2 error" },
    { type: "started", at: 10, runId: "r", stepId: "cv" })
  assert.equal(s.runs[0]!.steps[0]!.status, "failed")
})

test("langkah kirim dengan bukti menjadi done dan menyimpan buktinya", () => {
  const s = after(intent, { type: "finished", at: 9, runId: "r", stepId: "send", outcome: "done", detail: "", evidence: "draf-1" })
  assert.equal(s.runs[0]!.steps[2]!.status, "done")
  assert.equal(s.runs[0]!.steps[2]!.evidence, "draf-1")
})
test("waktu mulai dan selesai diambil dari event", () => {
  const s = after({ ...intent, at: 2 },
    { type: "started", at: 4, runId: "r", stepId: "cv" },
    { type: "detail", at: 6, runId: "r", stepId: "cv", detail: "menulis" })
  assert.deepEqual(s.runs[0]!.steps[0], { id: "cv", label: "Tulis CV", status: "running", detail: "menulis", startedAt: 2 })
  const done = reduce(s, { type: "finished", at: 9, runId: "r", stepId: "cv", outcome: "done", detail: "1 halaman" })
  assert.equal(done.runs[0]!.steps[0]!.endedAt, 9)
  assert.equal(done.runs[0]!.steps[0]!.detail, "1 halaman")
  assert.equal(done.runs[0]!.steps[1]!.startedAt, 9)
})
test("langkah kirim baru berjalan setelah event started", () => {
  const s = after({ ...intent, steps: [steps[2]!] })
  assert.deepEqual(statuses(s), ["waiting"])
  const running = reduce(s, { type: "started", at: 3, runId: "r", stepId: "send" })
  assert.deepEqual(statuses(running), ["running"])
  assert.equal(running.runs[0]!.steps[0]!.startedAt, 3)
})
test("intent dengan runId yang sama mengganti run di tempatnya", () => {
  const before = after(
    { ...intent, runId: "tab-1" },
    { ...intent, runId: "tab-2" },
    { type: "finished", at: 1, runId: "tab-1", stepId: "cv", outcome: "failed", detail: "2 error" })
  const s = reduce(before, { ...intent, at: 7, runId: "tab-1", title: "Situs baru" })
  assert.deepEqual(s.runs.map((r) => [r.id, r.title]), [["tab-1", "Situs baru"], ["tab-2", "Lamaran"]])
  assert.deepEqual(statuses(s), ["starting", "waiting", "waiting"])
  assert.equal(s.runs[1], before.runs[1])
})
test("intent baru menghapus pemberitahuan lama", () => {
  const s = after(intent, { type: "rejected", at: 5, runId: "r", reason: "Safari belum diizinkan" }, intent)
  assert.equal(s.notice, "")
})
test("event untuk run atau langkah yang tidak dikenal tidak mengubah apa pun", () => {
  const state = after(intent)
  const unknown: ProgressEvent[] = [
    { type: "started", at: 1, runId: "x", stepId: "cv" },
    { type: "started", at: 1, runId: "r", stepId: "x" },
    { type: "detail", at: 1, runId: "r", stepId: "x", detail: "a" },
    { type: "finished", at: 1, runId: "x", stepId: "cv", outcome: "done", detail: "" },
    { type: "rejected", at: 1, runId: "x", reason: "a" },
  ]
  for (const event of unknown) assert.equal(reduce(state, event), state)
})
test("reduce tidak pernah mengubah state masukan", () => {
  const events: ProgressEvent[] = [
    intent,
    { type: "started", at: 1, runId: "r", stepId: "cv" },
    { type: "detail", at: 2, runId: "r", stepId: "cv", detail: "menulis" },
    { type: "finished", at: 3, runId: "r", stepId: "cv", outcome: "done", detail: "" },
    intent,
    { type: "rejected", at: 4, runId: "r", reason: "a" },
  ]
  assert.doesNotThrow(() => events.reduce((state, event) => deepFreeze(reduce(state, event)), deepFreeze(emptyProgress)))
})
