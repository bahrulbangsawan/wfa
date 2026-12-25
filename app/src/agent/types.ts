import { z } from "zod"

export interface Tool { name: string; description: string; input: z.ZodType; run(args: unknown, signal: AbortSignal): Promise<string> }
export interface Task { prompt: string; output: z.ZodType; maxTurns: number }
export type AgentEvent =
  | { type: "tool"; name: string; phase: "start" | "end" | "error" }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "result"; value: unknown }
  | { type: "failed"; reason: string }
export interface Agent { run(task: Task, tools: Tool[], signal: AbortSignal): AsyncIterable<AgentEvent> }

export type FinalEvent = Extract<AgentEvent, { type: "result" | "failed" }>
export type ToolAnswer = { text: string; isError: boolean }

export const CANCELLED = "dibatalkan"

/** The real cause of a failure, with anything that looks like a credential masked. */
export function reasonOf(error: unknown): string {
  const parts: string[] = []
  // "Connection failed" says little; what went wrong is often only in the cause.
  for (let next: unknown = error; next !== undefined && parts.length < 5; next = next instanceof Error ? next.cause : undefined) {
    const { code } = Object(next) as { code?: unknown }
    const part = next instanceof Error ? next.message || String(code ?? next.name) : String(next)
    if (!parts.some((known) => known.includes(part))) parts.push(part)
  }
  return parts.join(": ").replace(/\bsk-[\w-]{6,}/g, "sk-***").replace(/\bBearer\s+[^\s"',]+/gi, "Bearer ***")
}

/** Waits for the promise, but no longer than until the signal aborts. */
export async function abortable<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  const { promise: aborted, reject } = Promise.withResolvers<never>()
  const onAbort = () => reject(new Error(CANCELLED))
  signal.addEventListener("abort", onAbort, { once: true })
  if (signal.aborted) onAbort()
  try {
    return await Promise.race([promise, aborted])
  } finally {
    signal.removeEventListener("abort", onAbort)
  }
}

/** Every tool call of both agents goes through here. It never throws, and never runs a tool with invalid arguments or after an abort. */
export async function runTool(tool: Tool, raw: unknown, signal: AbortSignal): Promise<ToolAnswer> {
  try {
    const args = await abortable(tool.input.safeParseAsync(raw), signal)
    if (!args.success) {
      return { text: `Argumen untuk ${tool.name} tidak valid, alat tidak dijalankan:\n${z.prettifyError(args.error)}`, isError: true }
    }
    signal.throwIfAborted()
    return { text: await abortable(tool.run(args.data, signal), signal), isError: false }
  } catch (error) {
    return { text: `${tool.name} gagal: ${signal.aborted ? CANCELLED : reasonOf(error)}`, isError: true }
  }
}

export async function runToolByName(tools: Tool[], name: string, raw: unknown, signal: AbortSignal): Promise<ToolAnswer> {
  const tool = tools.find((candidate) => candidate.name === name)
  if (tool) return runTool(tool, raw, signal)
  return { text: `Alat "${name}" tidak ada. Yang tersedia: ${tools.map((t) => t.name).join(", ") || "tidak ada"}`, isError: true }
}

export async function readOutput(task: Task, text: string): Promise<{ ok: true; value: unknown } | { ok: false; problem: string }> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    return { ok: false, problem: `bukan JSON yang valid (${reasonOf(error)})` }
  }
  const parsed = await task.output.safeParseAsync(json)
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problem: z.prettifyError(parsed.error) }
}

export const correctionPrompt = (problem: string) =>
  `Jawaban terakhir tidak sesuai skema hasil: ${problem}\nPerbaiki, lalu balas hanya dengan JSON yang sesuai skema.`

export const failed = (reason: string): FinalEvent => ({ type: "failed", reason })
export const invalidOutput = (problem: string) => failed(`hasil tidak valid setelah diulang sekali: ${problem}`)
export const outOfTurns = (maxTurns: number, problem?: string) =>
  failed(`batas ${maxTurns} giliran tercapai sebelum ada hasil${problem ? ` yang valid: ${problem}` : ""}`)

/** Ends every run with exactly one final event, after the work has cleaned up, whatever went wrong. */
export async function* finish(work: AsyncGenerator<AgentEvent, FinalEvent>, signal: AbortSignal): AsyncGenerator<AgentEvent, void> {
  let final: FinalEvent
  try {
    final = yield* work
  } catch (error) {
    final = failed(signal.aborted ? CANCELLED : reasonOf(error))
  }
  yield final
}
