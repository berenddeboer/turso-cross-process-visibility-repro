import * as Libsql from "@libsql/client"
import { connect } from "@tursodatabase/database"
import { pathToFileURL } from "node:url"

export type Driver = "libsql" | "turso"

export type ReproRow = {
  readonly id: string
  readonly value: string
}

type RowLike = Record<string, unknown> & {
  readonly [index: number]: unknown
}

type DatabaseHandle = {
  readonly execute: (sql: string, args?: readonly string[]) => Promise<void>
  readonly queryRows: (sql: string, args?: readonly string[]) => Promise<ReproRow[]>
  readonly close: () => Promise<void>
}

export const parseDriver = (value: string | undefined): Driver => {
  if (value === "libsql" || value === "turso") {
    return value
  }

  throw new Error(`Unknown driver: ${value}`)
}

export const openDatabase = async (
  driver: Driver,
  dbPath: string,
): Promise<DatabaseHandle> => {
  if (driver === "libsql") {
    const client = Libsql.createClient({ url: pathToFileURL(dbPath).href })

    return {
      execute: async (sql, args = []) => {
        await client.execute({ sql, args: [...args] })
      },
      queryRows: async (sql, args = []) => {
        const result = await client.execute({ sql, args: [...args] })
        return result.rows.map((row) => normalizeRow(row as RowLike))
      },
      close: async () => {
        client.close()
      },
    }
  }

  const db = await connect(dbPath, { experimental: ["multiprocess_wal"] })
  await db.all("PRAGMA journal_mode = mvcc", [])
  await db.all("PRAGMA busy_timeout = 1500", [])

  return {
    execute: async (sql, args = []) => {
      await db.all(sql, [...args])
    },
    queryRows: async (sql, args = []) => {
      const rows = (await db.all(sql, [...args])) as RowLike[]
      return rows.map(normalizeRow)
    },
    close: async () => {
      await db.close()
    },
  }
}

export const setupDatabase = async (driver: Driver, dbPath: string) => {
  const db = await openDatabase(driver, dbPath)
  try {
    await db.execute("CREATE TABLE repro_values (id TEXT PRIMARY KEY, value TEXT NOT NULL)")
  } finally {
    await db.close()
  }
}

export const readRows = async (
  driver: Driver,
  dbPath: string,
): Promise<ReproRow[]> => {
  const db = await openDatabase(driver, dbPath)
  try {
    return await db.queryRows("SELECT id, value FROM repro_values ORDER BY id")
  } finally {
    await db.close()
  }
}

const normalizeRow = (row: RowLike): ReproRow => {
  const id = row["id"] ?? row[0]
  const value = row["value"] ?? row[1]

  if (typeof id !== "string" || typeof value !== "string") {
    throw new Error(`Unexpected row shape: ${JSON.stringify(row)}`)
  }

  return { id, value }
}

