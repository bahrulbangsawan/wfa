import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

export type SafariResult = { ok: true; [k: string]: unknown } | { ok: false; error: string; hint?: string }
export type Exec = (args: string[], signal?: AbortSignal) => Promise<SafariResult>
export interface SafariClient { call(args: string[], signal?: AbortSignal): Promise<SafariResult> }

export const NOT_STARTED = "dibatalkan sebelum dijalankan"

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs one Safari command at a time, in the order they were asked for. */
export function createClient(exec: Exec = createExec()): SafariClient {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    call(args, signal) {
      const result = tail.then(async (): Promise<SafariResult> => {
        if (signal?.aborted) return { ok: false, error: NOT_STARTED }
        try {
          return await exec(args, signal)
        } catch (error) {
          return { ok: false, error: messageOf(error) }
        }
      })
      tail = result
      return result
    },
  }
}

const VENDOR = fileURLToPath(new URL("./vendor/safari", import.meta.url))

/** Runs the vendored CLI without a shell. A command that hangs is killed, so it cannot block the queue. */
export function createExec({ file = VENDOR, limitMs = 30_000 }: { file?: string; limitMs?: number } = {}): Exec {
  return (args, signal) => new Promise((resolve) => {
    // --compact goes last: the CLI would read a word after it as its value.
    // The wrapper runs osascript as a child. In a process group of their own, both can be stopped together.
    const child = spawn(file, [...args, "--compact"], { detached: true, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    let failure = ""
    const stop = (why: string) => {
      if (failure || child.pid === undefined) return
      failure = why
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") failure += `; ${messageOf(error)}`
      }
    }
    const seconds = (limitMs / 1000).toLocaleString("id-ID")
    const timer = setTimeout(() => stop(`perintah Safari "${args[0]}" tidak selesai dalam ${seconds} detik`), limitMs)
    // An "open" that has begun is left to finish: killed halfway, it could leave a window nobody knows the id of.
    const onAbort = () => { if (args[0] !== "open") stop(`perintah Safari "${args[0]}" dibatalkan`) }
    const settle = (result: SafariResult) => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      resolve(result)
    }
    signal?.addEventListener("abort", onAbort)
    if (signal?.aborted) onAbort()

    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => { output += text })
    child.on("error", (error) => settle({ ok: false, error: messageOf(error) }))
    child.on("close", (code) => {
      if (failure) return settle({ ok: false, error: failure })
      try {
        settle(JSON.parse(output) as SafariResult)       // failures exit 1, but still explain themselves in JSON
      } catch {
        settle({ ok: false, error: `perintah Safari "${args[0]}" berakhir tanpa JSON (exit ${code}): ${output.trim()}` })
      }
    })
  })
}
