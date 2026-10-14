-- 001_core: settings, sequences, categories, device_models
-- (schema_migrations is bootstrapped by migrator.ts before any file runs)

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

-- Monotonic counters. A number taken from here is NEVER handed out twice,
-- even if the row that used it is deleted (device_code DV-0001, repair_number).
CREATE TABLE sequences (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0)
) STRICT;

CREATE TABLE categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE CHECK (length(trim(name)) > 0),
  is_screen  INTEGER NOT NULL DEFAULT 0 CHECK (is_screen IN (0,1)),  -- shows screen_type / has_frame fields
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system  INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),  -- seeded; cannot be deactivated
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE device_models (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  name_norm  TEXT NOT NULL UNIQUE,            -- normalizeSearch(name): "A 12" and "a12" are one model
  brand      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

INSERT INTO categories (name, is_screen, sort_order, is_system) VALUES
  ('شاشة',1,10,1), ('بطارية',0,20,1), ('سوكت شحن',0,30,1), ('سماعة',0,40,1),
  ('ميكروفون',0,50,1), ('كاميرا',0,60,1), ('فلات',0,70,1), ('شحن',0,80,1), ('أخرى',0,999,1);

INSERT INTO sequences (name, value) VALUES ('repair_number',0), ('device_code',0);

INSERT INTO settings (key, value) VALUES
  ('shop_name',''), ('shop_phone',''), ('shop_address',''),
  ('currency','EGP'), ('theme','light'), ('auto_backup_keep','14');
