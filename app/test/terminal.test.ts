import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"
import type { TestContext } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

const LEAVE_SCREEN = "\x1b[?1049l"
const LATER = 1100                 // long enough after the first request to be a second decision

async function until(what: string, check: () => boolean) {
  const deadline = Date.now() + 8000
  while (!check()) {
    assert.ok(Date.now() < deadline, `tidak terjadi: ${what}`)
    await sleep(10)
  }
}

// Runs the app in a real terminal of 80x24, made by macOS's own `script`.
function start(t: TestContext, broken: string[] = []) {
  const folder = mkdtempSync(join(tmpdir(), "wfa-terminal-"))
  const at = (name: string) => join(folder, name)
  copyFileSync(join(import.meta.dirname, "terminal/safari"), at("safari"))
  writeFileSync(at("daftar.json"), JSON.stringify([{ id: "Contoh", url: "https://contoh.example/", allowedHosts: ["contoh.example"] }]))
  for (const name of broken) writeFileSync(at(name), "")

  // `script` refuses the socket that Node gives as stdin, so cat turns it into a pipe. The line at the end comes from
  // the shell in that terminal, and shows the state the app left it in.
  const inside = 'stty rows 24 cols 80; "$0" "$1" "$2"; code=$?; echo "AKHIR $code $(stty -a | grep -Eo -- "-?(icanon|echo)\\b" | tr "\\n" " ")"'
  const child = spawn("/bin/sh", ["-c", 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$@"', "sh",
    inside, process.execPath, join(import.meta.dirname, "terminal/app.ts"), folder],
    { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, TERM: "xterm-256color" } })
  let output = ""
  child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text })
  const closed = new Promise((resolve) => child.on("close", resolve))
  t.after(async () => {
    writeFileSync(at("lanjut"), "")
    if (!output.includes("AKHIR") && existsSync(at("pid"))) try { process.kill(Number(readFileSync(at("pid"), "utf8")), "SIGKILL") } catch {}
    child.stdin.end()
    await closed
    rmSync(folder, { recursive: true, force: true })
  })

  const commands = () => (existsSync(at("perintah")) ? readFileSync(at("perintah"), "utf8").trim().split("\n") : [])
  const ended = () => /AKHIR \d+ [^\n]*\n/.test(output)
  return {
    commands, ended,
    // What was written after the terminal was given back, so what the user can still read.
    left: () => (output.includes(LEAVE_SCREEN) ? output.slice(output.indexOf(LEAVE_SCREEN)) : ""),
    press: (key: string) => child.stdin.write(key),
    signal: (name: NodeJS.Signals) => process.kill(Number(readFileSync(at("pid"), "utf8")), name),
    breakView: () => writeFileSync(at("tampilan-rusak"), ""),
    letSafariGoOn: () => writeFileSync(at("lanjut"), ""),
    async untilOpening() {
      await until("layar awal", () => output.includes("s mulai"))
      child.stdin.write("s")
      await until("Safari membuka jendela", () => commands().includes("open"))
    },
    async assertEnded(code: number) {
      await until("aplikasi berakhir", ended)
      const [, exit, modes] = /AKHIR (\d+) ([^\n]*)\n/.exec(output) ?? []
      assert.equal(Number(exit), code)
      assert.deepEqual(modes?.trim().split(/\s+/).sort(), ["echo", "icanon"])
      assert.ok(output.lastIndexOf(LEAVE_SCREEN) > output.lastIndexOf("\x1b[?1049h"), "the alternate screen was not left")
    },
  }
}

describe("akhir aplikasi di terminal sungguhan", { concurrency: true }, () => {
  test("tampilan yang rusak di tengah proses: galat terlihat dan jendela ditutup", async (t) => {
    const app = start(t)
    await app.untilOpening()
    app.breakView()
    await until("galat terlihat", () => app.left().includes("tampilan rusak"))
    app.letSafariGoOn()
    await app.assertEnded(1)
    assert.equal(app.commands().at(-1), "close")
  })

  test("tampilan yang rusak sejak awal: galat terlihat dan aplikasi berakhir", async (t) => {
    const app = start(t, ["tampilan-rusak"])
    await app.assertEnded(1)
    assert.match(app.left(), /tampilan rusak/)
  })

  test("dua galat: keduanya terlihat dan jendela tetap ditunggu", async (t) => {
    const app = start(t)
    await app.untilOpening()
    app.signal("SIGUSR2")
    await until("galat pertama terlihat", () => app.left().includes("galat ke-1"))
    await sleep(LATER)
    app.signal("SIGUSR2")
    await until("galat kedua terlihat", () => app.left().includes("galat ke-2"))
    assert.ok(!app.ended())
    app.letSafariGoOn()
    await app.assertEnded(1)
    assert.equal(app.commands().at(-1), "close")
  })

  for (const [name, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    test(`q lalu ${name}: jendela tetap ditunggu`, async (t) => {
      const app = start(t)
      await app.untilOpening()
      app.press("q")
      await sleep(LATER)
      app.signal(name)
      await until("terminal dikembalikan", () => app.left() !== "")
      assert.ok(!app.ended())
      app.letSafariGoOn()
      await app.assertEnded(code)
      assert.equal(app.commands().at(-1), "close")
      assert.doesNotMatch(app.left(), /mungkin masih terbuka/)
    })
  }

  test("SIGINT yang diulang keluar paksa dan mengatakan keadaan jendela", async (t) => {
    const app = start(t)
    await app.untilOpening()
    app.signal("SIGINT")
    await sleep(LATER)
    assert.ok(!app.ended())
    app.signal("SIGINT")
    await app.assertEnded(130)
    assert.match(app.left(), /mungkin masih terbuka/)
    assert.ok(!app.commands().includes("close"))
  })

  test("terminal yang gagal dikembalikan oleh tui tetap dikembalikan", async (t) => {
    const app = start(t, ["terminal-rusak"])
    await app.untilOpening()
    app.signal("SIGTERM")
    app.letSafariGoOn()
    await app.assertEnded(143)
    assert.equal(app.commands().at(-1), "close")
  })
})
