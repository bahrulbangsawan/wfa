import assert from "node:assert/strict"
import { test } from "node:test"
import Anthropic from "@anthropic-ai/sdk"
import type {
  BetaMessage, BetaMessageParam, BetaStopReason, MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages"
import { z } from "zod"
import { createClaudeAgent } from "../src/agent/claude.ts"
import type { AgentEvent, Task, Tool } from "../src/agent/types.ts"

type Content = BetaMessage["content"]
type Reply = BetaMessage | Error | ((signal: AbortSignal) => Promise<BetaMessage>)

const call = (id: string, name: string, input: unknown): Content[number] => ({ type: "tool_use", id, name, input })
const say = (text: string): Content[number] => ({ type: "text", text, citations: null })
const reply = (stop_reason: BetaStopReason, ...content: Content): BetaMessage => ({
  id: "msg_uji", type: "message", role: "assistant", model: "claude-opus-5-6", container: null, content,
  context_management: null, diagnostics: null, stop_details: null, stop_reason, stop_sequence: null,
  usage: {
    input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 85, output_tokens: 7,
    cache_creation: null, fallback_credit: null, inference_geo: null, iterations: null,
    output_tokens_details: null, server_tool_use: null, service_tier: null, speed: null,
  },
})

/** The real SDK client over a fake network, so requests and replies keep their real shape. */
function fake(...replies: Reply[]) {
  const requests: { body: MessageCreateParamsNonStreaming; beta: string | null }[] = []
  const client = new Anthropic({
    apiKey: "kunci-palsu",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as MessageCreateParamsNonStreaming
      requests.push({ body, beta: new Headers(init?.headers).get("anthropic-beta") })
      const next = replies.shift()
      if (!next) throw new Error("panggilan model yang tidak diharapkan")
      if (next instanceof Error) throw next
      return Response.json(typeof next === "function" ? await next(init!.signal!) : next)
    },
  })
  return { client, requests }
}

const task: Task = { prompt: "Baca lowongan", output: z.object({ title: z.string().min(3) }), maxTurns: 5 }
const good = reply("end_turn", say('{"title":"Perajin Data"}'))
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

const results = (message: BetaMessageParam | undefined) => {
  assert.equal(message?.role, "user")
  assert.ok(Array.isArray(message.content))
  return message.content.map((block) => {
    assert.ok(block.type === "tool_result")
    return { id: block.tool_use_id, text: String(block.content), isError: block.is_error ?? false }
  })
}

test("argumen salah dibalas error dan alat tidak dijalankan", async () => {
  const { client, requests } = fake(reply("tool_use", call("a", "page_read", { url: 3 })), good)
  const { tool, calls } = pageRead()
  const { final, phases } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [tool], live()))
  assert.equal(calls.length, 0)
  const [answer] = results(requests[1]!.body.messages.at(-1))
  assert.equal(answer!.id, "a")
  assert.equal(answer!.isError, true)
  assert.match(answer!.text, /url/)
  assert.deepEqual(phases, ["page_read start", "page_read error"])
  assert.deepEqual(final, { type: "result", value: { title: "Perajin Data" } })
})

test("dua panggilan sekaligus dijawab dalam satu pesan", async () => {
  const first = reply("tool_use", say("Saya baca dulu"), call("a", "page_read", { url: "x" }), call("b", "page_read", { url: "y" }))
  const { client, requests } = fake(first, good)
  const { tool } = pageRead(async (args) => `isi ${(args as { url: string }).url}`)
  const { phases } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [tool], live()))
  const { messages } = requests[1]!.body
  assert.equal(messages.length, 3)
  assert.deepEqual(messages[0], requests[0]!.body.messages[0], "riwayat hanya ditambah")
  assert.deepEqual(messages[1], { role: "assistant", content: first.content }, "isi balasan dikembalikan utuh")
  assert.deepEqual(results(messages[2]), [{ id: "a", text: "isi x", isError: false }, { id: "b", text: "isi y", isError: false }])
  assert.deepEqual(phases, ["page_read start", "page_read end", "page_read start", "page_read end"])
})

test("alat yang gagal dan alat yang tidak dikenal tetap dijawab", async () => {
  const { client, requests } = fake(reply("tool_use", call("a", "page_read", { url: "x" }), call("b", "submit", {})), good)
  const { tool } = pageRead(async () => { throw new Error("tab tertutup") })
  const { final, phases } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [tool], live()))
  const [failed, unknown] = results(requests[1]!.body.messages.at(-1))
  assert.match(failed!.text, /tab tertutup/)
  assert.equal(failed!.isError, true)
  assert.match(unknown!.text, /submit.*tidak ada/)
  assert.equal(unknown!.isError, true)
  assert.deepEqual(phases, ["page_read start", "page_read error", "submit start", "submit error"])
  assert.equal(final.type, "result")
})

for (const stop of ["max_tokens", "refusal", "schema_enforcement_failed", "pause_turn", "model_context_window_exceeded"] as const) {
  test(`alat tidak dijalankan bila stop_reason ${stop}`, async () => {
    const { client, requests } = fake(reply(stop, call("a", "page_read", { url: "x" })))
    const { tool, calls } = pageRead()
    const { reason } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [tool], live()))
    assert.match(reason, new RegExp(stop))
    assert.equal(calls.length, 0)
    assert.equal(requests.length, 1)
  })
}

test("hasil salah diulang sekali, lalu diterima", async () => {
  const { client, requests } = fake(reply("end_turn", say("bukan json")), good)
  const { final } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [], live()))
  assert.equal(final.type, "result")
  assert.equal(requests[1]!.body.messages.length, 3)
  assert.match(JSON.stringify(requests[1]!.body.messages[2]), /JSON/)
})

test("hasil salah dua kali menjadi failed", async () => {
  const wrong = reply("end_turn", say('{"title":"x"}'))
  const { client, requests } = fake(wrong, wrong, good)
  const { reason } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [], live()))
  assert.match(reason, /title/)
  assert.equal(requests.length, 2)
})

test("balasan kosong tidak membuat pesan asisten kosong", async () => {
  const { client, requests } = fake(reply("end_turn"), good)
  const { final } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [], live()))
  assert.equal(final.type, "result")
  assert.ok(requests[1]!.body.messages.every((message) => message.content?.length))
})

test("maxTurns menghitung panggilan model, termasuk perbaikan hasil", async () => {
  const again = () => reply("tool_use", call("a", "page_read", { url: "x" }))
  const looping = fake(again(), again(), again())
  const { tool, calls } = pageRead()
  const loop = await collect(createClaudeAgent({ model: "claude-opus-5-6", client: looping.client }).run({ ...task, maxTurns: 2 }, [tool], live()))
  assert.match(loop.reason, /2 giliran/)
  assert.equal(looping.requests.length, 2)
  assert.equal(calls.length, 1, "alat di giliran terakhir tidak ada gunanya lagi")

  const wrong = fake(reply("end_turn", say("{}")), good)
  const correction = await collect(createClaudeAgent({ model: "claude-opus-5-6", client: wrong.client }).run({ ...task, maxTurns: 1 }, [], live()))
  assert.match(correction.reason, /1 giliran.*title/s)
  assert.equal(wrong.requests.length, 1)
})

test("abort saat alat berjalan menghentikan alat dan loop", async () => {
  const stop = new AbortController()
  let seen: AbortSignal | undefined
  // A tool that ignores its signal must not hold up the end either.
  const { tool, calls } = pageRead((_args, signal) => { seen = signal; stop.abort(); return new Promise(() => {}) })
  const { client, requests } = fake(reply("tool_use", call("a", "page_read", { url: "x" }), call("b", "page_read", { url: "y" })), good)
  const { reason, phases } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [tool], stop.signal))
  assert.match(reason, /dibatalkan/)
  assert.equal(seen?.aborted, true)
  assert.equal(calls.length, 1)
  assert.equal(requests.length, 1)
  assert.deepEqual(phases, ["page_read start", "page_read error"])
})

test("abort sampai ke permintaan yang sedang berjalan, dan sebelum mulai tidak ada panggilan", async () => {
  const stop = new AbortController()
  const { client, requests } = fake((signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
    stop.abort()
  }))
  const agent = createClaudeAgent({ model: "claude-opus-5-6", client })
  assert.match((await collect(agent.run(task, [], stop.signal))).reason, /dibatalkan/)
  assert.match((await collect(agent.run(task, [], stop.signal))).reason, /dibatalkan/)
  assert.equal(requests.length, 1)
})

test("kegagalan jaringan menjadi failed dengan sebabnya", async () => {
  const { client } = fake(new Error("kabel putus"))
  const { reason } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [], live()))
  assert.match(reason, /kabel putus/)
  assert.doesNotMatch(reason, /kunci-palsu/)
})

test("permintaan memakai pengaturan yang ditetapkan, dan token cache ikut dihitung", async () => {
  const { tool } = pageRead()
  const output = z.object({ title: z.string(), salary: z.int().min(0) })
  const done = reply("end_turn", say('{"title":"Perajin","salary":1}'))
  const opus = fake(done)
  const { all } = await collect(createClaudeAgent({ model: "claude-opus-5-6", client: opus.client }).run({ ...task, output }, [tool], live()))
  assert.deepEqual(all[0], { type: "usage", inputTokens: 100, outputTokens: 7 })
  const { body, beta } = opus.requests[0]!
  assert.equal(body.model, "claude-opus-5-6")
  assert.equal(body.max_tokens, 16000)
  assert.equal(body.output_config?.effort, "medium")
  assert.equal(body.fallbacks, "default")
  assert.equal(beta, "server-side-fallback-2026-07-01")
  assert.deepEqual(body.tools?.map((t) => "name" in t && t.name), ["page_read"])
  const format = body.output_config?.format
  assert.equal(format?.type, "json_schema")
  assert.deepEqual(format?.schema.required, ["title", "salary"])
  assert.equal(format?.schema.additionalProperties, false)
  // The API answers 400 to numeric limits, and z.int() always has them.
  assert.equal("maximum" in (format!.schema.properties as { salary: object }).salary, false)

  const haiku = fake(done)
  await collect(createClaudeAgent({ model: "claude-haiku-5-5", client: haiku.client }).run({ ...task, output }, [], live()))
  assert.equal(haiku.requests[0]!.body.fallbacks, undefined)
  assert.equal(haiku.requests[0]!.beta, null)
  assert.equal(haiku.requests[0]!.body.output_config?.effort, "medium")
})

test("berhenti membaca lebih awal tidak memulai panggilan baru", async () => {
  const { client, requests } = fake(reply("tool_use", call("a", "page_read", { url: "x" })), good)
  const { tool, calls } = pageRead()
  for await (const event of createClaudeAgent({ model: "claude-opus-5-6", client }).run(task, [tool], live())) {
    if (event.type === "tool") break
  }
  assert.equal(calls.length, 0)
  assert.equal(requests.length, 1)
})
