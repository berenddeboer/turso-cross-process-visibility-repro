# Turso Cross-Process Visibility Repro

Small TypeScript repro for a cross-process visibility difference between
`@libsql/client` and `@tursodatabase/database@0.7.0-pre.4`.

It starts a long-lived reader process, makes it read an empty table, then starts
a separate writer process that inserts a row into the same database file. The
reader process reads again using the same connection.

Expected result:

- `@libsql/client`: the long-lived reader sees the writer's committed row.
- `@tursodatabase/database`: the long-lived reader stays stale, but a fresh
  connection sees the row.

## Run

```sh
bun install
bun run repro
```

Expected output:

```text
@libsql/client
  reader before: []
  writer read: [{"id":"1","value":"ok"}]
  reader after same connection: [{"id":"1","value":"ok"}]
  fresh reader after: [{"id":"1","value":"ok"}]

@tursodatabase/database
  reader before: []
  writer read: [{"id":"1","value":"ok"}]
  reader after same connection: []
  fresh reader after: [{"id":"1","value":"ok"}]

Observed difference: libsql sees the cross-process write on the existing reader connection; Turso does not.
```

