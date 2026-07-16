const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');

const db = new Database(path.join(__dirname, 'transport.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','driver')),
  driver_id INTEGER,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS trucks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reg_no TEXT UNIQUE NOT NULL,
  model TEXT,
  capacity_tons REAL,
  gps_device_id TEXT UNIQUE,
  status TEXT DEFAULT 'idle' CHECK(status IN ('idle','on_trip','maintenance','inactive')),
  purchase_date TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS drivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  license_no TEXT,
  license_expiry TEXT,
  aadhaar_no TEXT,
  address TEXT,
  joining_date TEXT,
  monthly_salary REAL DEFAULT 0,
  truck_id INTEGER REFERENCES trucks(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'active' CHECK(status IN ('active','inactive')),
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('truck','driver')),
  entity_id INTEGER NOT NULL,
  doc_type TEXT NOT NULL,
  doc_no TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  file_path TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  truck_id INTEGER NOT NULL REFERENCES trucks(id),
  driver_id INTEGER NOT NULL REFERENCES drivers(id),
  client_name TEXT NOT NULL,
  client_phone TEXT,
  origin TEXT NOT NULL,
  destination TEXT NOT NULL,
  material TEXT,
  freight_amount REAL DEFAULT 0,
  advance_amount REAL DEFAULT 0,
  start_date TEXT,
  end_date TEXT,
  status TEXT DEFAULT 'scheduled' CHECK(status IN ('scheduled','in_transit','completed','cancelled')),
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id INTEGER REFERENCES trips(id) ON DELETE SET NULL,
  truck_id INTEGER REFERENCES trucks(id),
  driver_id INTEGER REFERENCES drivers(id),
  category TEXT NOT NULL CHECK(category IN ('fuel','toll','maintenance','tyre','food','police','loading','other')),
  amount REAL NOT NULL,
  litres REAL,
  odometer REAL,
  note TEXT,
  expense_date TEXT DEFAULT (date('now','localtime')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS salary_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  driver_id INTEGER NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  amount REAL NOT NULL,
  paid_on TEXT DEFAULT (date('now','localtime')),
  mode TEXT DEFAULT 'cash',
  note TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS tyres (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  truck_id INTEGER REFERENCES trucks(id) ON DELETE SET NULL,
  brand TEXT NOT NULL,
  serial_no TEXT,
  position TEXT,
  vendor TEXT,
  purchase_date TEXT,
  price REAL DEFAULT 0,
  warranty_months INTEGER,
  warranty_km INTEGER,
  odometer_at_fitting REAL,
  status TEXT DEFAULT 'running' CHECK(status IN ('running','removed','burst','claim_filed','refunded','claim_rejected')),
  removed_date TEXT,
  odometer_at_removal REAL,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS gps_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  truck_id INTEGER NOT NULL REFERENCES trucks(id) ON DELETE CASCADE,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  speed REAL DEFAULT 0,
  heading REAL,
  recorded_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_gps_truck_time ON gps_positions(truck_id, recorded_at DESC);
`);

// ---- Migrations for existing installs (safe to re-run) ----
try { db.exec("ALTER TABLE trips ADD COLUMN pickup_location TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE trips ADD COLUMN drop_location TEXT"); } catch (e) {}
// widen expense categories to include 'tyre' (SQLite CHECK can't be altered; rebuild if old constraint blocks it)
try { db.prepare("INSERT INTO expenses (category, amount) VALUES ('tyre', 0)").run(); db.exec("DELETE FROM expenses WHERE category='tyre' AND amount=0"); }
catch (e) {
  db.exec(`
    CREATE TABLE expenses_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER REFERENCES trips(id) ON DELETE SET NULL,
      truck_id INTEGER REFERENCES trucks(id),
      driver_id INTEGER REFERENCES drivers(id),
      category TEXT NOT NULL CHECK(category IN ('fuel','toll','maintenance','tyre','food','police','loading','other')),
      amount REAL NOT NULL,
      litres REAL, odometer REAL, note TEXT,
      expense_date TEXT DEFAULT (date('now','localtime')),
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
    INSERT INTO expenses_new SELECT * FROM expenses;
    DROP TABLE expenses;
    ALTER TABLE expenses_new RENAME TO expenses;
  `);
}

// Seed default admin if none exists
const adminExists = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role='admin'").get();
if (adminExists.c === 0) {
  const hash = bcrypt.hashSync('admin123', 10);
  db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?,?, 'admin')").run('admin', hash);
  console.log('Default admin created  →  username: admin   password: admin123  (change it after first login)');
}

module.exports = db;
