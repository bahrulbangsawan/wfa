import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { buffer } from "node:stream/consumers"

/** What /submit received: every file of the form, and the events its page had counted. */
export interface Submission { files: { name: string; type: string; size: number; sha256: string }[]; events: string }
export interface TestServer { origin: string; port: number; submissions: Submission[]; close(): Promise<void> }

export const PAGES = 20
/** Unique per page and per round, so text from another tab or an earlier round cannot pass for this one. */
export const pageText = (page: number, round: string) => `Lowongan nomor ${page} dari putaran ${round}.`

// 0.2 to 3 seconds, shuffled so that neighbouring pages do not finish in order.
const delayOf = (page: number) => 200 + Math.round((((page * 7) % PAGES) / (PAGES - 1)) * 2800)

const html = (title: string, body: string) =>
  `<!doctype html><html lang="id"><meta charset="utf-8"><title>${title}</title><main><p>${body}</p></main></html>`

// ?leave=<origin>: go to the form there as soon as a command looks for the input #cv. That page comes a little late,
// so that a large file is halfway by then.
// ?clear: empty the input on "change", as some upload widgets do.
const FORM = `<!doctype html><html lang="id"><meta charset="utf-8"><title>Formulir</title>
<form method="post" action="/submit" enctype="multipart/form-data">
  <input type="hidden" name="events" id="events">
  <input type="file" name="cv" id="cv">
  <input type="file" name="many" id="many" multiple>
  <input type="file" id="only-pdf" accept=" .PDF , image/*">
  <input type="file" id="only-docx" accept="application/vnd.openxmlformats-officedocument.wordprocessingml.document">
  <input type="file" id="any-application" accept="application/*">
  <input type="file" id="disabled" disabled>
  <fieldset disabled><input type="file" id="in-disabled"></fieldset>
  <input type="text" id="text">
  <button id="send">Kirim</button>
</form>
<script>
  const query = new URLSearchParams(location.search)
  const events = document.querySelector("#events")
  for (const type of ["input", "change"]) document.addEventListener(type, (e) => { events.value += type + ":" + e.target.id + " " })
  if (query.has("clear")) document.querySelector("#cv").addEventListener("change", (e) => { e.target.value = "" })
  if (query.has("leave")) {
    // Not a timer: Safari slows those down in a covered window, and the file would be there first.
    const find = document.querySelectorAll.bind(document)
    document.querySelectorAll = (selector) => {
      if (selector === "#cv") location.href = query.get("leave") + "/form?late"
      return find(selector)
    }
  }
</script></html>`

async function readSubmission(request: IncomingMessage): Promise<Submission> {
  const headers = { "content-type": request.headers["content-type"] ?? "" }
  const form = await new Response(new Uint8Array(await buffer(request)), { headers }).formData()
  const files: Submission["files"] = []
  for (const value of form.values()) {
    if (typeof value === "string" || value.name === "") continue       // an input left empty sends a nameless file
    const sha256 = createHash("sha256").update(new Uint8Array(await value.arrayBuffer())).digest("hex")
    files.push({ name: value.name, type: value.type, size: value.size, sha256 })
  }
  return { files, events: String(form.get("events")).trim() }
}

/** Local pages for the Safari tests: /page/1 to /page/20, /forbidden (403), /never, /redirect, /login, /form and /submit. */
export async function startServer(): Promise<TestServer> {
  const submissions: Submission[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const send = (status: number, title: string, body: string) => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      response.end(html(title, body))
    }
    const page = Number(/^\/page\/(\d+)$/.exec(url.pathname)?.[1])
    if (page >= 1 && page <= PAGES) {
      setTimeout(() => send(200, `Halaman ${page}`, pageText(page, url.searchParams.get("round") ?? "")), delayOf(page))
    } else if (url.pathname === "/forbidden") {
      send(403, "Ditolak", "Halaman ini tidak untuk Anda.")
    } else if (url.pathname === "/never") {
      // Never answered: the request stays open until the server closes.
    } else if (url.pathname === "/redirect") {
      response.writeHead(302, { location: `http://localhost:${port}/login` }).end()
    } else if (url.pathname === "/login") {
      send(200, "Masuk", "Silakan masuk dulu.")
    } else if (url.pathname === "/form") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      setTimeout(() => response.end(FORM), url.searchParams.has("late") ? 150 : 0)
    } else if (url.pathname === "/submit" && request.method === "POST") {
      readSubmission(request).then((submission) => {
        submissions.push(submission)
        send(200, "Terkirim", "Formulir diterima.")
      }, (error) => send(400, "Gagal", String(error)))
    } else {
      send(404, "Tidak ada", "Tidak ada.")
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    submissions,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    }),
  }
}
