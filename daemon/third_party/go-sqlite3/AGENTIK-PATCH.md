# Local driver adaptation

Source: github.com/mattn/go-sqlite3 v1.14.32 (MIT; see LICENSE).
Go sources are retained except tests. SQLite amalgamation is deliberately omitted:
build with `libsqlite3` and the pinned upstream SQLCipher built by
`scripts/sqlcipher-env.sh`.

One functional patch in sqlite3.go: execute ConnectHook immediately after creating
the SQLiteConn, before authentication and PRAGMAs that can read database pages.
SQLCipher must receive its key before any page access. Upstream's final hook is too
late for an existing encrypted database. No SQLCipher/cryptographic code is forked.
Recheck this ordering when upgrading the driver. Encryption availability is also
checked at runtime, so linking ordinary SQLite fails closed.
