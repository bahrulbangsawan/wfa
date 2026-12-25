import assert from "node:assert/strict"
import { test } from "node:test"
import { JOB, check, pageRead, serveJob } from "../scripts/agent-live.ts"
import { runTool } from "../src/agent/types.ts"
import type { Agent } from "../src/agent/types.ts"

const live = () => new AbortController().signal
const quiet = () => {}

/** An agent without a model: it may read the page, then gives the value it was told to give. */
const scripted = (value: unknown, reads = true): Agent => ({
  async *run(task, tools, signal) {
    if (reads) {
      const { isError } = await runTool(tools[0]!, { url: task.prompt.match(/http\S+/)![0] }, signal)
      yield { type: "tool", name: tools[0]!.name, phase: isError ? "error" : "end" }
    }
    yield { type: "result", value }
  },
})

test("page_read membaca halaman contoh, dan hanya dari server itu", async () => {
  const job = await serveJob()
  const other = await serveJob()
  try {
    const tool = pageRead(new URL(job.url).origin)
    const page = await runTool(tool, { url: job.url }, live())
    assert.equal(page.isError, false)
    for (const text of [JOB.title, JOB.location, ...JOB.requirements]) assert.ok(page.text.includes(text), text)
    for (const url of [other.url, "file:///etc/hosts", "bukan alamat"]) {
      const refused = await runTool(tool, { url }, live())
      assert.equal(refused.isError, true)
      assert.match(refused.text, /hanya halaman di/)
    }
    assert.match((await runTool(tool, { url: new URL("/lain", job.url).href }, live())).text, /404/)
  } finally {
    job.close()
    other.close()
  }
})

test("lulus hanya bila page_read dipanggil dan hasilnya sama", async () => {
  assert.equal(await check(scripted(JOB), quiet), true)
  assert.equal(await check(scripted(JOB, false), quiet), false)
  assert.equal(await check(scripted({ ...JOB, title: "Lain" }), quiet), false)
})
