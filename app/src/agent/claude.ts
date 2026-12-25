import Anthropic from "@anthropic-ai/sdk"
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod"
import type {
  BetaMessageParam, BetaTool, BetaToolResultBlockParam, MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages"
import { z } from "zod"
import { CANCELLED, correctionPrompt, failed, finish, invalidOutput, outOfTurns, readOutput, runToolByName } from "./types.ts"
import type { Agent, AgentEvent, FinalEvent, Task, Tool } from "./types.ts"

type Model = "claude-opus-5-6" | "claude-haiku-5-5"

export function createClaudeAgent({ model, client }: { model: Model; client?: Anthropic }): Agent {
  return {
    // The SDK finds the credentials itself. It is made here, so a failure to do so ends the run like any other.
    run: (task, tools, signal) => finish(work(model, () => client ??= new Anthropic(), task, tools, signal), signal),
  }
}

async function* work(model: Model, connect: () => Anthropic, task: Task, tools: Tool[], signal: AbortSignal): AsyncGenerator<AgentEvent, FinalEvent> {
  if (signal.aborted) return failed(CANCELLED)
  const client = connect()
  const messages: BetaMessageParam[] = [{ role: "user", content: task.prompt }]
  const params: MessageCreateParamsNonStreaming = {
    model,
    max_tokens: 16000,
    messages,
    tools: tools.map(describe),
    // The SDK's own conversion: the API answers 400 to parts of plain z.toJSONSchema, such as number limits.
    output_config: { effort: "medium", format: { type: "json_schema", schema: betaZodOutputFormat(task.output).schema } },
    // Haiku has no server-side fallback.
    ...(model === "claude-opus-5-6" && { fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] }),
  }
  let problem: string | undefined

  for (let turn = 1; turn <= task.maxTurns; turn++) {
    if (signal.aborted) return failed(CANCELLED)
    const response = await client.beta.messages.create(params, { signal })
    const { usage } = response
    yield {
      type: "usage",
      // input_tokens leaves out what was written to or read from the cache.
      inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
      outputTokens: usage.output_tokens,
    }
    if (signal.aborted) return failed(CANCELLED)

    if (response.stop_reason === "tool_use") {
      if (turn === task.maxTurns) break   // no turn is left to read the answers
      const answers: BetaToolResultBlockParam[] = []
      for (const block of response.content) {
        if (block.type !== "tool_use") continue
        if (signal.aborted) return failed(CANCELLED)
        yield { type: "tool", name: block.name, phase: "start" }
        const { text, isError } = await runToolByName(tools, block.name, block.input, signal)
        yield { type: "tool", name: block.name, phase: isError ? "error" : "end" }
        answers.push({ type: "tool_result", tool_use_id: block.id, content: text, is_error: isError })
      }
      if (answers.length === 0) return failed("Claude berhenti dengan tool_use tanpa memanggil alat")
      messages.push({ role: "assistant", content: response.content }, { role: "user", content: answers })
      continue
    }

    if (response.stop_reason !== "end_turn") {
      const details = response.stop_details
      const category = details?.type === "refusal" && details.category ? ` (${details.category})` : ""
      return failed(`Claude berhenti sebelum selesai: ${response.stop_reason}${category}`)
    }
    const output = await readOutput(task, response.content.findLast((block) => block.type === "text")?.text ?? "")
    if (output.ok) return { type: "result", value: output.value }
    if (problem !== undefined) return invalidOutput(output.problem)
    problem = output.problem
    // The API refuses a message without content.
    if (response.content.length > 0) messages.push({ role: "assistant", content: response.content })
    messages.push({ role: "user", content: correctionPrompt(problem) })
  }
  return outOfTurns(task.maxTurns, problem)
}

function describe({ name, description, input }: Tool): BetaTool {
  const schema = z.toJSONSchema(input, { io: "input" })
  if (schema.type !== "object") throw new Error(`argumen alat ${name} harus berupa objek`)
  return { name, description, input_schema: { ...schema, type: "object" } }
}
