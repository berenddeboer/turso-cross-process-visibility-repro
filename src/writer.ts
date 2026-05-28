import { openDatabase, parseDriver } from "./db"

const driver = parseDriver(process.argv[2])
const dbPath = process.argv[3]

if (!dbPath) {
  throw new Error("Missing database path")
}

const db = await openDatabase(driver, dbPath)

try {
  await db.execute("INSERT INTO repro_values (id, value) VALUES (?, ?)", [
    "1",
    "ok",
  ])

  const rows = await db.queryRows("SELECT id, value FROM repro_values ORDER BY id")
  console.log(JSON.stringify({ type: "writer", rows }))
} finally {
  await db.close()
}

