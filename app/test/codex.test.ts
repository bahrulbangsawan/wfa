import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { Codex } from "@openai/codex-sdk"
import type { CodexOptions, ThreadEvent, ThreadOptions, TurnOptions } from "@openai/codex-sdk"
import { z } from "zod"
import { createCodexAgent } from "../src/agent/codex.ts"
import type { CodexFactory } from "../src/agent/codex.ts"
import type { AgentEvent, Task, Tool } from "../src/agent/types.ts"

interface Answer { content: { type: string; text: string }[]; isError: boolean }
interface Session {
  options: CodexOptions
  thread: ThreadOptions
  /** Calls a tool the way the Codex process does: over the MCP server named in its config. */
  call(name: string, args: unknown): Promise<Answer>
  rpc(body: unknown, token?: string): Promise<Response>
}
type Turn = (session: Session, turn: TurnOptions) => AsyncGenerator<ThreadEvent>

const usage = { input_tokens: 100, cached_input_tokens: 80, cache_write_input_tokens: 0, output_tokens: 7, reasoning_output_tokens: 2 }
const say = (text: string): ThreadEvent => ({ type: "item.completed", item: { id: "m", type: "agent_message", text } })
const done: ThreadEvent = { type: "turn.completed", usage }
const answers = (text: string): Turn => async function* () { yield say(text); yield done }
const good = answers('{"title":"Perajin Data"}')

function fake(...turns: Turn[]) {
  const prompts: string[] = []
  const signals: (AbortSignal | undefined)[] = []
  const sessions: Session[] = []
  let threads = 0
  const codex: CodexFactory = (options) => ({
    startThread(thread = {}) {
      threads++
      const { url } = (options.config!.mcp_servers as { wfa: { url: string } }).wfa
      const rpc: Session["rpc"] = (body, token = options.env!.WFA_MCP_TOKEN) => fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
      const session: Session = {
        options, thread, rpc,
        async call(name, args) {
          const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
          return ((await response.json()) as { result: Answer }).result
        },
      }
      sessions.push(session)
      return {
        async runStreamed(input, turn = {}) {
          prompts.push(String(input))
          signals.push(turn.signal)
          const next = turns.shift()
          if (!next) throw new Error("giliran yang tidak diharapkan")
          return { events: next(session, turn) }
        },
      }
    },
  })
  return { codex, prompts, signals, sessions, threads: () => threads }
}

const task: Task = { prompt: "Baca lowongan", output: z.object({ title: z.string().min(3) }), maxTurns: 5 }
const live = () => new AbortController().signal

function pageRead(run: Tool["run"] = async () => "isi halaman") {
  const calls: unknown[] = []
  const tool: Tool = {
    name: "page_read", description: "Membaca halaman", input: z.object({ url: z.string() }),
    run: (args, signal) => { calls.push(args); return run(args, signal) },
  }
  return { tool, calls }
}

async function collect(events: AsyncIterable<AgentEvent>) {
  const all: AgentEvent[] = []
  for await (const event of events) all.push(event)
  const finals = all.filter((e) => e.type === "result" || e.type === "failed")
  assert.equal(finals.length, 1, "tepat satu event akhir")
  assert.equal(all.at(-1), finals[0])
  const final = finals[0]!
  return { all, final, reason: final.type === "failed" ? final.reason : "", phases: all.flatMap((e) => (e.type === "tool" ? [`${e.name} ${e.phase}`] : [])) }
}

const gone = (session: Session) => assert.equal(existsSync(dirname(session.thread.workingDirectory!)), false, "folder sementara dihapus")

test("argumen salah dibalas error dan alat tidak dijalankan", async () => {
  let answer: Answer | undefined
  const { codex } = fake(async function* (session) {
    answer = await session.call("page_read", { url: 3 })
    yield* good(session, {})
  })
  const { tool, calls } = pageRead()
  const { final, phases } = await collect(createCodexAgent({ codex }).run(task, [tool], live()))
  assert.equal(calls.length, 0)
  assert.equal(answer!.isError, true)
  assert.match(answer!.content[0]!.text, /url/)
  assert.deepEqual(phases, ["page_read start", "page_read error"])
  assert.deepEqual(final, { type: "result", value: { title: "Perajin Data" } })
})

test("dua panggilan sekaligus masing-masing mendapat jawabannya", async () => {
  let got: Answer[] = []
  const { codex } = fake(async function* (session) {
    got = await Promise.all(["x", "y"].map((url) => session.call("page_read", { url })))
    yield* good(session, {})
  })
  const { tool } = pageRead(async (args) => `isi ${(args as { url: string }).url}`)
  const { phases } = await collect(createCodexAgent({ codex }).run(task, [tool], live()))
  assert.deepEqual(got, ["x", "y"].map((url) => ({ content: [{ type: "text", text: `isi ${url}` }], isError: false })))
  assert.deepEqual(phases.toSorted(), ["page_read end", "page_read end", "page_read start", "page_read start"])
})

test("alat yang gagal dan alat yang tidak dikenal tetap dijawab", async () => {
  let got: Answer[] = []
  const { codex } = fake(async function* (session) {
    got = [await session.call("page_read", { url: "x" }), await session.call("submit", {})]
    yield* good(session, {})
  })
  const { tool } = pageRead(async () => { throw new Error("tab tertutup") })
  const { phases } = await collect(createCodexAgent({ codex }).run(task, [tool], live()))
  assert.deepEqual(got.map((a) => a.isError), [true, true])
  assert.match(got[0]!.content[0]!.text, /tab tertutup/)
  assert.match(got[1]!.content[0]!.text, /submit.*tidak ada/)
  assert.deepEqual(phases, ["page_read start", "page_read error", "submit start", "submit error"])
})

test("Codex hanya mendapat alat aplikasi, tanpa jaringan, di folder kosong yang lalu dihapus", async () => {
  const saved = process.env.CODEX_HOME
  const login = await mkdtemp(join(tmpdir(), "wfa-uji-"))
  await writeFile(join(login, "auth.json"), '{"uji":true}')
  await writeFile(join(login, "config.toml"), '[mcp_servers.lain]\nurl = "http://127.0.0.1:9"\n')
  process.env.CODEX_HOME = login
  try {
    let listed: unknown
    let refused = 0
    let turnOptions: TurnOptions = {}
    const { codex, sessions, threads } = fake(async function* (session, turn) {
      turnOptions = turn
      assert.deepEqual(readdirSync(session.thread.workingDirectory!), [])
      const home = session.options.env!.CODEX_HOME!
      assert.deepEqual(readdirSync(home), ["auth.json"], "pengaturan pengguna tidak ikut")
      assert.equal(session.options.env!.HOME, home, "skill pengguna di ~/.agents tidak ikut")
      assert.equal(readFileSync(join(home, "auth.json"), "utf8"), '{"uji":true}')
      refused = (await session.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "salah")).status
      listed = await (await session.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()
      yield* good(session, turn)
    })
    await collect(createCodexAgent({ codex }).run(task, [pageRead().tool], live()))
    const { options, thread } = sessions[0]!
    assert.equal(threads(), 1)
    assert.equal(thread.sandboxMode, "read-only")
    assert.equal(thread.networkAccessEnabled, false)
    assert.equal(thread.skipGitRepoCheck, true)
    assert.equal(thread.webSearchMode, "disabled")
    assert.equal((options.config!.features as { shell_tool: boolean }).shell_tool, false)
    assert.equal(JSON.stringify(options.config).includes(options.env!.WFA_MCP_TOKEN!), false, "token tidak lewat argumen proses")
    assert.equal(refused, 401)
    const { tools } = (listed as { result: { tools: { name: string; inputSchema: { required: string[] } }[] } }).result
    assert.deepEqual(tools.map((t) => [t.name, t.inputSchema.required]), [["page_read", ["url"]]])
    assert.deepEqual((turnOptions.outputSchema as { required: string[] }).required, ["title"])
    gone(sessions[0]!)
    assert.equal(existsSync(join(login, "auth.json")), true, "login pengguna tetap ada")
  } finally {
    if (saved === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = saved
    await rm(login, { recursive: true })
  }
})

test("hasil salah diulang sekali di thread yang sama, lalu failed", async () => {
  const fixed = fake(answers("bukan json"), good)
  assert.equal((await collect(createCodexAgent({ codex: fixed.codex }).run(task, [], live()))).final.type, "result")
  assert.equal(fixed.threads(), 1)
  assert.match(fixed.prompts[1]!, /JSON/)

  const wrong = fake(answers('{"title":"x"}'), answers('{"title":"x"}'), good)
  assert.match((await collect(createCodexAgent({ codex: wrong.codex }).run(task, [], live()))).reason, /title/)
  assert.equal(wrong.prompts.length, 2)
})

test("maxTurns membatasi giliran, termasuk perbaikan hasil", async () => {
  const { codex, prompts } = fake(answers("{}"), good)
  const { reason } = await collect(createCodexAgent({ codex }).run({ ...task, maxTurns: 1 }, [], live()))
  assert.match(reason, /1 giliran.*title/s)
  assert.equal(prompts.length, 1)
})

test("abort menghentikan alat, giliran, dan membersihkan folder", async () => {
  const stop = new AbortController()
  let seen: AbortSignal | undefined
  const { codex, prompts, signals, sessions } = fake(async function* (session) {
    void session.call("page_read", { url: "x" }).catch(() => {})
    await new Promise(() => {})   // a process that does not react to the abort
    yield done
  })
  const { tool, calls } = pageRead((_args, signal) => { seen = signal; stop.abort(); return new Promise(() => {}) })
  const { reason, phases } = await collect(createCodexAgent({ codex }).run(task, [tool], stop.signal))
  assert.match(reason, /dibatalkan/)
  assert.equal(seen?.aborted, true)
  assert.equal(signals[0]?.aborted, true)
  assert.equal(calls.length, 1)
  assert.equal(prompts.length, 1)
  assert.deepEqual(phases, ["page_read start", "page_read error"])
  gone(sessions[0]!)
  await assert.rejects(sessions[0]!.call("page_read", { url: "y" }), "server alat sudah tutup")
  assert.equal(calls.length, 1)

  assert.match((await collect(createCodexAgent({ codex }).run(task, [tool], stop.signal))).reason, /dibatalkan/)
  assert.equal(prompts.length, 1)
})

test("alat yang masih berjalan saat giliran selesai diakhiri sebelum hasil", async () => {
  const { tool } = pageRead(() => new Promise(() => {}))
  let started = () => {}
  const running = new Promise<void>((resolve) => { started = resolve })
  const { codex } = fake(async function* (session) {
    void session.call("page_read", { url: "x" }).catch(() => {})
    await running
    yield* good(session, {})
  })
  const slow: Tool = { ...tool, run: (args, signal) => { started(); return tool.run(args, signal) } }
  const { final, phases } = await collect(createCodexAgent({ codex }).run(task, [slow], live()))
  assert.equal(final.type, "result")
  assert.deepEqual(phases, ["page_read start", "page_read error"])
})

test("kegagalan Codex menjadi failed dengan sebabnya", async () => {
  const cases: [Turn, RegExp][] = [
    [async function* () { yield { type: "turn.failed", error: { message: "kuota habis" } } }, /kuota habis/],
    [async function* () { yield say("x"); throw new Error("Codex Exec exited with code 1: belum login sk-rahasia123456") }, /belum login/],
    [async function* () { yield { type: "error", message: "stream terputus" } }, /stream terputus/],
  ]
  for (const [turn, expected] of cases) {
    const { codex, prompts, sessions } = fake(turn)
    const { reason } = await collect(createCodexAgent({ codex }).run(task, [], live()))
    assert.match(reason, expected)
    assert.doesNotMatch(reason, /rahasia/)
    assert.equal(prompts.length, 1)
    gone(sessions[0]!)
  }
  const broken: CodexFactory = () => { throw new Error("Unable to locate Codex CLI binaries") }
  assert.match((await collect(createCodexAgent({ codex: broken }).run(task, [], live()))).reason, /Unable to locate/)
})

test("sambungan ulang bukan kegagalan, dan komentar bukan hasil", async () => {
  const { codex } = fake(async function* () {
    yield { type: "error", message: "Reconnecting... 2/5" }
    yield say('{"title":"Perajin Data"}')
    yield { type: "item.completed", item: { id: "c", type: "agent_message", phase: "commentary", text: "Selesai" } }
    yield done
  })
  const { all, final } = await collect(createCodexAgent({ codex }).run(task, [], live()))
  assert.equal(final.type, "result")
  assert.deepEqual(all[0], { type: "usage", inputTokens: 100, outputTokens: 7 })
})

test("berhenti membaca lebih awal membersihkan proses, server, dan folder", async () => {
  const { codex, signals, sessions } = fake(async function* () { yield done; await new Promise(() => {}) })
  for await (const event of createCodexAgent({ codex }).run(task, [], live())) {
    assert.equal(event.type, "usage")
    break
  }
  assert.equal(signals[0]?.aborted, true)
  gone(sessions[0]!)
  await assert.rejects(sessions[0]!.call("page_read", { url: "x" }))
})

test("token dihitung per giliran, walau Codex melaporkan jumlah satu thread", async () => {
  const total = (input_tokens: number, output_tokens: number): ThreadEvent => ({ type: "turn.completed", usage: { ...usage, input_tokens, output_tokens } })
  const { codex } = fake(
    async function* () { yield say("{}"); yield total(200, 20) },
    async function* () { yield say('{"title":"Perajin Data"}'); yield total(300, 25) },
  )
  const { all } = await collect(createCodexAgent({ codex }).run(task, [], live()))
  assert.deepEqual(all.slice(0, 2), [{ type: "usage", inputTokens: 200, outputTokens: 20 }, { type: "usage", inputTokens: 100, outputTokens: 5 }])
})

test("dengan SDK asli, proses yang lambat berhenti tidak menjatuhkan aplikasi", async () => {
  // Aborting the SDK's signal once it has let go of its process, but before that process is gone, is an uncaught error.
  const folder = await mkdtemp(join(tmpdir(), "wfa-uji-"))
  const cli = join(folder, "codex")
  try {
    await writeFile(cli, `#!${process.execPath}
process.on("SIGTERM", () => setTimeout(() => process.exit(), 200))
setInterval(() => {}, 1000)
console.log(JSON.stringify({ type: "turn.failed", error: { message: "kunci ditolak" } }))
`, { mode: 0o755 })
    const agent = createCodexAgent({ codex: (options) => new Codex({ ...options, codexPathOverride: cli }) })
    assert.match((await collect(agent.run(task, [], live()))).reason, /kunci ditolak/)
    assert.match((await collect(agent.run(task, [], AbortSignal.timeout(20)))).reason, /dibatalkan/)
  } finally {
    await rm(folder, { recursive: true })
  }
})

test("putaran alat Codex dihitung sebagai panggilan model", async () => {
  let refused: Answer | undefined
  const { codex, prompts, signals, sessions } = fake(async function* (session, turn) {
    for (let i = 0; i < 200 && !turn.signal!.aborted; i++) refused = await session.call("page_read", { url: `${i}` })
    yield* good(session, turn)
  })
  const { tool, calls } = pageRead()
  const { reason, phases } = await collect(createCodexAgent({ codex }).run({ ...task, maxTurns: 3 }, [tool], live()))
  assert.match(reason, /batas 3 giliran/)
  assert.equal(calls.length, 2, "panggilan yang jawabannya tidak akan terbaca tidak dijalankan")
  assert.equal(phases.length, 4)
  assert.equal(refused!.isError, true)
  assert.match(refused!.content[0]!.text, /batas 3 giliran/)
  assert.equal(prompts.length, 1)
  assert.equal(signals[0]!.aborted, true)
  gone(sessions[0]!)
})

test("maxTurns 1 tidak menyisakan giliran untuk alat", async () => {
  const { codex } = fake(async function* (session, turn) {
    await session.call("page_read", { url: "x" })
    yield* good(session, turn)
  })
  const { tool, calls } = pageRead()
  const { all, reason } = await collect(createCodexAgent({ codex }).run({ ...task, maxTurns: 1 }, [tool], live()))
  assert.match(reason, /batas 1 giliran/)
  assert.equal(calls.length, 0)
  assert.equal(all.length, 1)
})

test("panggilan bersamaan satu putaran, dan tugas yang pas dengan batasnya berhasil", async () => {
  const pair = (session: Session) => Promise.all(["x", "y", "z"].map((url) => session.call("page_read", { url })))
  const slow = () => pageRead(() => new Promise((resolve) => setTimeout(resolve, 20, "isi")))
  const exact: Turn[] = [
    async function* (session) { await pair(session); await pair(session); yield say("{}"); yield done },
    good,
  ]
  // First turn, two rounds, one correction.
  const fits = slow()
  assert.equal((await collect(createCodexAgent({ codex: fake(...exact).codex }).run({ ...task, maxTurns: 4 }, [fits.tool], live()))).final.type, "result")
  assert.equal(fits.calls.length, 6)

  const over = slow()
  const { codex, prompts } = fake(...exact)
  assert.match((await collect(createCodexAgent({ codex }).run({ ...task, maxTurns: 3 }, [over.tool], live()))).reason, /3 giliran.*title/s)
  assert.equal(prompts.length, 1)
})

test("panggilan Codex berjalan satu per satu, sesuai urutan datangnya", async () => {
  let active = 0
  let most = 0
  const { tool, calls } = pageRead(async (args) => {
    most = Math.max(most, ++active)
    await new Promise((resolve) => setTimeout(resolve, 20))
    active--
    if ((args as { url: string }).url === "x") throw new Error("tab tertutup")
    return "isi"
  })
  let got: Answer[] = []
  const { codex } = fake(async function* (session, turn) {
    const first = session.call("page_read", { url: "x" })
    await new Promise((resolve) => setTimeout(resolve, 10))
    got = await Promise.all([first, session.call("page_read", { url: "y" })])
    yield* good(session, turn)
  })
  const { phases } = await collect(createCodexAgent({ codex }).run(task, [tool], live()))
  assert.equal(most, 1)
  assert.deepEqual(calls, [{ url: "x" }, { url: "y" }])
  assert.deepEqual(got.map((answer) => answer.isError), [true, false])
  assert.deepEqual(phases, ["page_read start", "page_read error", "page_read start", "page_read end"])
})

for (const end of ["abort", "hasil"] as const) {
  test(`panggilan yang masih antre tidak dimulai setelah ${end}`, async () => {
    const stop = new AbortController()
    let got: Promise<Answer[]> | undefined
    const { codex } = fake(async function* (session, turn) {
      got = Promise.all(["x", "y"].map((url) => session.call("page_read", { url })))
      got.catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 50))   // one runs, one waits
      if (end === "abort") {
        stop.abort()
        await got
      }
      yield* good(session, turn)
    })
    const { tool, calls } = pageRead(() => new Promise(() => {}))
    const { final, phases } = await collect(createCodexAgent({ codex }).run(task, [tool], stop.signal))
    assert.equal(final.type, end === "abort" ? "failed" : "result")
    assert.equal(calls.length, 1)
    assert.deepEqual(phases, ["page_read start", "page_read error"])
    assert.deepEqual((await got!).map((answer) => answer.isError), [true, true], "keduanya tetap dijawab")
  })
}

test("Codex tidak menerima variabel lingkungan yang tidak dibutuhkannya", async () => {
  const added = {
    ANTHROPIC_API_KEY: "rahasia-anthropic", WFA_UJI_LAIN: "rahasia-lain", CODEX_API_KEY: "kunci-codex",
    HTTPS_PROXY: "http://proxy.example:8080", LC_ALL: "id_ID.UTF-8", NO_PROXY: "intranet.example",
  }
  const saved = Object.fromEntries(Object.keys(added).map((name) => [name, process.env[name]]))
  Object.assign(process.env, added)
  try {
    const { codex, sessions } = fake(good)
    await collect(createCodexAgent({ codex }).run(task, [], live()))
    const env = sessions[0]!.options.env!
    assert.equal(JSON.stringify(env).includes("rahasia"), false)
    assert.equal(env.ANTHROPIC_API_KEY, undefined)
    assert.equal(env.WFA_UJI_LAIN, undefined)
    assert.equal(env.PATH, process.env.PATH)
    assert.equal(env.CODEX_API_KEY, "kunci-codex")
    assert.equal(env.HTTPS_PROXY, added.HTTPS_PROXY)
    assert.equal(env.LC_ALL, added.LC_ALL)
    // Through a proxy, the tool server would be out of reach and its token would leave this Mac.
    assert.equal(env.NO_PROXY, "intranet.example,127.0.0.1")
    assert.equal(env.no_proxy, env.NO_PROXY)
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test("folder sementara tetap hilang walau Codex menulis lagi saat dihentikan", async () => {
  const folder = await mkdtemp(join(tmpdir(), "wfa-uji-"))
  const cli = join(folder, "codex")
  const homes = join(folder, "homes")
  try {
    // The real Codex makes its lock folder again on the way out. The second kind does not leave at all.
    for (const exit of ["process.exit()", ""]) {
      await writeFile(cli, `#!${process.execPath}
const fs = require("node:fs")
const home = process.env.CODEX_HOME
fs.writeFileSync(${JSON.stringify(homes)}, home)
process.on("SIGTERM", () => setTimeout(() => { fs.mkdirSync(home + "/locks", { recursive: true }); ${exit} }, 300))
setInterval(() => {}, 1000)
console.log(JSON.stringify({ type: "turn.failed", error: { message: "kunci ditolak" } }))
`, { mode: 0o755 })
      const agent = createCodexAgent({ codex: (options) => new Codex({ ...options, codexPathOverride: cli }) })
      assert.match((await collect(agent.run(task, [], live()))).reason, /kunci ditolak/)
      await new Promise((resolve) => setTimeout(resolve, 500))
      assert.equal(existsSync(dirname(readFileSync(homes, "utf8"))), false)
    }
  } finally {
    await rm(folder, { recursive: true })
  }
})
