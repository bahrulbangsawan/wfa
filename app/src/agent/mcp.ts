import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { z } from "zod"
import { reasonOf } from "./types.ts"
import type { Tool, ToolAnswer } from "./types.ts"

export interface ToolServer { url: string; token: string; close(): Promise<void> }

const Request = z.object({ id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.unknown().optional() })
const Call = z.object({ name: z.string(), arguments: z.unknown().optional() })

/** Offers the tools over MCP (streamable HTTP) on this Mac only, to whoever knows the token. */
export async function serveTools(tools: Tool[], call: (name: string, args: unknown) => Promise<ToolAnswer>): Promise<ToolServer> {
  const token = randomBytes(32).toString("hex")
  const listed = tools.map(({ name, description, input }) => ({ name, description, inputSchema: z.toJSONSchema(input, { io: "input" }) }))

  async function answer(method: string, params: unknown): Promise<object | undefined> {
    if (method === "initialize") return { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "wfa", version: "0.0.0" } }
    if (method === "ping") return {}
    if (method === "tools/list") return { tools: listed }
    if (method !== "tools/call") return undefined
    const { name, arguments: args } = Call.parse(params)
    const { text, isError } = await call(name, args ?? {})
    return { content: [{ type: "text", text }], isError }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.authorization !== `Bearer ${token}`) return void response.writeHead(401).end()
    if (request.method !== "POST") return void response.writeHead(405).end()
    let id: string | number | null = null
    let reply: object
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const message = Request.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      if (message.id === undefined) return void response.writeHead(202).end()
      id = message.id
      const result = await answer(message.method, message.params)
      reply = result ? { result } : { error: { code: -32601, message: `metode ${message.method} tidak ada` } }
    } catch (error) {
      reply = { error: { code: -32600, message: reasonOf(error) } }
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }))
  }

  const server = createServer((request, response) => void handle(request, response))
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    token,
    close: () => new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
