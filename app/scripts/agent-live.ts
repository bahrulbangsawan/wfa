// Runs one agent for real on a fictional job page: node scripts/agent-live.ts claude|codex
// This uses the account, and the money, of whoever runs it.
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { createClaudeAgent } from "../src/agent/claude.ts"
import { createCodexAgent } from "../src/agent/codex.ts"
import type { Agent, Task, Tool } from "../src/agent/types.ts"

const LIMIT_MS = 5 * 60_000

export const JOB = {
  title: "Perajin Data Senior",
  location: "Kota Rekaan, Negeri Contoh",
  requirements: ["Lima tahun merawat basis data relasional", "Terbiasa menulis TypeScript", "Bisa menjelaskan hal rumit dengan sederhana"],
}

const PAGE = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><title>${JOB.title} | PT Contoh Fiktif</title></head>
<body>
<nav><a href="/">Beranda</a> <a href="/karier">Karier</a></nav>
<main>
<h1>${JOB.title}</h1>
<p>Lokasi: <span>${JOB.location}</span></p>
<p>PT Contoh Fiktif membuat perkakas untuk perpustakaan yang tidak pernah ada.</p>
<h2>Syarat</h2>
<ul>${JOB.requirements.map((text) => `<li>${text}</li>`).join("")}</ul>
<h2>Yang kami tawarkan</h2>
<ul><li>Teh setiap sore</li></ul>
</main>
</body></html>`

export async function serveJob(): Promise<{ url: string; close(): void }> {
  const server = createServer((request, response) => {
    if (request.url !== "/karier/perajin-data") return void response.writeHead(404).end("tidak ada")
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE)
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/karier/perajin-data`,
    close: () => { server.close(); server.closeAllConnections() },
  }
}

/** Reads pages of one origin only. */
export function pageRead(origin: string): Tool {
  return {
    name: "page_read",
    description: "Membaca satu halaman web dan mengembalikan HTML-nya.",
    input: z.object({ url: z.string().describe("Alamat lengkap halaman") }),
    async run(args, signal) {
      const { url } = args as { url: string }
      if (!URL.canParse(url) || new URL(url).origin !== origin) throw new Error(`hanya halaman di ${origin} yang boleh dibaca`)
      const response = await fetch(url, { signal, redirect: "error" })
      if (!response.ok) throw new Error(`halaman menjawab ${response.status}`)
      return response.text()
    },
  }
}

/** Returns whether the agent read the page and gave back exactly what it says. */
export async function check(agent: Agent, print: (line: string) => void = console.log): Promise<boolean> {
  const job = await serveJob()
  const task: Task = {
    prompt: `Baca halaman lowongan ${job.url} dengan page_read. Kembalikan jabatan, lokasi, dan daftar syaratnya, persis seperti tertulis di halaman.`,
    output: z.object({ title: z.string(), location: z.string(), requirements: z.array(z.string()) }),
    maxTurns: 6,
  }
  const tokens = { input: 0, output: 0 }
  let read = false
  let same = false
  try {
    for await (const event of agent.run(task, [pageRead(new URL(job.url).origin)], AbortSignal.timeout(LIMIT_MS))) {
      if (event.type === "usage") {
        tokens.input += event.inputTokens
        tokens.output += event.outputTokens
      } else if (event.type === "tool") {
        print(`alat ${event.name}: ${event.phase}`)
        if (event.name === "page_read" && event.phase === "end") read = true
      } else if (event.type === "result") {
        same = isDeepStrictEqual(event.value, JOB)
        print(`hasil: ${JSON.stringify(event.value, null, 2)}`)
      } else {
        print(`gagal: ${event.reason}`)
      }
    }
  } finally {
    job.close()
  }
  print(`token: ${tokens.input} masuk, ${tokens.output} keluar`)
  if (!read) print("page_read tidak pernah berhasil dipanggil")
  if (!same) print("hasil tidak sama dengan halaman contoh")
  return read && same
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const agents: Record<string, () => Agent> = {
    claude: () => createClaudeAgent({ model: "claude-opus-5-6" }),
    codex: () => createCodexAgent(),
  }
  const name = process.argv[2] ?? ""
  if (!Object.hasOwn(agents, name)) {
    console.error("Pakai: node scripts/agent-live.ts claude|codex")
    process.exitCode = 1
  } else if (!(await check(agents[name]!()))) {
    process.exitCode = 1
  }
}
