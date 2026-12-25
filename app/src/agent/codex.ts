import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { Codex } from "@openai/codex-sdk"
import type { CodexOptions, Thread, ThreadOptions, Usage } from "@openai/codex-sdk"
import { z } from "zod"
import { serveTools } from "./mcp.ts"
import { CANCELLED, abortable, correctionPrompt, failed, finish, invalidOutput, outOfTurns, readOutput, runToolByName } from "./types.ts"
import type { Agent, AgentEvent, FinalEvent, Task, Tool } from "./types.ts"

type CodexThread = Pick<Thread, "runStreamed">
/** The SDK takes tools only as configuration of a new Codex, so a run needs a way to make one, not a finished one. */
export type CodexFactory = (options: CodexOptions) => { startThread(options?: ThreadOptions): CodexThread }

const TOKEN = "WFA_MCP_TOKEN"

export function createCodexAgent({ codex = (options) => new Codex(options) }: { codex?: CodexFactory } = {}): Agent {
  return { run: (task, tools, signal) => finish(work(codex, task, tools, signal), signal) }
}

async function* work(create: CodexFactory, task: Task, tools: Tool[], signal: AbortSignal): AsyncGenerator<AgentEvent, FinalEvent> {
  if (signal.aborted) return failed(CANCELLED)
  const stop = new AbortController()
  const running = AbortSignal.any([signal, stop.signal])

  // Tool calls arrive over HTTP while Codex streams its own events. Both end up in this one list.
  const waiting: AgentEvent[] = []
  let wake = () => {}
  const emit = (event: AgentEvent) => { waiting.push(event); wake() }
  const calls = new Set<Promise<unknown>>()
  let queue: Promise<unknown> = Promise.resolve()

  // Codex does not report its model calls, so they are counted from outside: one for each turn we start, and one for
  // each round of tool calls, to read the answers. Calls made at the same time are one round.
  let modelCalls = 0
  let problem: string | undefined
  let outOfCalls = false

  const folder = await mkdtemp(join(tmpdir(), "wfa-codex-"))
  let server: Awaited<ReturnType<typeof serveTools>> | undefined
  try {
    const home = join(folder, "home")
    const workspace = join(folder, "work")
    await mkdir(home)
    await mkdir(workspace)
    // A home of its own, as both CODEX_HOME and HOME, keeps out the user's MCP servers, plugins and instructions, and
    // the skills in ~/.agents. It also lets the transcript be deleted. Only the login is shared; as a link, so that a renewed login reaches the user's own file.
    const login = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json")
    if (existsSync(login)) await symlink(login, join(home, "auth.json"))

    server = await serveTools(tools, (name, args) => {
      const refuse = (text: string) => Promise.resolve({ text, isError: true })
      if (running.aborted) return refuse(CANCELLED)
      if (calls.size === 0) {
        if (modelCalls >= task.maxTurns) {
          outOfCalls = true
          stop.abort()
          return refuse(`batas ${task.maxTurns} giliran tercapai, alat tidak dijalankan`)
        }
        modelCalls++
      }
      // One at a time, as with Claude.
      const call = queue.then(async () => {
        if (running.aborted) return refuse(CANCELLED)
        emit({ type: "tool", name, phase: "start" })
        const answer = await runToolByName(tools, name, args, running)
        emit({ type: "tool", name, phase: answer.isError ? "error" : "end" })
        return answer
      })
      queue = call
      calls.add(call)
      void call.finally(() => calls.delete(call))
      return call
    })

    const thread = create({
      env: { ...inherited(), HOME: home, CODEX_HOME: home, [TOKEN]: server.token },
      config: {
        mcp_servers: {
          wfa: {
            url: server.url,
            bearer_token_env_var: TOKEN,
            required: true,                          // without its tools, a run must fail
            default_tools_approval_mode: "approve",  // otherwise every call is refused, as nobody can be asked
            tool_timeout_sec: 3600,                  // the default of 60 would cut off a tool that waits for the user
          },
        },
        // Codex brings tools of its own. Off with those that run commands, read files or reach the user's accounts.
        features: { shell_tool: false, view_image: false, image_generation: false, apps: false, plugins: false, goals: false },
        agents: { enabled: false },
      },
    }).startThread({
      sandboxMode: "read-only",
      networkAccessEnabled: false,
      webSearchMode: "disabled",
      approvalPolicy: "never",
      skipGitRepoCheck: true,
      workingDirectory: workspace,
    })

    // Codex reports the total of the thread after each turn.
    let counted = { input: 0, output: 0 }
    const onUsage = ({ input_tokens: input, output_tokens: output }: Usage) => {
      emit({ type: "usage", inputTokens: input - counted.input, outputTokens: output - counted.output })
      counted = { input, output }
    }
    const outputSchema = z.toJSONSchema(task.output)
    const converse = async (): Promise<FinalEvent> => {
      let prompt = task.prompt
      while (modelCalls < task.maxTurns) {
        modelCalls++
        const output = await readOutput(task, await runTurn(thread, prompt, outputSchema, running, onUsage))
        if (output.ok) return { type: "result", value: output.value }
        if (problem !== undefined) return invalidOutput(output.problem)
        problem = output.problem
        prompt = correctionPrompt(problem)
      }
      return outOfTurns(task.maxTurns, problem)
    }

    let settled = false
    const conversation = converse().finally(async () => {
      // Codex is done. A tool it left running gets stopped and reported before the final event.
      stop.abort()
      await Promise.allSettled(calls)
      settled = true
      wake()
    })
    conversation.catch(() => {})   // read below, and not at all when the consumer stops early
    while (true) {
      while (waiting.length > 0) yield waiting.shift()!
      if (settled) break
      await new Promise<void>((resolve) => { wake = resolve })
    }
    if (signal.aborted) return failed(CANCELLED)
    if (outOfCalls) return outOfTurns(task.maxTurns, problem)
    return await conversation
  } finally {
    stop.abort()
    await server?.close()
    await processesGone(basename(folder))
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

/** One turn: sends the prompt and returns the final message. */
async function runTurn(thread: CodexThread, prompt: string, outputSchema: unknown, signal: AbortSignal, onUsage: (total: Usage) => void): Promise<string> {
  signal.throwIfAborted()
  // The SDK gets a signal that is cut loose as soon as the turn is over. It passes the signal to its process but then
  // drops the process's listeners, so an abort before the process has exited would crash the whole app.
  const turn = new AbortController()
  const onAbort = () => turn.abort()
  signal.addEventListener("abort", onAbort, { once: true })
  const { events } = await thread.runStreamed(prompt, { outputSchema, signal: turn.signal })
  let text = ""
  let completed = false
  let lastError = ""
  try {
    while (true) {
      const { done, value: event } = await abortable(events.next(), signal)
      if (done) break
      if (event.type === "turn.failed") throw new Error(`Codex gagal: ${event.error.message}`)
      // Codex also reports each attempt to reconnect this way, so an error alone does not end the turn.
      if (event.type === "error") lastError = event.message
      if (event.type === "item.completed" && event.item.type === "agent_message" && event.item.phase !== "commentary") text = event.item.text
      if (event.type === "turn.completed") {
        completed = true
        onUsage(event.usage)
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort)
    // Gives the process a moment to exit. One that does not react must not hold up the run.
    await Promise.race([events.return(undefined).catch(() => {}), sleep(2000, undefined, { ref: false })])
  }
  if (!completed) throw new Error(`Codex berhenti sebelum selesai${lastError && `: ${lastError}`}`)
  return text
}

/**
 * Waits until no process has the folder in its arguments, and kills one that does not leave. The SDK does not say when
 * its process has exited, and a Codex on its way out makes its folder again if that is already gone.
 */
async function processesGone(folder: string): Promise<void> {
  const found = (command: string, ...args: string[]) =>
    new Promise<boolean>((resolve) => { execFile(command, [...args, "-f", folder], (error) => resolve(!error)) })
  const deadline = Date.now() + 3000
  while (await found("pgrep")) {
    if (Date.now() > deadline) {
      await found("pkill", "-KILL")
      return
    }
    await sleep(50)
  }
}

// What Codex needs to run, sign in and reach the network. Everything else, such as keys of other services, stays here.
const PASSED_ON = new Set([
  "PATH", "TMPDIR", "LANG", "LANGUAGE", "TZ",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "CODEX_CA_CERTIFICATE",
  "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_API_KEY",
])

function inherited(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && (PASSED_ON.has(name.toUpperCase()) || name.startsWith("LC_"))) env[name] = value
  }
  // The tool server is on this Mac. A proxy could not reach it, and would see its token.
  const direct = [process.env.NO_PROXY ?? process.env.no_proxy, "127.0.0.1"].filter(Boolean).join(",")
  return { ...env, NO_PROXY: direct, no_proxy: direct }
}
