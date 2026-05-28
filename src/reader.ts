import { createInterface } from "node:readline/promises"
import { openDatabase, parseDriver } from "./db"

const driver = parseDriver(process.argv[2])
const dbPath = process.argv[3]

if (!dbPath) {
  throw new Error("Missing database path")
}

const db = await openDatabase(driver, dbPath)

try {
  const before = await db.queryRows("SELECT id, value FROM repro_values ORDER BY id")
  console.log(JSON.stringify({ type: "before", rows: before }))

  const input = createInterface({
    input: process.stdin,
    terminal: false,
  })

  for await (const line of input) {
    if (line === "again") {
      const after = await db.queryRows("SELECT id, value FROM repro_values ORDER BY id")
      console.log(JSON.stringify({ type: "after", rows: after }))
      break
    }

    if (line === "exit") {
      break
    }
  }
} finally {
  await db.close()
}
