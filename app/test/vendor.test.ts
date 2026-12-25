import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

const SOURCE = readFileSync(new URL("../src/safari/vendor/safari.js", import.meta.url), "utf8")

interface FakeWindow { id: number; urls: string[]; visible?: boolean; unreadable?: boolean }

// Runs the real makeOwnWindow from safari.js against a Safari made of plain objects.
function makeOwnWindow(existing: FakeWindow[], onMake: (windows: FakeWindow[]) => void, onDelay: (windows: FakeWindow[], n: number) => void = () => {}) {
  const windows = [...existing]
  const remembered: number[] = []
  let made = 0
  let delays = 0
  const wrap = (w: FakeWindow) => ({
    id: () => { if (w.unreadable) throw new Error("Can't get object."); return w.id },
    visible: () => w.visible ?? true,
    tabs: w.urls.map((url) => ({ url: () => url })),
  })
  const all = Object.assign(() => windows.map(wrap), {
    byId: (id: number) => wrap(windows.find((w) => w.id === id) as FakeWindow),
  })
  const context = createContext({
    ObjC: { import: () => {} },
    $: { NSHomeDirectory: () => ({ js: "/nowhere" }) },
    Application: Object.assign(() => ({ running: () => true, windows: all, Document: () => ({ make: () => { made++; onMake(windows) } }) }),
      { currentApplication: () => ({}) }),
    delay: () => onDelay(windows, ++delays),
  })
  runInContext(SOURCE, context)
  context.rememberWindow = (id: number) => { remembered.push(id) }
  let id: number | undefined
  let error = ""
  try {
    id = (runInContext("makeOwnWindow()", context) as { windowId: number }).windowId
  } catch (e) {
    error = (e as Error).message
  }
  return { id, error, remembered, made }
}

// Runs a whole command, as the wrapper does. Reading the address or title of a tab is counted.
const command = (windows: FakeWindow[], ...argv: string[]) => commandIn({ running: true, windows }, ...argv)

// Also counts what the command starts: Safari itself, and new windows.
function commandIn({ running, windows: existing }: { running: boolean; windows: FakeWindow[] }, ...argv: string[]) {
  const windows = [...existing]
  let addressReads = 0
  let launched = 0
  let made = 0
  const wrap = (w: FakeWindow) => {
    const tabs = w.urls.map((url, i) => ({
      index: () => i + 1, url: () => { addressReads++; return url }, name: () => { addressReads++; return `Judul ${url}` },
    }))
    return {
      id: () => w.id, visible: () => w.visible ?? true, name: () => "Jendela", bounds: () => null,
      currentTab: () => tabs[0], tabs: Object.defineProperty(() => tabs, "length", { value: tabs.length }),
    }
  }
  const all = Object.assign(() => windows.map(wrap), {
    byId: (id: number) => {
      const found = windows.find((w) => w.id === id)
      return found ? wrap(found) : { id: () => { throw new Error("Can't get object.") } }
    },
  })
  const context = createContext({
    ObjC: { import: () => {} }, $: { NSHomeDirectory: () => ({ js: "/nowhere" }) }, delay: () => {}, argv,
    Application: Object.assign(() => ({
      running: () => running,
      launch: () => { launched++; running = true },
      Document: () => ({ make: () => { made++; windows.unshift({ id: 1, urls: ["favorites://"] }) } }),
      // Any other Apple Event would start Safari too.
      get windows() { if (!running) { launched++; running = true } return all },
    }), { currentApplication: () => ({}) }),
  })
  runInContext(SOURCE, context)
  return { result: JSON.parse(runInContext("run(argv)", context) as string) as Record<string, unknown>, addressReads, launched, made }
}

const user: FakeWindow = { id: 5, urls: ["https://a.example/", "https://b.example/"] }
const UNSURE = /cannot tell which new window is ours/

test("jendela baru yang kosong dipakai dan diingat", () => {
  for (const url of ["favorites://", "", "about:blank"]) {
    const r = makeOwnWindow([user], (w) => w.unshift({ id: 9, urls: [url] }))
    assert.deepEqual(r, { id: 9, error: "", remembered: [9], made: 1 })
  }
})

test("dua jendela baru sekaligus: tidak ada yang diambil", () => {
  const together = makeOwnWindow([user], (w) => w.unshift({ id: 9, urls: ["favorites://"] }, { id: 10, urls: ["favorites://"] }))
  assert.match(together.error, UNSURE)
  assert.deepEqual(together.remembered, [])
  // The second one shows up only after the first was found.
  const later = makeOwnWindow([user], (w) => w.unshift({ id: 9, urls: ["favorites://"] }),
    (w, n) => { if (n === 2) w.unshift({ id: 10, urls: ["favorites://"] }) })
  assert.match(later.error, UNSURE)
  assert.deepEqual(later.remembered, [])
})

test("jendela baru yang sudah berisi halaman atau tab lain tidak diambil", () => {
  for (const urls of [["https://bank.example/"], ["favorites://", "favorites://"]]) {
    const r = makeOwnWindow([user], (w) => w.unshift({ id: 9, urls }))
    assert.match(r.error, UNSURE)
    assert.deepEqual(r.remembered, [])
  }
})

test("jendela lama yang id-nya tidak terbaca: tidak ada jendela yang dibuat", () => {
  const r = makeOwnWindow([user, { id: 6, urls: ["favorites://"], unreadable: true }], (w) => w.unshift({ id: 9, urls: ["favorites://"] }))
  assert.match(r.error, /did not open a new window/)
  assert.deepEqual([r.made, r.remembered], [0, []])
})

test("tabs --window hanya menghitung tab jendela itu", () => {
  const ours = { id: 9, urls: ["https://c.example/", "https://d.example/", "https://e.example/"] }
  const { result, addressReads } = command([user, ours], "tabs", "--window", "9", "--compact")
  assert.deepEqual(result, { ok: true, windowId: 9, tabCount: 3 })
  assert.equal(addressReads, 0)
})

test("tabs --window untuk jendela yang ditutup memakai galat yang sama dengan perintah lain", () => {
  for (const windows of [[user], [user, { id: 9, urls: ["https://c.example/"], visible: false }]]) {
    const { result } = command(windows, "tabs", "--window", "9")
    assert.equal(result.ok, false)
    assert.equal(result.error, "Safari window 9 not found (closed?)")
    assert.equal(result.error, command(windows, "js", "--window", "9", "--code", "return 1").result.error)
  }
})

test("tabs tanpa --window tetap mendaftar semua jendela", () => {
  const { result } = command([user], "tabs")
  assert.deepEqual(result, { ok: true, windows: [{ windowId: 5, front: true, name: "Jendela", bounds: null, tabs: [
    { tab: 1, current: true, url: "https://a.example/", title: "Judul https://a.example/" },
    { tab: 2, current: false, url: "https://b.example/", title: "Judul https://b.example/" },
  ] }] })
})

test("perintah dengan --window tidak menyalakan Safari dan tidak membuat jendela", () => {
  const states = [
    { running: false, windows: [] },
    { running: true, windows: [] },
    { running: true, windows: [{ id: 9, urls: [], visible: false }] },
    { running: true, windows: [user] },
  ]
  for (const state of states) {
    for (const argv of [
      ["tabs"], ["close"], ["wait"], ["js", "--code", "return 1"], ["js", "--code", "return 1", "--tab", "1"],
      ["js", "--code", "return 1", "--match", "contoh"], ["open", "https://c.example/"], ["open", "https://c.example/", "--new-tab"],
    ]) {
      const { result, launched, made } = commandIn(state, ...argv, "--window", "9")
      const label = `${argv.join(" ")}, running ${state.running}, ${state.windows.length} window(s)`
      assert.equal(result.error, "Safari window 9 not found (closed?)", label)
      assert.deepEqual([launched, made], [0, 0], label)
    }
  }
})

test("perintah tanpa --window tetap menyalakan Safari dan membuat jendela bila belum ada", () => {
  for (const running of [false, true]) {
    const { result, launched, made } = commandIn({ running, windows: [] }, "tabs")
    assert.equal(result.ok, true)
    assert.deepEqual([launched, made], [running ? 0 : 1, 1])
  }
})

const CV = Buffer.from("isi CV fiktif ".repeat(60_000))      // three chunks in base64

// A page with one file input, just real enough for the code that attach sends to it.
function filePage(host: string) {
  const events: string[] = []
  const input = { type: "file", accept: "", files: [] as File[], matches: () => false, dispatchEvent: (e: Event) => { events.push(e.type) } }
  class DataTransfer { files: File[] = []; items = { add: (file: File) => { this.files.push(file) } } }
  const page = { location: { host }, document: { querySelectorAll: () => [input] }, HTMLInputElement: Object, DataTransfer, File, Event, atob, setTimeout: () => 0 }
  const context = createContext(Object.assign(page, { window: page }), { microtaskMode: "afterEvaluate" })
  // Safari answers null for code that throws.
  const run = (code: string): unknown => { try { return runInContext(code, context) } catch { return null } }
  return { input, events, run, left: () => Object.keys(page).filter((k) => k.startsWith("__mbc")) }
}

// Runs attach. `pageAt` picks the page that is in the tab when the nth piece of code arrives. Waiting moves a clock of its own.
function attach(argv: string[], pageAt: (n: number, code: string) => { run: (code: string) => unknown }) {
  let calls = 0
  let waited = 0
  const tab = { index: () => 1, url: () => "" }
  const w = { id: () => 9, visible: () => true, currentTab: () => tab, tabs: [tab] }
  const attributes = { isNil: () => false, objectForKey: (key: string) => ({ js: key === "type" ? "NSFileTypeRegular" : CV.length }) }
  const context = createContext({
    ObjC: { import: () => {} }, argv: ["attach", ...argv],
    delay: (seconds: number) => { waited += seconds }, Date: { now: () => 1_000_000 + waited * 1000 },
    $: Object.assign((s: string) => ({ stringByResolvingSymlinksInPath: { js: s } }), {
      NSHomeDirectory: () => ({ js: "/nowhere" }), NSFileType: "type", NSFileSize: "size",
      NSFileManager: { defaultManager: { attributesOfItemAtPathError: () => attributes } },
      NSData: { dataWithContentsOfFile: () => ({ isNil: () => false, length: CV.length, base64EncodedStringWithOptions: () => ({ js: CV.toString("base64") }) }) },
    }),
    Application: Object.assign(() => ({
      running: () => true, windows: Object.assign(() => [w], { byId: () => w }),
      doJavaScript: (code: string) => pageAt(++calls, code).run(code),
    }), { currentApplication: () => ({}) }),
  })
  runInContext(SOURCE, context)
  return { result: JSON.parse(runInContext("run(argv)", context) as string) as Record<string, unknown>, calls, waited }
}

const FLAGS = ["--selector", "#cv", "--file", "/x/cv.pdf", "--expect-host", "a.example", "--window", "9", "--tab", "1"]

test("attach meminta selector, file, host, jendela, dan tab sebelum menyentuh halaman", () => {
  for (const i of [0, 2, 4, 6, 8]) {
    for (const argv of [FLAGS.toSpliced(i, 2), FLAGS.toSpliced(i + 1, 1)]) {
      const { result, calls } = attach(argv, () => filePage("a.example"))
      assert.equal(result.ok, false)
      assert.match(String(result.error), new RegExp(`^attach needs ${FLAGS[i]}$`))
      assert.equal(calls, 0)
    }
  }
})

test("attach menolak --match, karena bisa mengenai tab pengguna", () => {
  for (const match of [["--match", "a.example"], ["--match"], ["--match="]]) {
    const { result, calls } = attach([...FLAGS, ...match], () => filePage("a.example"))
    assert.equal(result.ok, false)
    assert.match(String(result.error), /^attach does not take --match/)
    assert.equal(calls, 0)
  }
})

test("attach pada halaman yang macet masih sempat memberi petunjuk", () => {
  const page = filePage("a.example")
  let stalled = false
  const { result, waited } = attach(FLAGS, () => ({
    run(code) {
      if (code.includes('"step":"set"')) {
        stalled = true
        return "started"
      }
      return stalled ? -1 : page.run(code)        // -1: no result yet
    },
  }))
  assert.equal(result.ok, false)
  assert.match(String(result.error), /timed out/)
  assert.match(String(result.hint), /may already have taken the file/)
  // The client kills a command after 30 seconds, and the hint with it.
  assert.ok(waited >= 9 && waited <= 12, `waited ${waited} seconds`)
})

test("attach tidak pernah menaruh file di halaman lain, kapan pun tab berpindah", () => {
  const steady = filePage("a.example")
  const { result, calls } = attach(FLAGS, () => steady)
  assert.deepEqual(result, { ok: true, name: "cv.pdf", size: CV.length, type: "application/pdf" })
  assert.deepEqual([steady.events, steady.left()], [["input", "change"], []])

  // Replace the page before every single call, by another host and by a fresh page of the same host.
  // A fresh page of the same host may only take the file when it was there from the first look at the input on (call 2).
  for (const [host, from] of [["b.example", 2], ["a.example", 3]] as const) {
    for (let at = from; at <= calls; at++) {
      const first = filePage("a.example")
      const second = filePage(host)
      const { result } = attach(FLAGS, (n) => (n < at ? first : second))
      assert.deepEqual([second.input.files, second.events], [[], []], `${host}, call ${at}`)
      assert.deepEqual(second.left(), [])
      if (first.events.length > 0 && result.ok) continue
      assert.equal(result.ok, false)
      assert.match(String(result.error), /the page (changed while the file was being sent|navigated away)/, `${host}, call ${at}`)
    }
  }
})
