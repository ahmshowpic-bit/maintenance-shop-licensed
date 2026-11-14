-- 015_staff: technicians (each with their own 4-digit PIN), the activity log (who did what) and security events (logins, wrong PINs).
-- A technician is never deleted, only switched off, so the history keeps showing his name.

CREATE TABLE technicians (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 40),
  pin_hash   TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE activity_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor_id   INTEGER,                 -- technician id; NULL = the manager
  actor_name TEXT NOT NULL,           -- snapshot of the name
  action     TEXT NOT NULL,           -- short Arabic label, e.g. «الصيانة · إضافة دفعة»
  method     TEXT NOT NULL,
  path       TEXT NOT NULL
) STRICT;
CREATE INDEX ix_activity_at    ON activity_log(at DESC);
CREATE INDEX ix_activity_actor ON activity_log(actor_name, at DESC);

CREATE TABLE security_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  kind       TEXT NOT NULL CHECK (kind IN ('login', 'bad_pin', 'locked')),
  actor_name TEXT NOT NULL
) STRICT;
CREATE INDEX ix_security_at ON security_events(at DESC);
