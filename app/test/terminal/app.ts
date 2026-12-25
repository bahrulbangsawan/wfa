// The real app with a fake Safari, and ways to break it from outside: a file for the view, one for the terminal, and
// SIGUSR2 for an error from anywhere else.
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createDemo } from "../../src/demo.ts"
import { main } from "../../src/main.ts"
import { createClient, createExec } from "../../src/safari/client.ts"

const folder = process.argv[2] ?? ""
let errors = 0
process.on("SIGUSR2", () => { throw new Error(`galat ke-${++errors}`) })

if (existsSync(join(folder, "terminal-rusak"))) {
  const write = process.stdout.write.bind(process.stdout) as (chunk: string | Uint8Array) => boolean
  let broken = false
  process.stdout.write = (chunk: string | Uint8Array) => {
    if (!broken && String(chunk).includes("\x1b[?1049l")) {
      broken = true
      throw new Error("terminal menolak")
    }
    return write(chunk)
  }
}

writeFileSync(join(folder, "pid"), String(process.pid))
main([join(folder, "daftar.json")], {
  client: createClient(createExec({ file: join(folder, "safari") })),
  makeDemo: (options) => {
    const demo = createDemo(options)
    return { ...demo, view: (frame) => {
      if (existsSync(join(folder, "tampilan-rusak"))) throw new Error("tampilan rusak")
      demo.view(frame)
    } }
  },
})
