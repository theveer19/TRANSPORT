const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-in-production';
const GPS_WEBHOOK_KEY = process.env.GPS_WEBHOOK_KEY || 'gps-secret-key';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ---------- File uploads (documents) ----------
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, '_');
    cb(null, Date.now() + '_' + safe);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype);
    cb(ok ? null : new Error('Only JPG, PNG, WEBP or PDF allowed'), ok);
  }
});

// ---------- Auth middleware ----------
function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Login required' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Session expired, login again' });
  }
}
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access only' });
  next();
}

// ---------- Auth routes ----------
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role, driver_id: user.driver_id },
    JWT_SECRET, { expiresIn: '12h' }
  );
  res.json({ token, role: user.role, username: user.username, driver_id: user.driver_id });
});

app.post('/api/change-password', auth, (req, res) => {
  const { old_password, new_password } = req.body || {};
  if (!new_password || new_password.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(old_password || '', user.password_hash)) return res.status(400).json({ error: 'Old password is wrong' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(new_password, 10), req.user.id);
  res.json({ ok: true });
});

// ---------- Dashboard ----------
app.get('/api/dashboard', auth, adminOnly, (req, res) => {
  const trucks = db.prepare('SELECT COUNT(*) c FROM trucks').get().c;
  const onTrip = db.prepare("SELECT COUNT(*) c FROM trucks WHERE status='on_trip'").get().c;
  const drivers = db.prepare("SELECT COUNT(*) c FROM drivers WHERE status='active'").get().c;
  const activeTrips = db.prepare("SELECT COUNT(*) c FROM trips WHERE status IN ('scheduled','in_transit')").get().c;
  const monthExpense = db.prepare("SELECT IFNULL(SUM(amount),0) s FROM expenses WHERE strftime('%Y-%m', expense_date) = strftime('%Y-%m','now','localtime')").get().s;
  const monthFreight = db.prepare("SELECT IFNULL(SUM(freight_amount),0) s FROM trips WHERE strftime('%Y-%m', start_date) = strftime('%Y-%m','now','localtime')").get().s;
  const expiring = db.prepare(`
    SELECT d.*, CASE WHEN d.entity_type='truck' THEN t.reg_no ELSE dr.name END AS entity_name
    FROM documents d
    LEFT JOIN trucks t ON d.entity_type='truck' AND d.entity_id=t.id
    LEFT JOIN drivers dr ON d.entity_type='driver' AND d.entity_id=dr.id
    WHERE d.expiry_date IS NOT NULL AND d.expiry_date != ''
      AND date(d.expiry_date) <= date('now','localtime','+30 days')
    ORDER BY d.expiry_date ASC LIMIT 15`).all();
  const recentExpenses = db.prepare(`
    SELECT e.*, t.reg_no, dr.name AS driver_name FROM expenses e
    LEFT JOIN trucks t ON e.truck_id=t.id LEFT JOIN drivers dr ON e.driver_id=dr.id
    ORDER BY e.id DESC LIMIT 8`).all();
  res.json({ trucks, onTrip, drivers, activeTrips, monthExpense, monthFreight, expiring, recentExpenses });
});

// ---------- Trucks (admin) ----------
app.get('/api/trucks', auth, (req, res) => {
  if (req.user.role === 'driver') {
    const d = db.prepare('SELECT truck_id FROM drivers WHERE id=?').get(req.user.driver_id);
    if (!d || !d.truck_id) return res.json([]);
    return res.json(db.prepare('SELECT * FROM trucks WHERE id=?').all(d.truck_id));
  }
  res.json(db.prepare(`
    SELECT t.*, (SELECT name FROM drivers WHERE truck_id=t.id AND status='active' LIMIT 1) AS driver_name
    FROM trucks t ORDER BY t.id DESC`).all());
});
app.post('/api/trucks', auth, adminOnly, (req, res) => {
  const { reg_no, model, capacity_tons, gps_device_id, status, purchase_date, notes } = req.body;
  if (!reg_no) return res.status(400).json({ error: 'Registration number is required' });
  try {
    const r = db.prepare(`INSERT INTO trucks (reg_no, model, capacity_tons, gps_device_id, status, purchase_date, notes)
      VALUES (?,?,?,?,?,?,?)`).run(reg_no.trim().toUpperCase(), model || null, capacity_tons || null,
      gps_device_id || null, status || 'idle', purchase_date || null, notes || null);
    res.json({ id: r.lastInsertRowid });
  } catch (e) { res.status(400).json({ error: 'Registration no. or GPS device ID already exists' }); }
});
app.put('/api/trucks/:id', auth, adminOnly, (req, res) => {
  const { reg_no, model, capacity_tons, gps_device_id, status, purchase_date, notes } = req.body;
  db.prepare(`UPDATE trucks SET reg_no=?, model=?, capacity_tons=?, gps_device_id=?, status=?, purchase_date=?, notes=? WHERE id=?`)
    .run(reg_no.trim().toUpperCase(), model || null, capacity_tons || null, gps_device_id || null,
      status || 'idle', purchase_date || null, notes || null, req.params.id);
  res.json({ ok: true });
});
app.delete('/api/trucks/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM trucks WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Drivers ----------
app.get('/api/drivers', auth, (req, res) => {
  if (req.user.role === 'driver') {
    const d = db.prepare(`SELECT d.*, t.reg_no FROM drivers d LEFT JOIN trucks t ON d.truck_id=t.id WHERE d.id=?`).get(req.user.driver_id);
    return res.json(d ? [d] : []);
  }
  res.json(db.prepare(`
    SELECT d.*, t.reg_no,
      (SELECT username FROM users WHERE driver_id=d.id LIMIT 1) AS username
    FROM drivers d LEFT JOIN trucks t ON d.truck_id=t.id ORDER BY d.id DESC`).all());
});
app.post('/api/drivers', auth, adminOnly, (req, res) => {
  const b = req.body;
  if (!b.name) return res.status(400).json({ error: 'Driver name is required' });
  const r = db.prepare(`INSERT INTO drivers (name, phone, license_no, license_expiry, aadhaar_no, address, joining_date, monthly_salary, truck_id, status)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(b.name, b.phone || null, b.license_no || null, b.license_expiry || null,
    b.aadhaar_no || null, b.address || null, b.joining_date || null, b.monthly_salary || 0, b.truck_id || null, b.status || 'active');
  const driverId = r.lastInsertRowid;
  // create login for driver if requested
  if (b.username && b.password) {
    try {
      db.prepare("INSERT INTO users (username, password_hash, role, driver_id) VALUES (?,?, 'driver', ?)")
        .run(b.username.trim(), bcrypt.hashSync(b.password, 10), driverId);
    } catch (e) { return res.status(400).json({ error: 'Driver saved, but username already exists — edit and set a different username', id: driverId }); }
  }
  res.json({ id: driverId });
});
app.put('/api/drivers/:id', auth, (req, res) => {
  const id = Number(req.params.id);
  const b = req.body;
  if (req.user.role === 'driver') {
    if (req.user.driver_id !== id) return res.status(403).json({ error: 'You can only edit your own details' });
    // drivers can update only contact fields; keep old value if a field wasn't sent
    const cur = db.prepare('SELECT phone, address FROM drivers WHERE id=?').get(id);
    if (!cur) return res.status(404).json({ error: 'Driver not found' });
    db.prepare('UPDATE drivers SET phone=?, address=? WHERE id=?')
      .run(b.phone !== undefined ? b.phone : cur.phone, b.address !== undefined ? b.address : cur.address, id);
    return res.json({ ok: true });
  }
  db.prepare(`UPDATE drivers SET name=?, phone=?, license_no=?, license_expiry=?, aadhaar_no=?, address=?, joining_date=?, monthly_salary=?, truck_id=?, status=? WHERE id=?`)
    .run(b.name, b.phone || null, b.license_no || null, b.license_expiry || null, b.aadhaar_no || null,
      b.address || null, b.joining_date || null, b.monthly_salary || 0, b.truck_id || null, b.status || 'active', id);
  // create or update driver login
  if (b.username) {
    const existing = db.prepare('SELECT * FROM users WHERE driver_id=?').get(id);
    if (existing) {
      db.prepare('UPDATE users SET username=? WHERE id=?').run(b.username.trim(), existing.id);
      if (b.password) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(b.password, 10), existing.id);
    } else if (b.password) {
      try {
        db.prepare("INSERT INTO users (username, password_hash, role, driver_id) VALUES (?,?,'driver',?)")
          .run(b.username.trim(), bcrypt.hashSync(b.password, 10), id);
      } catch (e) { return res.status(400).json({ error: 'Username already exists' }); }
    }
  }
  res.json({ ok: true });
});
app.delete('/api/drivers/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM users WHERE driver_id=?').run(req.params.id);
  db.prepare('DELETE FROM drivers WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Documents ----------
app.get('/api/documents', auth, (req, res) => {
  let rows;
  if (req.user.role === 'driver') {
    const d = db.prepare('SELECT truck_id FROM drivers WHERE id=?').get(req.user.driver_id);
    rows = db.prepare(`
      SELECT d.*, CASE WHEN d.entity_type='truck' THEN t.reg_no ELSE dr.name END AS entity_name
      FROM documents d
      LEFT JOIN trucks t ON d.entity_type='truck' AND d.entity_id=t.id
      LEFT JOIN drivers dr ON d.entity_type='driver' AND d.entity_id=dr.id
      WHERE (d.entity_type='driver' AND d.entity_id=?) OR (d.entity_type='truck' AND d.entity_id=?)
      ORDER BY d.id DESC`).all(req.user.driver_id, d?.truck_id || -1);
  } else {
    rows = db.prepare(`
      SELECT d.*, CASE WHEN d.entity_type='truck' THEN t.reg_no ELSE dr.name END AS entity_name
      FROM documents d
      LEFT JOIN trucks t ON d.entity_type='truck' AND d.entity_id=t.id
      LEFT JOIN drivers dr ON d.entity_type='driver' AND d.entity_id=dr.id
      ORDER BY d.id DESC`).all();
  }
  res.json(rows);
});
app.post('/api/documents', auth, adminOnly, upload.single('file'), (req, res) => {
  const b = req.body;
  if (!b.entity_type || !b.entity_id || !b.doc_type) return res.status(400).json({ error: 'Type, entity and document name are required' });
  const r = db.prepare(`INSERT INTO documents (entity_type, entity_id, doc_type, doc_no, issue_date, expiry_date, file_path)
    VALUES (?,?,?,?,?,?,?)`).run(b.entity_type, b.entity_id, b.doc_type, b.doc_no || null,
    b.issue_date || null, b.expiry_date || null, req.file ? '/uploads/' + req.file.filename : null);
  res.json({ id: r.lastInsertRowid });
});
app.delete('/api/documents/:id', auth, adminOnly, (req, res) => {
  const doc = db.prepare('SELECT * FROM documents WHERE id=?').get(req.params.id);
  if (doc?.file_path) {
    const f = path.join(__dirname, doc.file_path);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  db.prepare('DELETE FROM documents WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Trips ----------
app.get('/api/trips', auth, (req, res) => {
  const base = `
    SELECT tr.*, t.reg_no, d.name AS driver_name,
      (SELECT IFNULL(SUM(amount),0) FROM expenses WHERE trip_id=tr.id) AS total_expense
    FROM trips tr JOIN trucks t ON tr.truck_id=t.id JOIN drivers d ON tr.driver_id=d.id`;
  if (req.user.role === 'driver') {
    return res.json(db.prepare(base + ' WHERE tr.driver_id=? ORDER BY tr.id DESC').all(req.user.driver_id));
  }
  res.json(db.prepare(base + ' ORDER BY tr.id DESC').all());
});
app.post('/api/trips', auth, adminOnly, (req, res) => {
  const b = req.body;
  if (!b.truck_id || !b.driver_id || !b.client_name || !b.origin || !b.destination)
    return res.status(400).json({ error: 'Truck, driver, client, origin and destination are required' });
  const r = db.prepare(`INSERT INTO trips (truck_id, driver_id, client_name, client_phone, origin, destination,
    pickup_location, drop_location, material,
    freight_amount, advance_amount, start_date, end_date, status, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(b.truck_id, b.driver_id, b.client_name, b.client_phone || null, b.origin, b.destination,
      b.pickup_location || null, b.drop_location || null, b.material || null,
      b.freight_amount || 0, b.advance_amount || 0, b.start_date || null, b.end_date || null, b.status || 'scheduled', b.notes || null);
  if ((b.status || 'scheduled') === 'in_transit') db.prepare("UPDATE trucks SET status='on_trip' WHERE id=?").run(b.truck_id);
  res.json({ id: r.lastInsertRowid });
});
app.put('/api/trips/:id', auth, (req, res) => {
  const id = Number(req.params.id);
  const trip = db.prepare('SELECT * FROM trips WHERE id=?').get(id);
  if (!trip) return res.status(404).json({ error: 'Trip not found' });
  if (req.user.role === 'driver') {
    if (trip.driver_id !== req.user.driver_id) return res.status(403).json({ error: 'Not your trip' });
    // driver can only update trip status + notes (e.g. mark in_transit / completed)
    const { status, notes } = req.body;
    db.prepare('UPDATE trips SET status=?, notes=? WHERE id=?').run(status || trip.status, notes ?? trip.notes, id);
  } else {
    const b = req.body;
    db.prepare(`UPDATE trips SET truck_id=?, driver_id=?, client_name=?, client_phone=?, origin=?, destination=?,
      pickup_location=?, drop_location=?, material=?,
      freight_amount=?, advance_amount=?, start_date=?, end_date=?, status=?, notes=? WHERE id=?`)
      .run(b.truck_id, b.driver_id, b.client_name, b.client_phone || null, b.origin, b.destination,
        b.pickup_location || null, b.drop_location || null, b.material || null,
        b.freight_amount || 0, b.advance_amount || 0, b.start_date || null, b.end_date || null, b.status, b.notes || null, id);
  }
  const updated = db.prepare('SELECT * FROM trips WHERE id=?').get(id);
  db.prepare("UPDATE trucks SET status = CASE WHEN ?='in_transit' THEN 'on_trip' WHEN ?='completed' THEN 'idle' ELSE status END WHERE id=?")
    .run(updated.status, updated.status, updated.truck_id);
  res.json({ ok: true });
});
app.delete('/api/trips/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM trips WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Expenses ----------
app.get('/api/expenses', auth, (req, res) => {
  const base = `
    SELECT e.*, t.reg_no, d.name AS driver_name, tr.origin, tr.destination
    FROM expenses e LEFT JOIN trucks t ON e.truck_id=t.id
    LEFT JOIN drivers d ON e.driver_id=d.id LEFT JOIN trips tr ON e.trip_id=tr.id`;
  if (req.user.role === 'driver') {
    return res.json(db.prepare(base + ' WHERE e.driver_id=? ORDER BY e.id DESC').all(req.user.driver_id));
  }
  res.json(db.prepare(base + ' ORDER BY e.id DESC LIMIT 500').all());
});
app.post('/api/expenses', auth, (req, res) => {
  const b = req.body;
  if (!b.category || !b.amount) return res.status(400).json({ error: 'Category and amount are required' });
  let driverId = b.driver_id, truckId = b.truck_id;
  if (req.user.role === 'driver') {
    driverId = req.user.driver_id;
    const d = db.prepare('SELECT truck_id FROM drivers WHERE id=?').get(driverId);
    truckId = d?.truck_id || null;
    if (b.trip_id) {
      const tr = db.prepare('SELECT driver_id FROM trips WHERE id=?').get(b.trip_id);
      if (!tr || tr.driver_id !== driverId) return res.status(403).json({ error: 'You can only add expenses to your own trips' });
    }
  }
  const r = db.prepare(`INSERT INTO expenses (trip_id, truck_id, driver_id, category, amount, litres, odometer, note, expense_date, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(b.trip_id || null, truckId || null, driverId || null, b.category,
    b.amount, b.litres || null, b.odometer || null, b.note || null, b.expense_date || new Date().toISOString().slice(0, 10), req.user.id);
  res.json({ id: r.lastInsertRowid });
});
app.put('/api/expenses/:id', auth, (req, res) => {
  const exp = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id);
  if (!exp) return res.status(404).json({ error: 'Expense not found' });
  if (req.user.role === 'driver' && exp.created_by !== req.user.id)
    return res.status(403).json({ error: 'You can only edit expenses you added' });
  const b = req.body;
  db.prepare(`UPDATE expenses SET category=?, amount=?, litres=?, odometer=?, note=?, expense_date=? WHERE id=?`)
    .run(b.category, b.amount, b.litres || null, b.odometer || null, b.note || null, b.expense_date, req.params.id);
  res.json({ ok: true });
});
app.delete('/api/expenses/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM expenses WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Salary ----------
app.get('/api/salary', auth, (req, res) => {
  const base = 'SELECT s.*, d.name AS driver_name FROM salary_payments s JOIN drivers d ON s.driver_id=d.id';
  if (req.user.role === 'driver') {
    return res.json(db.prepare(base + ' WHERE s.driver_id=? ORDER BY s.id DESC').all(req.user.driver_id));
  }
  res.json(db.prepare(base + ' ORDER BY s.id DESC').all());
});
app.post('/api/salary', auth, adminOnly, (req, res) => {
  const b = req.body;
  if (!b.driver_id || !b.month || !b.amount) return res.status(400).json({ error: 'Driver, month and amount are required' });
  const r = db.prepare('INSERT INTO salary_payments (driver_id, month, amount, paid_on, mode, note) VALUES (?,?,?,?,?,?)')
    .run(b.driver_id, b.month, b.amount, b.paid_on || new Date().toISOString().slice(0, 10), b.mode || 'cash', b.note || null);
  res.json({ id: r.lastInsertRowid });
});
app.delete('/api/salary/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM salary_payments WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Tyres ----------
function tyreWithWarranty(t) {
  const today = new Date().toISOString().slice(0, 10);
  const endDate = t.status === 'running' ? today : (t.removed_date || today);
  const daysUsed = t.purchase_date ? Math.max(0, Math.round((new Date(endDate) - new Date(t.purchase_date)) / 86400000)) : null;
  const kmRun = (t.odometer_at_fitting != null && t.odometer_at_removal != null)
    ? Math.max(0, t.odometer_at_removal - t.odometer_at_fitting) : null;
  const warrantyDays = t.warranty_months ? t.warranty_months * 30 : null;
  let withinTime = warrantyDays == null ? null : (daysUsed != null ? daysUsed <= warrantyDays : null);
  let withinKm = t.warranty_km == null ? null : (kmRun != null ? kmRun <= t.warranty_km : null);
  // Claim eligible when tyre failed (burst/removed) and every defined warranty condition is satisfied
  let claim = null;
  if (['burst', 'removed', 'claim_filed', 'claim_rejected', 'refunded'].includes(t.status)) {
    if (withinTime === false || withinKm === false) claim = 'not_eligible';
    else if (withinTime === true || withinKm === true) claim = 'eligible';
    else claim = 'check_manually'; // no warranty info entered
  }
  return { ...t, days_used: daysUsed, km_run: kmRun, warranty_days: warrantyDays, claim_eligibility: claim };
}
app.get('/api/tyres', auth, (req, res) => {
  let rows;
  if (req.user.role === 'driver') {
    const d = db.prepare('SELECT truck_id FROM drivers WHERE id=?').get(req.user.driver_id);
    rows = d?.truck_id
      ? db.prepare('SELECT ty.*, t.reg_no FROM tyres ty LEFT JOIN trucks t ON ty.truck_id=t.id WHERE ty.truck_id=? ORDER BY ty.id DESC').all(d.truck_id)
      : [];
  } else {
    rows = db.prepare('SELECT ty.*, t.reg_no FROM tyres ty LEFT JOIN trucks t ON ty.truck_id=t.id ORDER BY ty.id DESC').all();
  }
  res.json(rows.map(tyreWithWarranty));
});
app.post('/api/tyres', auth, adminOnly, (req, res) => {
  const b = req.body;
  if (!b.brand) return res.status(400).json({ error: 'Tyre brand is required' });
  const r = db.prepare(`INSERT INTO tyres (truck_id, brand, serial_no, position, vendor, purchase_date, price,
    warranty_months, warranty_km, odometer_at_fitting, status, removed_date, odometer_at_removal, note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(b.truck_id || null, b.brand, b.serial_no || null, b.position || null, b.vendor || null,
      b.purchase_date || null, b.price || 0, b.warranty_months || null, b.warranty_km || null,
      b.odometer_at_fitting || null, b.status || 'running', b.removed_date || null,
      b.odometer_at_removal || null, b.note || null);
  // optionally record purchase as an expense
  if (b.add_expense && b.price > 0) {
    db.prepare(`INSERT INTO expenses (truck_id, category, amount, note, expense_date, created_by)
      VALUES (?,?,?,?,?,?)`).run(b.truck_id || null, 'tyre', b.price,
      `Tyre purchase: ${b.brand}${b.serial_no ? ' (' + b.serial_no + ')' : ''}`,
      b.purchase_date || new Date().toISOString().slice(0, 10), req.user.id);
  }
  res.json({ id: r.lastInsertRowid });
});
app.put('/api/tyres/:id', auth, adminOnly, (req, res) => {
  const b = req.body;
  db.prepare(`UPDATE tyres SET truck_id=?, brand=?, serial_no=?, position=?, vendor=?, purchase_date=?, price=?,
    warranty_months=?, warranty_km=?, odometer_at_fitting=?, status=?, removed_date=?, odometer_at_removal=?, note=? WHERE id=?`)
    .run(b.truck_id || null, b.brand, b.serial_no || null, b.position || null, b.vendor || null,
      b.purchase_date || null, b.price || 0, b.warranty_months || null, b.warranty_km || null,
      b.odometer_at_fitting || null, b.status || 'running', b.removed_date || null,
      b.odometer_at_removal || null, b.note || null, req.params.id);
  res.json({ ok: true });
});
app.delete('/api/tyres/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM tyres WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- Reports ----------
// Monthly balance sheet: income (freight of trips in month) vs expenses + salary
app.get('/api/reports/monthly', auth, adminOnly, (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7); // YYYY-MM
  const income = db.prepare(`SELECT IFNULL(SUM(freight_amount),0) s, COUNT(*) c FROM trips
    WHERE strftime('%Y-%m', COALESCE(start_date, created_at)) = ? AND status != 'cancelled'`).get(month);
  const byCat = db.prepare(`SELECT category, IFNULL(SUM(amount),0) total, COUNT(*) entries FROM expenses
    WHERE strftime('%Y-%m', expense_date) = ? GROUP BY category ORDER BY total DESC`).all(month);
  const expenseTotal = byCat.reduce((s, r) => s + r.total, 0);
  const salary = db.prepare(`SELECT IFNULL(SUM(amount),0) s FROM salary_payments WHERE month = ?`).get(month).s;
  const trips = db.prepare(`
    SELECT tr.id, tr.client_name, tr.origin, tr.destination, tr.pickup_location, tr.drop_location,
      tr.freight_amount, tr.status, tr.start_date, t.reg_no, d.name AS driver_name,
      (SELECT IFNULL(SUM(amount),0) FROM expenses WHERE trip_id = tr.id) AS trip_expense
    FROM trips tr JOIN trucks t ON tr.truck_id=t.id JOIN drivers d ON tr.driver_id=d.id
    WHERE strftime('%Y-%m', COALESCE(tr.start_date, tr.created_at)) = ? AND tr.status != 'cancelled'
    ORDER BY tr.start_date`).all(month)
    .map(t => ({ ...t, profit: t.freight_amount - t.trip_expense }));
  res.json({
    month,
    income: income.s, trip_count: income.c,
    expense_total: expenseTotal, expense_by_category: byCat,
    salary_total: salary,
    net: income.s - expenseTotal - salary,
    trips
  });
});

// ---------- GPS ----------
// Webhook: GPS provider / Traccar / device server pushes location here
// POST /api/gps/webhook?key=GPS_WEBHOOK_KEY  { device_id, lat, lng, speed, heading }
app.post('/api/gps/webhook', (req, res) => {
  if ((req.query.key || req.headers['x-gps-key']) !== GPS_WEBHOOK_KEY)
    return res.status(401).json({ error: 'Invalid GPS key' });
  const b = req.body || {};
  // Support Traccar forward format too: { device: {uniqueId}, position: {latitude, longitude, speed, course} }
  const deviceId = b.device_id || b.device?.uniqueId || b.uniqueId;
  const lat = b.lat ?? b.position?.latitude ?? b.latitude;
  const lng = b.lng ?? b.position?.longitude ?? b.longitude;
  const speed = b.speed ?? b.position?.speed ?? 0;
  const heading = b.heading ?? b.position?.course ?? null;
  if (!deviceId || lat == null || lng == null) return res.status(400).json({ error: 'device_id, lat and lng required' });
  const truck = db.prepare('SELECT id FROM trucks WHERE gps_device_id=?').get(String(deviceId));
  if (!truck) return res.status(404).json({ error: 'No truck registered with this GPS device ID' });
  db.prepare('INSERT INTO gps_positions (truck_id, lat, lng, speed, heading) VALUES (?,?,?,?,?)')
    .run(truck.id, lat, lng, speed, heading);
  res.json({ ok: true });
});

// Latest position of all trucks (admin) or own truck (driver)
app.get('/api/gps/latest', auth, (req, res) => {
  let trucks;
  if (req.user.role === 'driver') {
    const d = db.prepare('SELECT truck_id FROM drivers WHERE id=?').get(req.user.driver_id);
    trucks = d?.truck_id ? db.prepare('SELECT * FROM trucks WHERE id=?').all(d.truck_id) : [];
  } else {
    trucks = db.prepare('SELECT * FROM trucks').all();
  }
  const stmt = db.prepare('SELECT lat, lng, speed, heading, recorded_at FROM gps_positions WHERE truck_id=? ORDER BY id DESC LIMIT 1');
  const activeTrip = db.prepare(`SELECT client_name, origin, destination FROM trips WHERE truck_id=? AND status='in_transit' ORDER BY id DESC LIMIT 1`);
  res.json(trucks.map(t => ({
    truck_id: t.id, reg_no: t.reg_no, status: t.status,
    position: stmt.get(t.id) || null,
    trip: activeTrip.get(t.id) || null
  })));
});

// Route history of a truck (for trail on map)
app.get('/api/gps/history/:truckId', auth, (req, res) => {
  const truckId = Number(req.params.truckId);
  if (req.user.role === 'driver') {
    const d = db.prepare('SELECT truck_id FROM drivers WHERE id=?').get(req.user.driver_id);
    if (d?.truck_id !== truckId) return res.status(403).json({ error: 'Not your truck' });
  }
  const hours = Math.min(Number(req.query.hours) || 24, 168);
  res.json(db.prepare(`SELECT lat, lng, speed, recorded_at FROM gps_positions
    WHERE truck_id=? AND recorded_at >= datetime('now','localtime', ?) ORDER BY id ASC`)
    .all(truckId, `-${hours} hours`));
});

// ---------- Error handler ----------
app.use((err, req, res, next) => {
  console.error(err.message);
  res.status(400).json({ error: err.message || 'Something went wrong' });
});

app.listen(PORT, () => console.log(`Transport MS running →  http://localhost:${PORT}`));
