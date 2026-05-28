import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type Driver,
  type ReproRow,
  readRows,
  setupDatabase,
} from "./db"

type ChildMessage =
  | { readonly type: "before"; readonly rows: ReproRow[] }
  | { readonly type: "after"; readonly rows: ReproRow[] }
  | { readonly type: "writer"; readonly rows: ReproRow[] }

type ScenarioResult = {
  readonly driver: Driver
  readonly label: string
  readonly before: ReproRow[]
  readonly writerRows: ReproRow[]
  readonly after: ReproRow[]
  readonly freshAfter: ReproRow[]
}

const workDir = join(tmpdir(), `turso-cross-process-visibility-${process.pid}`)

async function main() {
  await rm(workDir, { recursive: true, force: true })
  await mkdir(workDir, { recursive: true })

  try {
    const libsql = await runScenario("libsql")
    const turso = await runScenario("turso")

    printScenario(libsql)
    printScenario(turso)

    assertRows(libsql.before, [])
    assertRows(libsql.writerRows, [{ id: "1", value: "ok" }])
    assertRows(libsql.after, [{ id: "1", value: "ok" }])
    assertRows(libsql.freshAfter, [{ id: "1", value: "ok" }])

    assertRows(turso.before, [])
    assertRows(turso.writerRows, [{ id: "1", value: "ok" }])
    assertRows(turso.after, [])
    assertRows(turso.freshAfter, [{ id: "1", value: "ok" }])

    console.log(
      "Observed difference: libsql sees the cross-process write on the existing reader connection; Turso does not.",
    )
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

async function runScenario(driver: Driver): Promise<ScenarioResult> {
  const dbPath = join(workDir, `${driver}.db`)
  await setupDatabase(driver, dbPath)

  const reader = spawnChild("src/reader.ts", driver, dbPath)

  try {
    const before = await waitForMessage(reader, "before")

    const writer = spawnChild("src/writer.ts", driver, dbPath)
    const writerMessage = await waitForMessage(writer, "writer")

    reader.process.stdin.end("again\n")
    const after = await waitForMessage(reader, "after")

    await waitForExit(reader)

    return {
      driver,
      label: driver === "libsql" ? "@libsql/client" : "@tursodatabase/database",
      before: before.rows,
      writerRows: writerMessage.rows,
      after: after.rows,
      freshAfter: await readRows(driver, dbPath),
    }
  } finally {
    if (!reader.exited) {
      reader.process.kill()
    }
  }
}

type RunningChild = {
  readonly process: ChildProcessWithoutNullStreams
  readonly messages: ChildMessage[]
  exited: boolean
}

function spawnChild(script: string, driver: Driver, dbPath: string): RunningChild {
  const child = spawn("bun", ["run", script, driver, dbPath], {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
  })
  const running: RunningChild = {
    process: child,
    messages: [],
    exited: false,
  }

  let stdoutBuffer = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    stdoutBuffer += chunk
    while (stdoutBuffer.includes("\n")) {
      const newlineIndex = stdoutBuffer.indexOf("\n")
      const line = stdoutBuffer.slice(0, newlineIndex).trim()
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1)
      if (line.length > 0) {
        running.messages.push(JSON.parse(line) as ChildMessage)
      }
    }
  })

  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    process.stderr.write(`[${script} ${driver}] ${chunk}`)
  })

  child.on("exit", () => {
    running.exited = true
  })

  return running
}

function waitForMessage<TType extends ChildMessage["type"]>(
  child: RunningChild,
  type: TType,
): Promise<Extract<ChildMessage, { readonly type: TType }>> {
  const existing = child.messages.find((message) => message.type === type)
  if (existing) {
    return Promise.resolve(existing as Extract<ChildMessage, { readonly type: TType }>)
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for child message: ${type}`))
    }, 10_000)

    const interval = setInterval(() => {
      const message = child.messages.find((candidate) => candidate.type === type)
      if (message) {
        clearInterval(interval)
        clearTimeout(timeout)
        resolve(message as Extract<ChildMessage, { readonly type: TType }>)
      } else if (child.exited) {
        clearInterval(interval)
        clearTimeout(timeout)
        reject(new Error(`Child exited before message: ${type}`))
      }
    }, 10)
  })
}

function waitForExit(child: RunningChild): Promise<void> {
  if (child.exited || child.process.exitCode !== null) {
    if (child.process.exitCode === 0) {
      return Promise.resolve()
    }

    return Promise.reject(
      new Error(
        `Child exited with code ${child.process.exitCode} signal ${child.process.signalCode}`,
      ),
    )
  }

  return new Promise((resolve, reject) => {
    child.process.once("exit", (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`Child exited with code ${code}`))
      }
    })
  })
}

function printScenario(result: ScenarioResult) {
  console.log(`\n${result.label}`)
  console.log("  reader before:", JSON.stringify(result.before))
  console.log("  writer read:", JSON.stringify(result.writerRows))
  console.log(
    "  reader after same connection:",
    JSON.stringify(result.after),
  )
  console.log("  fresh reader after:", JSON.stringify(result.freshAfter))
}

function assertRows(actual: ReproRow[], expected: ReproRow[]) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Unexpected rows.\nExpected: ${JSON.stringify(expected)}\nActual:   ${JSON.stringify(actual)}`,
    )
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
