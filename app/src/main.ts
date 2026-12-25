import { readFileSync, realpathSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"
import { constants } from "node:os"
import { basename, dirname, extname, join, relative, resolve } from "node:path"
import { runApp } from "tui"
import { z } from "zod"
import { createDemo } from "./demo.ts"
import type { RunRecord } from "./demo.ts"
import { createClient } from "./safari/client.ts"
import type { Site } from "./safari/pool.ts"

const REPO = realpathSync.native(resolve(import.meta.dirname, "../.."))
// What tui writes to leave the full screen, for when tui itself could not.
const RESTORE = "\x1b[?2026l\x1b[0m\x1b[?25h\x1b[<u\x1b[?1007l\x1b[?2004l\x1b[?1049l"
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const report = (error: unknown) => console.error(`Galat: ${error instanceof Error ? error.stack : String(error)}`)

const isWeb = (value: string) => ["http:", "https:"].includes(URL.parse(value)?.protocol ?? "")
// The pool compares with the page's own hostname, so anything else here would never match.
const isHost = (value: string) => URL.parse(`http://${value}`)?.hostname === value
const requiredText = z.string("wajib berupa teks").regex(/\S/, "tidak boleh kosong")
const siteSchema = z.object({
  id: requiredText,
  url: z.string("wajib berupa teks").refine(isWeb, "harus alamat http atau https"),
  allowedHosts: z.array(z.string("wajib berupa teks").refine(isHost, "harus nama host saja dengan huruf kecil, misalnya www.example.com"),
    "wajib berupa daftar nama host").min(1, "minimal satu nama host"),
}, "harus objek dengan id, url, dan allowedHosts")
const sitesSchema = z.array(siteSchema, "isinya harus daftar situs, yaitu [{ id, url, allowedHosts }]")
  .min(1, "daftar situsnya kosong")
  .superRefine((sites, context) => {
    const seen = new Set<string>()
    sites.forEach(({ id }, i) => {
      if (seen.has(id)) context.addIssue({ code: "custom", path: [i, "id"], message: `"${id}" sudah dipakai situs lain` })
      seen.add(id)
    })
  })

export function readSites(file: string): Site[] {
  let content: string
  try {
    content = readFileSync(file, "utf8")
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT"
    throw new Error(missing ? `File situs tidak ditemukan: ${file}` : `File situs tidak bisa dibaca: ${messageOf(error)}`)
  }
  let data: unknown
  try {
    data = JSON.parse(content)
  } catch (error) {
    throw new Error(`File situs bukan JSON yang benar: ${messageOf(error)}`)
  }
  const parsed = sitesSchema.safeParse(data)
  if (parsed.success) return parsed.data
  const reasons = parsed.error.issues.slice(0, 5).map(({ path: [index, ...field], message }) =>
    index === undefined ? message : `situs ke-${Number(index) + 1}${field.length ? `, ${field.join(".")}` : ""}: ${message}`)
  throw new Error(`File situs tidak sesuai: ${reasons.join("; ")}`)
}

/** Where the results of a sites file go: beside it, and never in this repo. */
export function resultsFileFor(file: string): string {
  let folder: string
  try {
    folder = realpathSync.native(dirname(resolve(file)))
  } catch {
    throw new Error(`File situs tidak ditemukan: ${file}`)
  }
  const inside = relative(REPO, folder)
  if (inside !== ".." && !inside.startsWith("../")) {
    throw new Error("Hasil ditulis di sebelah file situs, dan file ini ada di dalam repo. Pindahkan file situs ke luar repo.")
  }
  return join(folder, `${basename(file, extname(file))}.hasil.json`)
}

export async function writeResults(target: string, record: RunRecord): Promise<void> {
  // Written in full before it takes the place of earlier results.
  const draft = `${target}.${process.pid}.tmp`
  try {
    await writeFile(draft, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    await rename(draft, target)
  } catch (error) {
    await rm(draft, { force: true })
    throw error
  }
}

/** Runs the app in this process's terminal. The options are only there for tests. */
export function main(args: string[], { client = createClient(), makeDemo = createDemo } = {}) {
  const [file] = args
  if (file === undefined || args.length > 1) throw new Error("Pemakaian: npm run dev -- <file situs.json>")
  const target = resultsFileFor(file)
  const sites = readSites(file)
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Jalankan di terminal: aplikasi ini memakai layar penuh dan keyboard.")

  let exitCode = 0
  let stopped = false
  let leaving = false
  const demo = makeDemo({
    sites,
    client,
    savedAs: basename(target),
    save: (record) => writeResults(target, record),
    onChange: () => { if (!stopped) app.redraw() },
    onQuit: (farewell) => {
      try {
        giveBack()
        for (const line of farewell) console.log(line)
      } finally {
        process.exit(exitCode)
      }
    },
  })
  const app = open()

  function open() {
    try {
      return runApp({
        // tui draws once more while it stops. That must not depend on a view that may be what failed.
        view: (frame) => { if (!stopped) demo.view(frame) },
        keys: demo.keys,
        // Only in use between a suspend from outside and the next SIGCONT: gives the handlers below what time there is.
        onSignal: () => new Promise(() => {}),
      })
    } catch (error) {
      // The first frame failed. tui gives the terminal back as the process exits, and only then can this be read.
      process.on("exit", () => report(error))
      process.exit(1)
    }
  }

  function giveBack() {
    if (stopped) return
    stopped = true
    try {
      app.stop()
    } catch (error) {
      for (const step of [() => process.stdin.setRawMode(false), () => process.stdin.pause(), () => process.stdout.write(RESTORE)]) {
        try { step() } catch { /* the terminal is gone; the other steps may still work */ }
      }
      report(error)
    }
  }

  // The terminal is given back first, then the window is closed, however long that takes.
  function leave(code: number, act: () => void, error?: { reason: unknown }) {
    if (!leaving) exitCode = code
    giveBack()
    if (error) report(error.reason)
    if (!leaving) console.log("Menutup jendela Safari milik alat ini bila ada. ctrl+c untuk keluar paksa.")
    leaving = true
    act()
  }

  // tui ends the process 2 s after a signal and at once after a crash, which can be before Safari has opened the window
  // that must be closed. So both are handled here instead, also after a suspend, when tui adds its own handlers again.
  function takeOver() {
    for (const name of ["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"] as const) {
      process.removeAllListeners(name)
      process.on(name, () => leave(128 + constants.signals[name], name === "SIGINT" ? demo.interrupt : demo.quit))
    }
    process.removeAllListeners("uncaughtException")
    process.on("uncaughtException", (reason) => leave(1, demo.quit, { reason }))
  }
  takeOver()
  process.on("SIGCONT", () => setImmediate(takeOver))
  // A terminal that was closed must not stop the cleanup.
  for (const stream of [process.stdin, process.stdout, process.stderr]) stream.on("error", () => {})
}

// import.meta.main only exists from Node 24.2.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(messageOf(error))
    process.exitCode = 1
  }
}
