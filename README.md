# FleetDesk — Transport Business Management System

A complete web system for a transport business: trucks, drivers, trips & clients (with pickup/drop locations), expenses (fuel/toll/maintenance/tyre), **monthly balance sheet with net profit/loss**, **trip-wise P&L**, **tyre register with warranty claim checker**, documents with expiry alerts, driver salary, and **live GPS tracking on a map**.

## Reports & tyres
- **Reports P&L** (admin): pick any month → freight income − expenses − salary = net profit/loss, expense breakdown by category, and a trip-wise table showing each trip's freight, expenses and profit/loss.
- **Tyres** (admin edits, driver views own truck): record brand, serial no, position, price, warranty (months and/or km), odometer at fitting. When a tyre bursts/is removed, set the status + date + odometer — the system compares usage against the warranty and shows **"Warranty claim eligible"** or **"Warranty over — not refundable"** automatically. Tyre purchase can be auto-recorded as an expense so it flows into the monthly balance sheet.

Two roles:

| | Admin | Driver |
|---|---|---|
| Dashboard, all trucks, all drivers | ✅ Full add/edit/delete | ❌ |
| Trips & clients | ✅ Full control | 👁 Own trips only + update trip status |
| Expenses | ✅ All, delete allowed | ➕ Can add & edit own expenses only |
| Documents | ✅ Upload/delete | 👁 View own + own truck's docs |
| Salary | ✅ Record payments | 👁 View own payments |
| Live tracking | ✅ Whole fleet + route trail | 👁 Own truck only |
| Profile | ✅ Everything | ✏️ Own phone & address only |

## Quick start

```bash
cd transport-ms
npm install
npm start
```

Open **http://localhost:3000**

Default login: `admin` / `admin123` — **change this immediately** (Change password button in sidebar).

Create drivers from **Drivers → Add driver** and fill the "Driver app login" box to give each driver their own username/password. Drivers use the same website URL — the system automatically shows them only their own data.

## GPS tracking — how to connect the truck's GPS

The truck's GPS device sends location to a server. This system exposes a **webhook** that accepts positions:

```
POST http://YOUR-DOMAIN/api/gps/webhook?key=gps-secret-key
Content-Type: application/json

{ "device_id": "864893031234567", "lat": 26.2183, "lng": 78.1828, "speed": 54, "heading": 120 }
```

- `device_id` must match the **GPS device ID** you saved on the truck (Trucks → Edit → GPS device ID). Usually this is the device IMEI.
- Change the key with the env variable `GPS_WEBHOOK_KEY`.

### Option A — GPS provider with API/webhook (easiest)
If the client's GPS came from a provider (Loconav, Fleetx, LocoTrack, Onelap, WheelsEye etc.), ask the provider to **forward positions to your webhook URL**, or poll their API with a small cron script and POST into this webhook.

### Option B — Traccar (free, works with almost every Chinese GPS tracker)
Most truck GPS devices in India (GT06, TK103, Concox, Sinotrack…) speak standard protocols that [Traccar](https://www.traccar.org) understands.

1. Install Traccar on the same VPS.
2. Point the GPS device's server IP/port to your VPS (done via SMS command to the device — the vendor manual has the command, e.g. `SERVER,1,your-ip,5023,0#`).
3. In `traccar.xml` enable event forwarding:
   ```xml
   <entry key='forward.enable'>true</entry>
   <entry key='forward.url'>http://localhost:3000/api/gps/webhook?key=gps-secret-key</entry>
   <entry key='forward.json'>true</entry>
   ```
   The webhook already understands Traccar's JSON format (`device.uniqueId`, `position.latitude` …).

### Testing without a real device
```bash
curl -X POST "http://localhost:3000/api/gps/webhook?key=gps-secret-key" \
  -H "Content-Type: application/json" \
  -d '{"device_id":"TEST123","lat":26.2183,"lng":78.1828,"speed":45}'
```
(First add a truck with GPS device ID `TEST123`.) The marker appears on Live Tracking within 15 seconds.

## Deployment (VPS — Hostinger/DigitalOcean etc.)

```bash
# on server
npm install
JWT_SECRET="long-random-string" GPS_WEBHOOK_KEY="another-random-string" PORT=3000 node server.js
# better: run with pm2
npm i -g pm2
JWT_SECRET=... GPS_WEBHOOK_KEY=... pm2 start server.js --name fleetdesk
```
Put Nginx in front with a domain + free SSL (certbot). SQLite file `transport.db` and the `uploads/` folder are all the data — back them both up daily (a simple cron `cp` to another folder or rclone to Google Drive).

> Note: shared hosting won't work for this (needs Node + open port for GPS). A ₹300–500/month VPS is enough.

## Project structure
```
transport-ms/
├── server.js        # Express API, JWT auth, role checks, GPS webhook
├── db.js            # SQLite schema + default admin seed
├── public/
│   ├── index.html   # SPA shell (login + app)
│   ├── css/style.css
│   └── js/app.js    # All views, forms, Leaflet map
├── uploads/         # Document files (auto-created)
└── transport.db     # SQLite database (auto-created)
```
