/* ================= FleetDesk frontend ================= */
const $ = s => document.querySelector(s);
let TOKEN = localStorage.getItem('fd_token');
let ROLE = localStorage.getItem('fd_role');
let USERNAME = localStorage.getItem('fd_user');
let map = null, markers = {}, trailLayer = null, gpsTimer = null;
let cache = { trucks: [], drivers: [], trips: [] };

const fmt = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const plate = r => `<span class="plate plate-chip"><span class="plate-ind">IND</span>${esc(r)}</span>`;
const daysTo = d => Math.ceil((new Date(d) - new Date()) / 86400000);

/* ---------- API ---------- */
async function api(path, opts = {}) {
  opts.headers = Object.assign({}, opts.headers, { Authorization: 'Bearer ' + TOKEN });
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const r = await fetch('/api' + path, opts);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { logout(); throw new Error(data.error || 'Login required'); }
  if (!r.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add('hidden'), 2600);
}

/* ---------- Auth ---------- */
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginError').classList.add('hidden');
  try {
    const r = await fetch('/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: $('#loginUser').value.trim(), password: $('#loginPass').value })
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    TOKEN = data.token; ROLE = data.role; USERNAME = data.username;
    localStorage.setItem('fd_token', TOKEN);
    localStorage.setItem('fd_role', ROLE);
    localStorage.setItem('fd_user', USERNAME);
    startApp();
  } catch (err) {
    $('#loginError').textContent = err.message;
    $('#loginError').classList.remove('hidden');
  }
});
function logout() {
  localStorage.clear(); TOKEN = null;
  stopGps();
  $('#app').classList.add('hidden');
  $('#loginScreen').classList.remove('hidden');
}
$('#btnLogout').onclick = logout;
$('#btnPassword').onclick = () => openModal('Change password', `
  <div class="form-grid">
    <div class="field full"><label>Old password</label><input type="password" id="f_old"></div>
    <div class="field full"><label>New password (min 6 chars)</label><input type="password" id="f_new"></div>
  </div>
  <div class="form-actions"><button class="btn btn-primary" onclick="savePassword()">Update</button></div>`);
async function savePassword() {
  try {
    await api('/change-password', { method: 'POST', body: { old_password: $('#f_old').value, new_password: $('#f_new').value } });
    closeModal(); toast('Password updated');
  } catch (e) { toast(e.message, true); }
}

/* ---------- Navigation ---------- */
const ADMIN_MENU = [
  ['dashboard', '⌂', 'Dashboard'], ['tracking', '◎', 'Live tracking'], ['trips', '⇄', 'Trips & clients'],
  ['reports', '∑', 'Reports P&L'], ['trucks', '▣', 'Trucks'], ['tyres', '◍', 'Tyres'],
  ['drivers', '☺', 'Drivers'], ['expenses', '₹', 'Expenses'],
  ['documents', '▤', 'Documents'], ['salary', '✓', 'Salary'],
];
const DRIVER_MENU = [
  ['mytrips', '⇄', 'My trips'], ['expenses', '₹', 'My expenses'], ['tracking', '◎', 'My truck'],
  ['tyres', '◍', 'Tyres'], ['documents', '▤', 'Documents'], ['salary', '✓', 'My salary'], ['profile', '☺', 'My profile'],
];
function buildNav() {
  const menu = ROLE === 'admin' ? ADMIN_MENU : DRIVER_MENU;
  const links = menu.map(([id, ico, label]) =>
    `<a href="#${id}" data-page="${id}"><span class="ico">${ico}</span>${label}</a>`).join('');
  $('#nav').innerHTML = links;
  $('#mobileNav').innerHTML = menu.map(([id, ico, label]) =>
    `<a href="#${id}" data-page="${id}"><span class="ico">${ico}</span>${label.split(' ')[0]}</a>`).join('');
}
window.addEventListener('hashchange', route);
function route() {
  const page = location.hash.replace('#', '') || (ROLE === 'admin' ? 'dashboard' : 'mytrips');
  document.querySelectorAll('[data-page]').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  stopGps();
  const views = {
    dashboard: viewDashboard, tracking: viewTracking, trips: viewTrips, mytrips: viewTrips,
    trucks: viewTrucks, drivers: viewDrivers, expenses: viewExpenses,
    documents: viewDocuments, salary: viewSalary, profile: viewProfile,
    reports: viewReports, tyres: viewTyres
  };
  (views[page] || viewDashboard)();
}
async function startApp() {
  $('#loginScreen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#userName').textContent = USERNAME;
  $('#userRole').textContent = ROLE;
  buildNav();
  await refreshCache();
  route();
}
async function refreshCache() {
  try {
    [cache.trucks, cache.drivers, cache.trips] = await Promise.all([
      api('/trucks'), api('/drivers'), api('/trips')
    ]);
  } catch (e) { /* handled by 401 */ }
}
function setPage(title, actionsHtml = '') {
  $('#pageTitle').textContent = title;
  $('#pageActions').innerHTML = actionsHtml;
}

/* ---------- Modal ---------- */
function openModal(title, bodyHtml) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modal').classList.remove('hidden');
}
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', e => { if (e.target === $('#modal')) closeModal(); });

/* ================= DASHBOARD (admin) ================= */
async function viewDashboard() {
  setPage('Dashboard');
  const v = $('#view'); v.innerHTML = '<div class="empty">Loading…</div>';
  const d = await api('/dashboard');
  v.innerHTML = `
    <div class="stat-grid">
      <div class="stat"><div class="label">Trucks</div><div class="value">${d.trucks}</div></div>
      <div class="stat"><div class="label">On trip</div><div class="value">${d.onTrip}</div></div>
      <div class="stat"><div class="label">Active drivers</div><div class="value">${d.drivers}</div></div>
      <div class="stat"><div class="label">Running trips</div><div class="value">${d.activeTrips}</div></div>
      <div class="stat"><div class="label">This month freight</div><div class="value">${fmt(d.monthFreight)}</div></div>
      <div class="stat warn"><div class="label">This month expense</div><div class="value">${fmt(d.monthExpense)}</div></div>
    </div>
    <div class="grid-2">
      <div class="card">
        <h3>Documents expiring in 30 days</h3>
        ${d.expiring.length ? `<div class="table-wrap" style="box-shadow:none"><table style="min-width:0">
          <thead><tr><th>Document</th><th>Belongs to</th><th>Expiry</th></tr></thead><tbody>
          ${d.expiring.map(x => {
            const dd = daysTo(x.expiry_date);
            return `<tr><td>${esc(x.doc_type)}</td><td>${esc(x.entity_name || '-')}</td>
            <td><span class="badge ${dd < 0 ? 'b-red' : dd <= 10 ? 'b-red' : 'b-amber'}">${dd < 0 ? 'Expired' : dd + ' days'}</span> <span class="muted num">${x.expiry_date}</span></td></tr>`;
          }).join('')}</tbody></table></div>` : '<p class="muted">Nothing expiring soon. All documents are in order.</p>'}
      </div>
      <div class="card">
        <h3>Recent expenses</h3>
        ${d.recentExpenses.length ? `<div class="table-wrap" style="box-shadow:none"><table style="min-width:0">
          <thead><tr><th>Date</th><th>Category</th><th>Truck</th><th>Amount</th></tr></thead><tbody>
          ${d.recentExpenses.map(e => `<tr><td class="num">${e.expense_date}</td><td>${esc(e.category)}</td>
            <td>${e.reg_no ? plate(e.reg_no) : '-'}</td><td class="num">${fmt(e.amount)}</td></tr>`).join('')}
          </tbody></table></div>` : '<p class="muted">No expenses recorded yet. Add one from the Expenses page.</p>'}
      </div>
    </div>`;
}

/* ================= LIVE TRACKING ================= */
async function viewTracking() {
  setPage(ROLE === 'admin' ? 'Live tracking' : 'My truck');
  $('#view').innerHTML = `
    <div id="map"></div>
    <div class="map-legend">
      <span>● Position updates every 15 seconds</span>
      <span id="trailInfo"></span>
    </div>
    <div class="card" style="margin-top:16px"><h3>Fleet position</h3><div id="fleetList"></div></div>`;
  map = L.map('map').setView([23.25, 77.41], 6);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors', maxZoom: 18
  }).addTo(map);
  markers = {};
  await refreshGps(true);
  gpsTimer = setInterval(() => refreshGps(false), 15000);
}
function stopGps() { if (gpsTimer) { clearInterval(gpsTimer); gpsTimer = null; } if (map) { map.remove(); map = null; } }
async function refreshGps(fit) {
  if (!map) return;
  const data = await api('/gps/latest');
  const pts = [];
  const rows = data.map(t => {
    if (t.position) {
      const { lat, lng, speed, recorded_at } = t.position;
      pts.push([lat, lng]);
      const popup = `<div class="truck-pop"><b>${esc(t.reg_no)}</b><br>
        Speed: ${Math.round(speed || 0)} km/h<br>
        ${t.trip ? `Trip: ${esc(t.trip.origin)} → ${esc(t.trip.destination)}<br>Client: ${esc(t.trip.client_name)}<br>` : ''}
        <span style="color:#777">Updated ${esc(recorded_at)}</span><br>
        <a href="#" onclick="showTrail(${t.truck_id});return false">Show today's route</a></div>`;
      if (markers[t.truck_id]) { markers[t.truck_id].setLatLng([lat, lng]).setPopupContent(popup); }
      else { markers[t.truck_id] = L.marker([lat, lng]).addTo(map).bindPopup(popup); }
    }
    return `<tr><td>${plate(t.reg_no)}</td>
      <td><span class="badge ${t.status === 'on_trip' ? 'b-green' : t.status === 'maintenance' ? 'b-amber' : 'b-grey'}">${t.status.replace('_', ' ')}</span></td>
      <td>${t.trip ? esc(t.trip.origin) + ' → ' + esc(t.trip.destination) : '<span class="muted">No active trip</span>'}</td>
      <td class="num">${t.position ? Math.round(t.position.speed || 0) + ' km/h' : '<span class="muted">No GPS data yet</span>'}</td>
      <td class="muted num">${t.position ? t.position.recorded_at : '-'}</td></tr>`;
  }).join('');
  $('#fleetList').innerHTML = data.length ? `<div class="table-wrap" style="box-shadow:none"><table>
    <thead><tr><th>Truck</th><th>Status</th><th>Current trip</th><th>Speed</th><th>Last update</th></tr></thead>
    <tbody>${rows}</tbody></table></div>` : '<p class="muted">No trucks added yet.</p>';
  if (fit && pts.length) map.fitBounds(pts, { padding: [40, 40], maxZoom: 12 });
}
async function showTrail(truckId) {
  const hist = await api('/gps/history/' + truckId + '?hours=24');
  if (trailLayer) map.removeLayer(trailLayer);
  if (!hist.length) return toast('No route history in last 24 hours', true);
  trailLayer = L.polyline(hist.map(p => [p.lat, p.lng]), { color: '#17603F', weight: 4, opacity: .8 }).addTo(map);
  map.fitBounds(trailLayer.getBounds(), { padding: [30, 30] });
  $('#trailInfo').textContent = `Route trail: last 24 hrs, ${hist.length} points`;
}

/* ================= TRUCKS ================= */
async function viewTrucks() {
  setPage('Trucks', ROLE === 'admin' ? `<button class="btn btn-primary" onclick="truckForm()">+ Add truck</button>` : '');
  cache.trucks = await api('/trucks');
  const rows = cache.trucks.map(t => `<tr>
    <td>${plate(t.reg_no)}</td><td>${esc(t.model || '-')}</td>
    <td class="num">${t.capacity_tons ? t.capacity_tons + ' T' : '-'}</td>
    <td class="num">${esc(t.gps_device_id || '-')}</td>
    <td>${esc(t.driver_name || '<span class="muted">Unassigned</span>')}</td>
    <td><span class="badge ${t.status === 'on_trip' ? 'b-green' : t.status === 'maintenance' ? 'b-amber' : t.status === 'inactive' ? 'b-red' : 'b-grey'}">${t.status.replace('_', ' ')}</span></td>
    ${ROLE === 'admin' ? `<td><div class="row-actions">
      <button class="btn-icon" title="Edit" onclick="truckForm(${t.id})">✎</button>
      <button class="btn-icon" title="Delete" onclick="del('trucks',${t.id},'Delete this truck? Its trips and expenses history remain but lose the link.')">🗑</button>
    </div></td>` : ''}</tr>`).join('');
  $('#view').innerHTML = table(['Reg. no', 'Model', 'Capacity', 'GPS device ID', 'Driver', 'Status', ROLE === 'admin' ? '' : null], rows, 'No trucks yet. Add your first truck to begin.');
}
function truckForm(id) {
  const t = cache.trucks.find(x => x.id === id) || {};
  openModal(id ? 'Edit truck' : 'Add truck', `
    <div class="form-grid">
      <div class="field"><label>Registration no *</label><input id="f_reg" value="${esc(t.reg_no || '')}" placeholder="MP07 GA 1234"></div>
      <div class="field"><label>Model</label><input id="f_model" value="${esc(t.model || '')}" placeholder="Tata 1918"></div>
      <div class="field"><label>Capacity (tons)</label><input id="f_cap" type="number" step="0.5" value="${t.capacity_tons || ''}"></div>
      <div class="field"><label>GPS device ID</label><input id="f_gps" value="${esc(t.gps_device_id || '')}" placeholder="IMEI / device ID"><div class="form-hint">Same ID your GPS provider sends in the webhook</div></div>
      <div class="field"><label>Status</label><select id="f_status">
        ${['idle', 'on_trip', 'maintenance', 'inactive'].map(s => `<option ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="field"><label>Purchase date</label><input id="f_pdate" type="date" value="${t.purchase_date || ''}"></div>
      <div class="field full"><label>Notes</label><input id="f_notes" value="${esc(t.notes || '')}"></div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveTruck(${id || 'null'})">Save truck</button></div>`);
}
async function saveTruck(id) {
  const body = { reg_no: $('#f_reg').value, model: $('#f_model').value, capacity_tons: $('#f_cap').value || null,
    gps_device_id: $('#f_gps').value || null, status: $('#f_status').value, purchase_date: $('#f_pdate').value || null, notes: $('#f_notes').value };
  try {
    await api(id ? '/trucks/' + id : '/trucks', { method: id ? 'PUT' : 'POST', body });
    closeModal(); toast('Truck saved'); await refreshCache(); viewTrucks();
  } catch (e) { toast(e.message, true); }
}

/* ================= DRIVERS ================= */
async function viewDrivers() {
  setPage('Drivers', `<button class="btn btn-primary" onclick="driverForm()">+ Add driver</button>`);
  cache.drivers = await api('/drivers');
  const rows = cache.drivers.map(d => {
    const lic = d.license_expiry ? daysTo(d.license_expiry) : null;
    return `<tr>
    <td><strong>${esc(d.name)}</strong><br><span class="muted num">${esc(d.phone || '')}</span></td>
    <td class="num">${esc(d.license_no || '-')}<br>${lic !== null ? `<span class="badge ${lic < 0 ? 'b-red' : lic < 30 ? 'b-amber' : 'b-green'}">${lic < 0 ? 'License expired' : 'Valid ' + lic + 'd'}</span>` : ''}</td>
    <td>${d.reg_no ? plate(d.reg_no) : '<span class="muted">No truck</span>'}</td>
    <td class="num">${fmt(d.monthly_salary)}/mo</td>
    <td class="num">${esc(d.username || '<span class="muted">No login</span>')}</td>
    <td><span class="badge ${d.status === 'active' ? 'b-green' : 'b-grey'}">${d.status}</span></td>
    <td><div class="row-actions">
      <button class="btn-icon" onclick="driverForm(${d.id})">✎</button>
      <button class="btn-icon" onclick="del('drivers',${d.id},'Delete this driver and their login?')">🗑</button>
    </div></td></tr>`;
  }).join('');
  $('#view').innerHTML = table(['Driver', 'License', 'Truck', 'Salary', 'Login', 'Status', ''], rows, 'No drivers yet.');
}
function driverForm(id) {
  const d = cache.drivers.find(x => x.id === id) || {};
  openModal(id ? 'Edit driver' : 'Add driver', `
    <div class="form-grid">
      <div class="field"><label>Name *</label><input id="f_name" value="${esc(d.name || '')}"></div>
      <div class="field"><label>Phone</label><input id="f_phone" value="${esc(d.phone || '')}"></div>
      <div class="field"><label>License no</label><input id="f_lic" value="${esc(d.license_no || '')}"></div>
      <div class="field"><label>License expiry</label><input id="f_licexp" type="date" value="${d.license_expiry || ''}"></div>
      <div class="field"><label>Aadhaar no</label><input id="f_aadhaar" value="${esc(d.aadhaar_no || '')}"></div>
      <div class="field"><label>Joining date</label><input id="f_join" type="date" value="${d.joining_date || ''}"></div>
      <div class="field"><label>Monthly salary (₹)</label><input id="f_sal" type="number" value="${d.monthly_salary || ''}"></div>
      <div class="field"><label>Assigned truck</label><select id="f_truck"><option value="">— None —</option>
        ${cache.trucks.map(t => `<option value="${t.id}" ${d.truck_id === t.id ? 'selected' : ''}>${esc(t.reg_no)}</option>`).join('')}</select></div>
      <div class="field full"><label>Address</label><input id="f_addr" value="${esc(d.address || '')}"></div>
      <div class="field"><label>Status</label><select id="f_dstatus">
        <option ${d.status === 'active' ? 'selected' : ''}>active</option><option ${d.status === 'inactive' ? 'selected' : ''}>inactive</option></select></div>
      <fieldset class="login-box"><legend>Driver app login</legend>
        <div class="field"><label>Username</label><input id="f_duser" value="${esc(d.username || '')}"></div>
        <div class="field"><label>${d.username ? 'New password (blank = unchanged)' : 'Password'}</label><input id="f_dpass" type="text" placeholder="min 6 chars"></div>
      </fieldset>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveDriver(${id || 'null'})">Save driver</button></div>`);
}
async function saveDriver(id) {
  const body = {
    name: $('#f_name').value, phone: $('#f_phone').value, license_no: $('#f_lic').value,
    license_expiry: $('#f_licexp').value || null, aadhaar_no: $('#f_aadhaar').value,
    joining_date: $('#f_join').value || null, monthly_salary: $('#f_sal').value || 0,
    truck_id: $('#f_truck').value || null, status: $('#f_dstatus').value, address: $('#f_addr').value,
    username: $('#f_duser').value.trim() || null, password: $('#f_dpass').value || null
  };
  try {
    await api(id ? '/drivers/' + id : '/drivers', { method: id ? 'PUT' : 'POST', body });
    closeModal(); toast('Driver saved'); await refreshCache(); viewDrivers();
  } catch (e) { toast(e.message, true); }
}

/* ================= TRIPS ================= */
async function viewTrips() {
  const isAdmin = ROLE === 'admin';
  setPage(isAdmin ? 'Trips & clients' : 'My trips', isAdmin ? `<button class="btn btn-primary" onclick="tripForm()">+ New trip</button>` : '');
  cache.trips = await api('/trips');
  const badge = s => ({ scheduled: 'b-amber', in_transit: 'b-green', completed: 'b-grey', cancelled: 'b-red' }[s]);
  const rows = cache.trips.map(t => {
    const profit = t.freight_amount - t.total_expense;
    return `<tr>
    <td><strong>${esc(t.origin)} → ${esc(t.destination)}</strong>
      ${t.pickup_location ? `<br><span class="muted">↑ ${esc(t.pickup_location)}</span>` : ''}
      ${t.drop_location ? `<br><span class="muted">↓ ${esc(t.drop_location)}</span>` : ''}
      ${t.material ? `<br><span class="muted">${esc(t.material)}</span>` : ''}</td>
    <td>${esc(t.client_name)}<br><span class="muted num">${esc(t.client_phone || '')}</span></td>
    <td>${plate(t.reg_no)}<br><span class="muted">${esc(t.driver_name)}</span></td>
    <td class="num">${t.start_date || '-'}</td>
    <td class="num">Freight ${fmt(t.freight_amount)}<br><span class="muted">Spent ${fmt(t.total_expense)}</span><br>
      <span class="badge ${profit >= 0 ? 'b-green' : 'b-red'}">${profit >= 0 ? 'Profit' : 'Loss'} ${fmt(Math.abs(profit))}</span></td>
    <td><span class="badge ${badge(t.status)}">${t.status.replace('_', ' ')}</span></td>
    <td><div class="row-actions">
      ${isAdmin ? `<button class="btn-icon" onclick="tripForm(${t.id})">✎</button>
      <button class="btn-icon" onclick="del('trips',${t.id},'Delete this trip?')">🗑</button>`
      : `<button class="btn-icon" title="Update status" onclick="tripStatusForm(${t.id})">✎</button>`}
    </div></td></tr>`;
  }).join('');
  $('#view').innerHTML = table(['Route', 'Client', 'Truck / driver', 'Start', 'Money & P/L', 'Status', ''], rows, 'No trips yet.');
}
function tripForm(id) {
  const t = cache.trips.find(x => x.id === id) || {};
  openModal(id ? 'Edit trip' : 'New trip', `
    <div class="form-grid">
      <div class="field"><label>Truck *</label><select id="f_ttruck">
        ${cache.trucks.map(x => `<option value="${x.id}" ${t.truck_id === x.id ? 'selected' : ''}>${esc(x.reg_no)}</option>`).join('')}</select></div>
      <div class="field"><label>Driver *</label><select id="f_tdriver">
        ${cache.drivers.map(x => `<option value="${x.id}" ${t.driver_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Client name *</label><input id="f_client" value="${esc(t.client_name || '')}"></div>
      <div class="field"><label>Client phone</label><input id="f_cphone" value="${esc(t.client_phone || '')}"></div>
      <div class="field"><label>From (city) *</label><input id="f_origin" value="${esc(t.origin || '')}" placeholder="Gwalior"></div>
      <div class="field"><label>To (city) *</label><input id="f_dest" value="${esc(t.destination || '')}" placeholder="Indore"></div>
      <div class="field full"><label>Pickup location (exact address)</label><input id="f_pickup" value="${esc(t.pickup_location || '')}" placeholder="Plot 12, Malanpur Industrial Area, Gwalior"></div>
      <div class="field full"><label>Drop location (exact address)</label><input id="f_drop" value="${esc(t.drop_location || '')}" placeholder="Warehouse 4, Dewas Naka, Indore"></div>
      <div class="field"><label>Material</label><input id="f_material" value="${esc(t.material || '')}" placeholder="Stone, cement…"></div>
      <div class="field"><label>Status</label><select id="f_tstatus">
        ${['scheduled', 'in_transit', 'completed', 'cancelled'].map(s => `<option ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="field"><label>Freight amount (₹)</label><input id="f_freight" type="number" value="${t.freight_amount || ''}"></div>
      <div class="field"><label>Advance received (₹)</label><input id="f_advance" type="number" value="${t.advance_amount || ''}"></div>
      <div class="field"><label>Start date</label><input id="f_start" type="date" value="${t.start_date || ''}"></div>
      <div class="field"><label>End date</label><input id="f_end" type="date" value="${t.end_date || ''}"></div>
      <div class="field full"><label>Notes</label><textarea id="f_tnotes" rows="2">${esc(t.notes || '')}</textarea></div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveTrip(${id || 'null'})">Save trip</button></div>`);
}
async function saveTrip(id) {
  const body = {
    truck_id: $('#f_ttruck').value, driver_id: $('#f_tdriver').value, client_name: $('#f_client').value,
    client_phone: $('#f_cphone').value, origin: $('#f_origin').value, destination: $('#f_dest').value,
    pickup_location: $('#f_pickup').value, drop_location: $('#f_drop').value,
    material: $('#f_material').value, status: $('#f_tstatus').value, freight_amount: $('#f_freight').value || 0,
    advance_amount: $('#f_advance').value || 0, start_date: $('#f_start').value || null,
    end_date: $('#f_end').value || null, notes: $('#f_tnotes').value
  };
  try {
    await api(id ? '/trips/' + id : '/trips', { method: id ? 'PUT' : 'POST', body });
    closeModal(); toast('Trip saved'); await refreshCache(); viewTrips();
  } catch (e) { toast(e.message, true); }
}
function tripStatusForm(id) {
  const t = cache.trips.find(x => x.id === id);
  openModal('Update trip status', `
    <p class="muted" style="margin-bottom:14px">${esc(t.origin)} → ${esc(t.destination)} · ${esc(t.client_name)}</p>
    <div class="form-grid">
      <div class="field full"><label>Status</label><select id="f_tstatus">
        ${['scheduled', 'in_transit', 'completed'].map(s => `<option ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div class="field full"><label>Notes</label><textarea id="f_tnotes" rows="2">${esc(t.notes || '')}</textarea></div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveTripStatus(${id})">Update</button></div>`);
}
async function saveTripStatus(id) {
  try {
    await api('/trips/' + id, { method: 'PUT', body: { status: $('#f_tstatus').value, notes: $('#f_tnotes').value } });
    closeModal(); toast('Trip updated'); await refreshCache(); viewTrips();
  } catch (e) { toast(e.message, true); }
}

/* ================= EXPENSES ================= */
async function viewExpenses() {
  setPage(ROLE === 'admin' ? 'Expenses' : 'My expenses', `<button class="btn btn-primary" onclick="expenseForm()">+ Add expense</button>`);
  const list = await api('/expenses');
  const total = list.reduce((s, e) => s + e.amount, 0);
  const rows = list.map(e => `<tr>
    <td class="num">${e.expense_date}</td>
    <td><span class="badge ${e.category === 'fuel' ? 'b-amber' : e.category === 'toll' ? 'b-green' : 'b-grey'}">${e.category}</span></td>
    <td class="num">${fmt(e.amount)}${e.litres ? `<br><span class="muted">${e.litres} L</span>` : ''}</td>
    <td>${e.reg_no ? plate(e.reg_no) : '-'}</td>
    <td>${esc(e.driver_name || '-')}</td>
    <td>${e.origin ? esc(e.origin) + ' → ' + esc(e.destination) : '<span class="muted">General</span>'}</td>
    <td>${esc(e.note || '')}</td>
    <td><div class="row-actions">
      <button class="btn-icon" onclick='expenseForm(${JSON.stringify(e).replace(/'/g, "&#39;")})'>✎</button>
      ${ROLE === 'admin' ? `<button class="btn-icon" onclick="del('expenses',${e.id},'Delete this expense?')">🗑</button>` : ''}
    </div></td></tr>`).join('');
  $('#view').innerHTML = `
    <div class="stat-grid" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">
      <div class="stat"><div class="label">Total shown (${list.length} entries)</div><div class="value">${fmt(total)}</div></div>
    </div>` + table(['Date', 'Category', 'Amount', 'Truck', 'Driver', 'Trip', 'Note', ''], rows, 'No expenses recorded yet.');
}
function expenseForm(e) {
  e = e || {};
  const isAdmin = ROLE === 'admin';
  const myTrips = cache.trips.filter(t => t.status !== 'cancelled');
  openModal(e.id ? 'Edit expense' : 'Add expense', `
    <div class="form-grid">
      <div class="field"><label>Category *</label><select id="f_cat">
        ${['fuel', 'toll', 'maintenance', 'tyre', 'food', 'police', 'loading', 'other'].map(c => `<option ${e.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="field"><label>Amount (₹) *</label><input id="f_amt" type="number" step="0.01" value="${e.amount || ''}"></div>
      <div class="field"><label>Litres (fuel only)</label><input id="f_litres" type="number" step="0.01" value="${e.litres || ''}"></div>
      <div class="field"><label>Odometer (km)</label><input id="f_odo" type="number" value="${e.odometer || ''}"></div>
      <div class="field"><label>Date</label><input id="f_edate" type="date" value="${e.expense_date || new Date().toISOString().slice(0, 10)}"></div>
      <div class="field"><label>Trip</label><select id="f_etrip"><option value="">— General / no trip —</option>
        ${myTrips.map(t => `<option value="${t.id}" ${e.trip_id === t.id ? 'selected' : ''}>${esc(t.origin)} → ${esc(t.destination)} (${esc(t.reg_no)})</option>`).join('')}</select></div>
      ${isAdmin && !e.id ? `
      <div class="field"><label>Truck</label><select id="f_etruck"><option value="">—</option>
        ${cache.trucks.map(t => `<option value="${t.id}">${esc(t.reg_no)}</option>`).join('')}</select></div>
      <div class="field"><label>Driver</label><select id="f_edriver"><option value="">—</option>
        ${cache.drivers.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>` : ''}
      <div class="field full"><label>Note</label><input id="f_enote" value="${esc(e.note || '')}" placeholder="Toll plaza name, pump name…"></div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveExpense(${e.id || 'null'})">Save expense</button></div>`);
}
async function saveExpense(id) {
  const body = {
    category: $('#f_cat').value, amount: $('#f_amt').value, litres: $('#f_litres').value || null,
    odometer: $('#f_odo').value || null, expense_date: $('#f_edate').value, note: $('#f_enote').value,
    trip_id: $('#f_etrip')?.value || null,
    truck_id: $('#f_etruck')?.value || null, driver_id: $('#f_edriver')?.value || null
  };
  try {
    await api(id ? '/expenses/' + id : '/expenses', { method: id ? 'PUT' : 'POST', body });
    closeModal(); toast('Expense saved'); viewExpenses();
  } catch (e) { toast(e.message, true); }
}

/* ================= DOCUMENTS ================= */
async function viewDocuments() {
  setPage('Documents', ROLE === 'admin' ? `<button class="btn btn-primary" onclick="docForm()">+ Upload document</button>` : '');
  const docs = await api('/documents');
  const rows = docs.map(d => {
    const dd = d.expiry_date ? daysTo(d.expiry_date) : null;
    return `<tr>
    <td><strong>${esc(d.doc_type)}</strong><br><span class="muted num">${esc(d.doc_no || '')}</span></td>
    <td><span class="badge b-grey">${d.entity_type}</span> ${d.entity_type === 'truck' && d.entity_name ? plate(d.entity_name) : esc(d.entity_name || '-')}</td>
    <td class="num">${d.expiry_date || '-'}<br>${dd !== null ? `<span class="badge ${dd < 0 ? 'b-red' : dd < 30 ? 'b-amber' : 'b-green'}">${dd < 0 ? 'Expired' : dd + ' days left'}</span>` : ''}</td>
    <td>${d.file_path ? `<a href="${d.file_path}" target="_blank">View file</a>` : '<span class="muted">No file</span>'}</td>
    ${ROLE === 'admin' ? `<td><div class="row-actions"><button class="btn-icon" onclick="del('documents',${d.id},'Delete this document?')">🗑</button></div></td>` : ''}</tr>`;
  }).join('');
  $('#view').innerHTML = table(['Document', 'Belongs to', 'Expiry', 'File', ROLE === 'admin' ? '' : null], rows, 'No documents uploaded.');
}
function docForm() {
  openModal('Upload document', `
    <div class="form-grid">
      <div class="field"><label>For *</label><select id="f_dtype" onchange="docEntityOptions()">
        <option value="truck">Truck</option><option value="driver">Driver</option></select></div>
      <div class="field"><label>Select *</label><select id="f_dentity"></select></div>
      <div class="field"><label>Document type *</label><select id="f_docname">
        ${['RC Book', 'Insurance', 'National Permit', 'Fitness Certificate', 'PUC', 'Road Tax', 'Driving License', 'Aadhaar Card', 'Other'].map(x => `<option>${x}</option>`).join('')}</select></div>
      <div class="field"><label>Document no</label><input id="f_docno"></div>
      <div class="field"><label>Issue date</label><input id="f_dissue" type="date"></div>
      <div class="field"><label>Expiry date</label><input id="f_dexp" type="date"></div>
      <div class="field full"><label>File (JPG / PNG / PDF, max 8 MB)</label><input id="f_dfile" type="file" accept=".jpg,.jpeg,.png,.webp,.pdf"></div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveDoc()">Upload</button></div>`);
  docEntityOptions();
}
function docEntityOptions() {
  const type = $('#f_dtype').value;
  const list = type === 'truck' ? cache.trucks.map(t => [t.id, t.reg_no]) : cache.drivers.map(d => [d.id, d.name]);
  $('#f_dentity').innerHTML = list.map(([id, name]) => `<option value="${id}">${esc(name)}</option>`).join('');
}
async function saveDoc() {
  const fd = new FormData();
  fd.append('entity_type', $('#f_dtype').value);
  fd.append('entity_id', $('#f_dentity').value);
  fd.append('doc_type', $('#f_docname').value);
  fd.append('doc_no', $('#f_docno').value);
  fd.append('issue_date', $('#f_dissue').value);
  fd.append('expiry_date', $('#f_dexp').value);
  if ($('#f_dfile').files[0]) fd.append('file', $('#f_dfile').files[0]);
  try {
    await api('/documents', { method: 'POST', body: fd });
    closeModal(); toast('Document uploaded'); viewDocuments();
  } catch (e) { toast(e.message, true); }
}

/* ================= SALARY ================= */
async function viewSalary() {
  setPage(ROLE === 'admin' ? 'Salary payments' : 'My salary', ROLE === 'admin' ? `<button class="btn btn-primary" onclick="salaryForm()">+ Record payment</button>` : '');
  const list = await api('/salary');
  const rows = list.map(s => `<tr>
    <td>${esc(s.driver_name)}</td><td class="num">${s.month}</td>
    <td class="num">${fmt(s.amount)}</td><td class="num">${s.paid_on}</td>
    <td><span class="badge b-grey">${esc(s.mode)}</span></td><td>${esc(s.note || '')}</td>
    ${ROLE === 'admin' ? `<td><div class="row-actions"><button class="btn-icon" onclick="del('salary',${s.id},'Delete this salary record?')">🗑</button></div></td>` : ''}</tr>`).join('');
  $('#view').innerHTML = table(['Driver', 'Month', 'Amount', 'Paid on', 'Mode', 'Note', ROLE === 'admin' ? '' : null], rows, 'No salary payments recorded.');
}
function salaryForm() {
  const thisMonth = new Date().toISOString().slice(0, 7);
  openModal('Record salary payment', `
    <div class="form-grid">
      <div class="field"><label>Driver *</label><select id="f_sdriver">
        ${cache.drivers.map(d => `<option value="${d.id}" data-sal="${d.monthly_salary || 0}">${esc(d.name)} (${fmt(d.monthly_salary)}/mo)</option>`).join('')}</select></div>
      <div class="field"><label>Month *</label><input id="f_smonth" type="month" value="${thisMonth}"></div>
      <div class="field"><label>Amount (₹) *</label><input id="f_samt" type="number"></div>
      <div class="field"><label>Paid on</label><input id="f_spaid" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="field"><label>Mode</label><select id="f_smode"><option>cash</option><option>UPI</option><option>bank transfer</option></select></div>
      <div class="field"><label>Note</label><input id="f_snote" placeholder="Advance adjusted, bonus…"></div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveSalary()">Save payment</button></div>`);
  const sel = $('#f_sdriver');
  const fill = () => { $('#f_samt').value = sel.selectedOptions[0]?.dataset.sal || ''; };
  sel.onchange = fill; fill();
}
async function saveSalary() {
  try {
    await api('/salary', { method: 'POST', body: {
      driver_id: $('#f_sdriver').value, month: $('#f_smonth').value, amount: $('#f_samt').value,
      paid_on: $('#f_spaid').value, mode: $('#f_smode').value, note: $('#f_snote').value } });
    closeModal(); toast('Salary payment recorded'); viewSalary();
  } catch (e) { toast(e.message, true); }
}

/* ================= DRIVER PROFILE ================= */
async function viewProfile() {
  setPage('My profile');
  const [d] = await api('/drivers');
  if (!d) { $('#view').innerHTML = '<div class="empty">Profile not found — contact your admin.</div>'; return; }
  $('#view').innerHTML = `
    <div class="card" style="max-width:560px">
      <h3>${esc(d.name)}</h3>
      <div class="form-grid" style="margin-top:14px">
        <div class="field"><label>Phone</label><input id="f_pphone" value="${esc(d.phone || '')}"></div>
        <div class="field"><label>Assigned truck</label><input value="${esc(d.reg_no || 'None')}" disabled></div>
        <div class="field"><label>License no</label><input value="${esc(d.license_no || '-')}" disabled></div>
        <div class="field"><label>License expiry</label><input value="${d.license_expiry || '-'}" disabled></div>
        <div class="field"><label>Monthly salary</label><input value="${fmt(d.monthly_salary)}" disabled></div>
        <div class="field"><label>Joining date</label><input value="${d.joining_date || '-'}" disabled></div>
        <div class="field full"><label>Address</label><input id="f_paddr" value="${esc(d.address || '')}"></div>
      </div>
      <p class="form-hint" style="margin-top:10px">You can update your phone and address. For anything else, ask the admin.</p>
      <div class="form-actions"><button class="btn btn-primary" onclick="saveProfile(${d.id})">Save changes</button></div>
    </div>`;
}
async function saveProfile(id) {
  try {
    await api('/drivers/' + id, { method: 'PUT', body: { phone: $('#f_pphone').value, address: $('#f_paddr').value } });
    toast('Profile updated');
  } catch (e) { toast(e.message, true); }
}

/* ================= REPORTS — monthly balance sheet ================= */
async function viewReports(month) {
  month = month || new Date().toISOString().slice(0, 7);
  setPage('Monthly report', `<input type="month" id="f_rmonth" value="${month}"
    style="padding:8px 11px;border:1.5px solid var(--line);border-radius:8px" onchange="viewReports(this.value)">`);
  const v = $('#view'); v.innerHTML = '<div class="empty">Loading…</div>';
  const r = await api('/reports/monthly?month=' + month);
  const catRows = r.expense_by_category.map(c => `<tr>
    <td style="text-transform:capitalize">${esc(c.category)}</td>
    <td class="num">${c.entries}</td><td class="num">${fmt(c.total)}</td></tr>`).join('');
  const tripRows = r.trips.map(t => `<tr>
    <td><strong>${esc(t.origin)} → ${esc(t.destination)}</strong>
      ${t.pickup_location || t.drop_location ? `<br><span class="muted">${esc(t.pickup_location || '')}${t.pickup_location && t.drop_location ? ' → ' : ''}${esc(t.drop_location || '')}</span>` : ''}
      <br><span class="muted">${esc(t.client_name)} · ${esc(t.driver_name)}</span></td>
    <td>${plate(t.reg_no)}</td>
    <td class="num">${fmt(t.freight_amount)}</td>
    <td class="num">${fmt(t.trip_expense)}</td>
    <td class="num"><span class="badge ${t.profit >= 0 ? 'b-green' : 'b-red'}">${t.profit >= 0 ? '+' : '−'}${fmt(Math.abs(t.profit)).slice(1)}</span></td>
    <td><span class="badge ${t.status === 'completed' ? 'b-grey' : 'b-green'}">${t.status.replace('_', ' ')}</span></td></tr>`).join('');
  v.innerHTML = `
    <div class="stat-grid">
      <div class="stat"><div class="label">Freight income (${r.trip_count} trips)</div><div class="value">${fmt(r.income)}</div></div>
      <div class="stat warn"><div class="label">Trip & truck expenses</div><div class="value">${fmt(r.expense_total)}</div></div>
      <div class="stat warn"><div class="label">Driver salary paid</div><div class="value">${fmt(r.salary_total)}</div></div>
      <div class="stat"><div class="label">Net ${r.net >= 0 ? 'profit' : 'loss'}</div>
        <div class="value" style="color:${r.net >= 0 ? 'var(--green)' : 'var(--red)'}">${r.net >= 0 ? '' : '−'}${fmt(Math.abs(r.net))}</div></div>
    </div>
    <div class="grid-2">
      <div class="card"><h3>Expenses by category — ${month}</h3>
        ${catRows ? `<div class="table-wrap" style="box-shadow:none"><table style="min-width:0">
          <thead><tr><th>Category</th><th>Entries</th><th>Total</th></tr></thead><tbody>${catRows}
          <tr><td><strong>Total</strong></td><td></td><td class="num"><strong>${fmt(r.expense_total)}</strong></td></tr>
          </tbody></table></div>` : '<p class="muted">No expenses this month.</p>'}
      </div>
      <div class="card"><h3>How net is calculated</h3>
        <p class="muted" style="line-height:2">Freight income <span class="num">${fmt(r.income)}</span><br>
        − Expenses <span class="num">${fmt(r.expense_total)}</span><br>
        − Salary <span class="num">${fmt(r.salary_total)}</span><br>
        = <strong style="color:${r.net >= 0 ? 'var(--green)' : 'var(--red)'}">Net ${r.net >= 0 ? 'profit' : 'loss'} ${fmt(Math.abs(r.net))}</strong></p>
        <p class="form-hint">Trips are counted by their start date. Expenses by expense date. Salary by the month it was paid for.</p>
      </div>
    </div>
    <div class="card"><h3>Trip-wise profit / loss — ${month}</h3>
      ${tripRows ? `<div class="table-wrap" style="box-shadow:none"><table>
        <thead><tr><th>Trip</th><th>Truck</th><th>Freight</th><th>Expenses</th><th>P / L</th><th>Status</th></tr></thead>
        <tbody>${tripRows}</tbody></table></div>` : '<p class="muted">No trips this month.</p>'}
    </div>`;
}

/* ================= TYRES ================= */
async function viewTyres() {
  setPage(ROLE === 'admin' ? 'Tyre register' : 'My truck tyres',
    ROLE === 'admin' ? `<button class="btn btn-primary" onclick="tyreForm()">+ Add tyre</button>` : '');
  const tyres = await api('/tyres');
  window._tyres = tyres;
  const statusBadge = s => ({ running: 'b-green', removed: 'b-grey', burst: 'b-red', claim_filed: 'b-amber', refunded: 'b-green', claim_rejected: 'b-red' }[s] || 'b-grey');
  const claimBadge = t => {
    if (!t.claim_eligibility) return '';
    if (t.claim_eligibility === 'eligible') return `<br><span class="badge b-green">✓ Warranty claim eligible</span>`;
    if (t.claim_eligibility === 'not_eligible') return `<br><span class="badge b-red">✗ Warranty over — not refundable</span>`;
    return `<br><span class="badge b-amber">Warranty info missing — check bill</span>`;
  };
  const rows = tyres.map(t => `<tr>
    <td><strong>${esc(t.brand)}</strong><br><span class="muted num">${esc(t.serial_no || '')}</span>
      ${t.vendor ? `<br><span class="muted">${esc(t.vendor)}</span>` : ''}</td>
    <td>${t.reg_no ? plate(t.reg_no) : '<span class="muted">In stock</span>'}<br><span class="muted">${esc(t.position || '')}</span></td>
    <td class="num">${t.purchase_date || '-'}<br><span class="muted">${fmt(t.price)}</span></td>
    <td class="num">${t.days_used != null ? t.days_used + ' days' : '-'}
      ${t.km_run != null ? `<br>${t.km_run.toLocaleString('en-IN')} km` : ''}</td>
    <td class="num">${t.warranty_months ? t.warranty_months + ' months' : ''}${t.warranty_months && t.warranty_km ? '<br>' : ''}${t.warranty_km ? t.warranty_km.toLocaleString('en-IN') + ' km' : ''}${!t.warranty_months && !t.warranty_km ? '<span class="muted">Not set</span>' : ''}</td>
    <td><span class="badge ${statusBadge(t.status)}">${t.status.replace('_', ' ')}</span>${claimBadge(t)}</td>
    ${ROLE === 'admin' ? `<td><div class="row-actions">
      <button class="btn-icon" onclick="tyreForm(${t.id})">✎</button>
      <button class="btn-icon" onclick="del('tyres',${t.id},'Delete this tyre record?')">🗑</button></div></td>` : ''}</tr>`).join('');
  $('#view').innerHTML = `
    <div class="card" style="padding:12px 16px"><p class="muted">When a tyre bursts or is removed, edit it → set status + removal date + odometer.
    The system compares days used and km run against the warranty and tells you if a refund/claim is possible.</p></div>` +
    table(['Tyre', 'Fitted on', 'Purchased', 'Used', 'Warranty', 'Status & claim', ROLE === 'admin' ? '' : null], rows, 'No tyres recorded yet.');
}
function tyreForm(id) {
  const t = (window._tyres || []).find(x => x.id === id) || {};
  openModal(id ? 'Edit tyre' : 'Add tyre', `
    <div class="form-grid">
      <div class="field"><label>Brand *</label><input id="f_ybrand" value="${esc(t.brand || '')}" placeholder="MRF, Apollo, JK…"></div>
      <div class="field"><label>Serial no</label><input id="f_yserial" value="${esc(t.serial_no || '')}"></div>
      <div class="field"><label>Truck</label><select id="f_ytruck"><option value="">— In stock —</option>
        ${cache.trucks.map(x => `<option value="${x.id}" ${t.truck_id === x.id ? 'selected' : ''}>${esc(x.reg_no)}</option>`).join('')}</select></div>
      <div class="field"><label>Position</label><select id="f_ypos"><option value="">—</option>
        ${['Front Left', 'Front Right', 'Rear Left Outer', 'Rear Left Inner', 'Rear Right Outer', 'Rear Right Inner', 'Stepney'].map(p => `<option ${t.position === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
      <div class="field"><label>Vendor / shop</label><input id="f_yvendor" value="${esc(t.vendor || '')}"></div>
      <div class="field"><label>Purchase date</label><input id="f_ydate" type="date" value="${t.purchase_date || ''}"></div>
      <div class="field"><label>Price (₹)</label><input id="f_yprice" type="number" value="${t.price || ''}"></div>
      <div class="field"><label>Odometer at fitting (km)</label><input id="f_yodo1" type="number" value="${t.odometer_at_fitting ?? ''}"></div>
      <div class="field"><label>Warranty (months)</label><input id="f_ywmonths" type="number" value="${t.warranty_months ?? ''}" placeholder="e.g. 24"></div>
      <div class="field"><label>Warranty (km)</label><input id="f_ywkm" type="number" value="${t.warranty_km ?? ''}" placeholder="e.g. 80000"></div>
      <div class="field"><label>Status</label><select id="f_ystatus">
        ${['running', 'removed', 'burst', 'claim_filed', 'refunded', 'claim_rejected'].map(s => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select></div>
      <div class="field"><label>Removed / burst date</label><input id="f_yrdate" type="date" value="${t.removed_date || ''}"></div>
      <div class="field"><label>Odometer at removal (km)</label><input id="f_yodo2" type="number" value="${t.odometer_at_removal ?? ''}"></div>
      <div class="field full"><label>Note</label><input id="f_ynote" value="${esc(t.note || '')}" placeholder="Burst on NH46 near Dewas…"></div>
      ${!id ? `<div class="field full"><label style="display:flex;align-items:center;gap:8px;font-size:13.5px">
        <input type="checkbox" id="f_yexp" checked style="width:auto"> Also record price as a "tyre" expense</label></div>` : ''}
    </div>
    <div class="form-actions"><button class="btn btn-primary" onclick="saveTyre(${id || 'null'})">Save tyre</button></div>`);
}
async function saveTyre(id) {
  const body = {
    brand: $('#f_ybrand').value, serial_no: $('#f_yserial').value, truck_id: $('#f_ytruck').value || null,
    position: $('#f_ypos').value || null, vendor: $('#f_yvendor').value, purchase_date: $('#f_ydate').value || null,
    price: $('#f_yprice').value || 0, odometer_at_fitting: $('#f_yodo1').value || null,
    warranty_months: $('#f_ywmonths').value || null, warranty_km: $('#f_ywkm').value || null,
    status: $('#f_ystatus').value, removed_date: $('#f_yrdate').value || null,
    odometer_at_removal: $('#f_yodo2').value || null, note: $('#f_ynote').value,
    add_expense: $('#f_yexp') ? $('#f_yexp').checked : false
  };
  try {
    await api(id ? '/tyres/' + id : '/tyres', { method: id ? 'PUT' : 'POST', body });
    closeModal(); toast('Tyre saved'); viewTyres();
  } catch (e) { toast(e.message, true); }
}

/* ================= Shared helpers ================= */
function table(cols, rows, emptyMsg) {
  cols = cols.filter(c => c !== null);
  return rows ? `<div class="table-wrap"><table>
    <thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody></table></div>` : `<div class="table-wrap"><div class="empty">${emptyMsg}</div></div>`;
}
async function del(resource, id, msg) {
  if (!confirm(msg)) return;
  try {
    await api(`/${resource}/${id}`, { method: 'DELETE' });
    toast('Deleted'); await refreshCache(); route();
  } catch (e) { toast(e.message, true); }
}

/* ---------- Boot ---------- */
if (TOKEN) startApp(); else $('#loginScreen').classList.remove('hidden');
