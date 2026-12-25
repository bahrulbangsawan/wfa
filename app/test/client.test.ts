import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { TestContext } from "node:test"
import { createClient, createExec, NOT_STARTED } from "../src/safari/client.ts"
import type { Exec, SafariResult } from "../src/safari/client.ts"

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test("client menjalankan satu perintah pada satu waktu", async () => {
  let active = 0
  let most = 0
  const order: string[] = []
  const client = createClient(async (args) => {
    most = Math.max(most, ++active)
    order.push(args[0] ?? "")
    await tick()
    active--
    return { ok: true, name: args[0] }
  })
  const names = ["a", "b", "c", "d", "e"]
  const results = await Promise.all(names.map((name) => client.call([name])))
  assert.equal(most, 1)
  assert.deepEqual(order, names)
  assert.deepEqual(results, names.map((name) => ({ ok: true, name })))
})

test("perintah yang dibatalkan saat mengantre tidak dijalankan", async () => {
  const ran: string[] = []
  const gate = Promise.withResolvers<SafariResult>()
  const client = createClient((args) => {
    ran.push(args[0] ?? "")
    return args[0] === "first" ? gate.promise : Promise.resolve({ ok: true })
  })
  const abort = new AbortController()
  const first = client.call(["first"])
  const queued = client.call(["queued"], abort.signal)
  const last = client.call(["last"])
  await tick()
  abort.abort()
  gate.resolve({ ok: true })
  assert.deepEqual(await first, { ok: true })
  assert.deepEqual(await queued, { ok: false, error: NOT_STARTED })
  assert.deepEqual(await last, { ok: true })
  assert.deepEqual(ran, ["first", "last"])
})

test("exec yang melempar menjadi hasil gagal dan antrean tetap jalan", async () => {
  const exec: Exec = async (args) => {
    if (args[0] === "bad") throw new Error("spawn EAGAIN")
    return { ok: true }
  }
  const client = createClient(exec)
  const [bad, good] = await Promise.all([client.call(["bad"]), client.call(["good"])])
  assert.deepEqual(bad, { ok: false, error: "spawn EAGAIN" })
  assert.deepEqual(good, { ok: true })
})

// A stand-in for vendor/safari: a bash script, like the real wrapper.
function script(t: TestContext, body: string) {
  const dir = mkdtempSync(join(tmpdir(), "wfa-client-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "safari")
  writeFileSync(file, `#!/bin/bash\nDIR="${dir}"\n${body}\n`, { mode: 0o755 })
  return { dir, file }
}

test("exec bawaan meneruskan argumen tanpa shell dan memakai --compact", async (t) => {
  const { dir, file } = script(t, `printf '%s\\n' "$@" > "$DIR/args"; echo '{"ok":true,"value":"Zoë"}'`)
  const result = await createExec({ file })(["js", "--code", "return `$HOME` + '; ls'"])
  assert.deepEqual(result, { ok: true, value: "Zoë" })
  assert.equal(readFileSync(join(dir, "args"), "utf8"), "js\n--code\nreturn `$HOME` + '; ls'\n--compact\n")
})

test("exec bawaan membaca JSON walaupun exit code 1", async (t) => {
  const { file } = script(t, `printf '{\\n  "ok": false,\\n  "error": "tab 3 not found",\\n  "hint": "Run tabs"\\n}\\n'; exit 1`)
  assert.deepEqual(await createExec({ file })(["js"]), { ok: false, error: "tab 3 not found", hint: "Run tabs" })
})

test("exec bawaan melaporkan keluaran yang bukan JSON dan berkas yang tidak ada", async (t) => {
  const { dir, file } = script(t, `echo "osascript: execution error (-10810)"; exit 3`)
  const broken = await createExec({ file })(["tabs"])
  assert.equal(broken.ok, false)
  assert.match(String(broken.error), /tabs.*exit 3.*osascript: execution error \(-10810\)/)
  const missing = await createExec({ file: join(dir, "nothing") })(["tabs"])
  assert.equal(missing.ok, false)
  assert.match(String(missing.error), /ENOENT/)
})

const isAlive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}
// Like the wrapper, the slow part is a child of the script: killing only the script would leave it running.
const SLOW = `sleep 30 & echo $! > "$DIR/pid"; wait; echo '{"ok":true}'`
const childPid = async (dir: string) => {
  for (;;) {
    try {
      const pid = Number(readFileSync(join(dir, "pid"), "utf8"))
      if (pid) return pid
    } catch { /* not written yet */ }
    await tick()
  }
}
const waitGone = async (pid: number) => { while (isAlive(pid)) await tick() }

test("perintah macet dihentikan beserta proses anaknya", { timeout: 10_000 }, async (t) => {
  const { dir, file } = script(t, SLOW)
  const running = createExec({ file, limitMs: 500 })(["js"])
  const pid = await childPid(dir)
  const result = await running
  assert.equal(result.ok, false)
  assert.match(String(result.error), /js.*0,5 detik/)
  await waitGone(pid)
})

test("abort menghentikan perintah baca, tetapi open dibiarkan selesai", { timeout: 10_000 }, async (t) => {
  const { dir, file } = script(t, SLOW)
  const abort = new AbortController()
  const reading = createExec({ file })(["js"], abort.signal)
  const pid = await childPid(dir)
  abort.abort()
  assert.equal((await reading).ok, false)
  await waitGone(pid)

  const quick = script(t, `touch "$DIR/pid"; echo 1 > "$DIR/pid"; sleep 0.2; echo '{"ok":true,"windowId":7}'`)
  const abortOpen = new AbortController()
  const opening = createExec({ file: quick.file })(["open", "https://a.example/"], abortOpen.signal)
  await childPid(quick.dir)
  abortOpen.abort()
  assert.deepEqual(await opening, { ok: true, windowId: 7 })
})
