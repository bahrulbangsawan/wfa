import assert from "node:assert/strict"
import { createExec } from "../src/safari/client.ts"
import type { Exec } from "../src/safari/client.ts"

interface Listed { windowId: number; tabs: { tab: number; url: string }[] }

export const exec = createExec()

export async function assertSafariReady() {
  const setup = await exec(["setup"])
  assert.ok(setup.ok && setup.ready === true, `Safari belum siap: jalankan vendor/safari setup. ${JSON.stringify(setup)}`)
}

async function listWindows(): Promise<Listed[]> {
  const listed = await exec(["tabs"])
  assert.ok(listed.ok, "tabs failed")
  return listed.windows as Listed[]
}

// What differs, in numbers only: the addresses belong to the user and must not reach the output.
// Titles are left out, because pages change their own.
function changes(from: Listed[], to: Listed[], port: number): string[] {
  const found: string[] = []
  const lost = from.filter((w) => !to.some((x) => x.windowId === w.windowId)).length
  const extra = to.filter((w) => !from.some((x) => x.windowId === w.windowId)).length
  if (lost) found.push(`${lost} window(s) gone (closed, minimised or hidden)`)
  if (extra) found.push(`${extra} window(s) added`)
  for (const [i, w] of from.entries()) {
    const now = to.find((x) => x.windowId === w.windowId)
    if (!now) continue
    if (now.tabs.length !== w.tabs.length) found.push(`window #${i + 1}: ${w.tabs.length} tabs became ${now.tabs.length}`)
    const moved = now.tabs.filter((t, n) => t.url !== w.tabs[n]?.url)
    const ours = moved.filter((t) => t.url.includes(`:${port}/`)).length
    if (moved.length) found.push(`window #${i + 1}: ${moved.length} address(es) differ, ${ours} of them from the test server`)
  }
  return found
}

/** Records the commands of a test, to prove that only windows it opened itself were touched. */
export function createWatch() {
  let windowsBefore: Listed[] = []
  // Every window a test opens, so that one left open is noticed.
  const opened = new Set<string>()
  // Commands aimed at anything else than such a window. Tells a fault of ours from the user's own clicks.
  const strays: string[] = []
  const watch = {
    opened,
    onWindowOpening: () => {},
    exec: (async (args, signal) => {
      const target = args.includes("--window") ? args[args.indexOf("--window") + 1] : undefined
      if (args[0] !== "tabs" && !args.includes("--new-window") && !opened.has(target ?? "")) strays.push(args[0] ?? "")
      if (args.includes("--new-window")) watch.onWindowOpening()
      const result = await exec(args, signal)
      if (result.ok && args.includes("--new-window")) opened.add(String(result.windowId))
      return result
    }) as Exec,
    async start() { windowsBefore = await listWindows() },
    async assertOnlyOwnWindowsChanged(port: number) {
      assert.deepEqual(strays, [], "a command was sent to a window the test did not open")
      const windows = await listWindows()
      assert.ok(!windows.some((w) => opened.has(String(w.windowId))), "a window opened by the test is still open")
      const found = changes(windowsBefore, windows, port)
      assert.ok(found.length === 0, `other Safari windows changed, by the test or by the user meanwhile: ${found.join("; ")}`)
    },
  }
  return watch
}
