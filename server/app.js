// EFS Garments Manufacturing — Express REST API (Postgres / Supabase).
// Exports the configured app; `index.js` runs it locally and `api/index.js`
// uses it as a Vercel serverless function.
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const { query, get, run, pool } = require('./db');
const { STAGES, STAGE_KEYS, nextStage, stageMeta } = require('./stages');

const app = express();
app.set('trust proxy', true); // behind Render/Cloudflare — needed for a correct client IP
app.use(cors());
app.use(express.json({ limit: '50mb' })); // large enough for full-database restores

// ---------------------------------------------------------------------------
// Auth helpers — HMAC-signed tokens so they cannot be forged.
// Token = base64url(payload) + "." + base64url(HMAC-SHA256(payload, SECRET)).
// ---------------------------------------------------------------------------
const AUTH_SECRET = process.env.AUTH_SECRET || '';
if (!AUTH_SECRET) {
  console.warn('[SECURITY] AUTH_SECRET is not set — tokens use an insecure fallback. Set AUTH_SECRET in the environment.');
}
const SECRET = AUTH_SECRET || 'efs-insecure-dev-fallback-change-me';
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // sessions last 30 days

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const signPayload = (p) => b64url(crypto.createHmac('sha256', SECRET).update(p).digest());

function makeToken(user) {
  const payload = { id: user.id, role: user.role, name: user.name, iat: Date.now(), exp: Date.now() + TOKEN_TTL_MS };
  const p = b64url(JSON.stringify(payload));
  return `${p}.${signPayload(p)}`;
}

// Roles with full owner-level access. Superadmin ranks alongside admin and is
// treated as admin everywhere access is gated.
const ADMIN_ROLES = ['admin', 'superadmin'];
const isAdminRole = (r) => ADMIN_ROLES.includes(r);

// Password hashing with Node's built-in scrypt (no external dependency).
// Stored form: "scrypt$<salt-hex>$<hash-hex>".
const DEFAULT_PASSWORD = 'staff1234';
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(pw, stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const [, salt, hashHex] = stored.split('$');
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(pw), salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.replace(/^Bearer\s+/i, '').trim();
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  const [p, sig] = token.split('.');
  if (!p || !sig) return res.status(401).json({ error: 'Session expired — please log in again' });
  // Constant-time signature check — rejects any forged / tampered token.
  const expected = signPayload(p);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Session expired — please log in again' });
  }
  try {
    const data = JSON.parse(Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return res.status(401).json({ error: 'Session expired — please log in again' });
    req.user = data;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// ---------------------------------------------------------------------------
// Login brute-force throttle (per client IP, in-memory).
// Short PINs are only safe if guessing is rate-limited.
// ---------------------------------------------------------------------------
const loginAttempts = new Map(); // ip -> { fails, first, lockedUntil }
const LOGIN_MAX_FAILS = 8;        // allowed wrong tries before a lockout
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

function loginGuard(req, res, next) {
  const rec = loginAttempts.get(req.ip);
  if (rec && rec.lockedUntil && Date.now() < rec.lockedUntil) {
    const mins = Math.ceil((rec.lockedUntil - Date.now()) / 60000);
    return res.status(429).json({ error: `Too many wrong PINs. Try again in ${mins} minute${mins > 1 ? 's' : ''}.` });
  }
  next();
}
function recordLoginFail(ip) {
  const now = Date.now();
  let rec = loginAttempts.get(ip);
  if (!rec || now - rec.first > LOGIN_WINDOW_MS) rec = { fails: 0, first: now, lockedUntil: 0 };
  rec.fails += 1;
  if (rec.fails >= LOGIN_MAX_FAILS) { rec.lockedUntil = now + LOGIN_LOCK_MS; rec.fails = 0; rec.first = now; }
  loginAttempts.set(ip, rec);
}
const clearLoginFails = (ip) => loginAttempts.delete(ip);

// Read-only backup access for an automated backup job. A request carrying a
// valid "x-backup-token" header may call the backup endpoint without a login,
// so a scheduler never needs a staff PIN or an admin session.
const BACKUP_TOKEN = process.env.BACKUP_TOKEN || '';
function validBackupToken(t) {
  if (!BACKUP_TOKEN || !t) return false;
  const a = Buffer.from(t);
  const b = Buffer.from(BACKUP_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function backupAuth(req, res, next) {
  if (validBackupToken((req.headers['x-backup-token'] || '').trim())) {
    req.user = { id: null, role: 'admin', name: 'Backup service' };
    return next();
  }
  // Otherwise fall back to a normal signed admin session.
  return auth(req, res, () => admin(req, res, next));
}

// Wrap async route handlers so rejected promises become 500s instead of hangs.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Admin-only guard.
function admin(req, res, next) {
  if (!isAdminRole(req.user?.role)) return res.status(403).json({ error: 'Admin only' });
  next();
}

// Superadmin-only guard (owner tier: user management + owner dashboard).
function superadmin(req, res, next) {
  if (req.user?.role !== 'superadmin') return res.status(403).json({ error: 'Superadmin only' });
  next();
}

// HR guard — the employee directory holds salaries + government IDs, so the whole
// module is restricted to admin/superadmin and the dedicated HR role.
function hrAccess(req, res, next) {
  if (isAdminRole(req.user?.role) || req.user?.role === 'hr') return next();
  return res.status(403).json({ error: 'HR access only' });
}

// Upsert a key/value app setting.
async function writeSetting(key, value) {
  const row = await get('SELECT key FROM app_settings WHERE key = ?', [key]);
  if (row) await run('UPDATE app_settings SET value = ? WHERE key = ?', [value, key]);
  else await run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
}

// Record an activity-log entry (best-effort — never blocks the op).
async function logActivity(userId, action, details) {
  try {
    await run('INSERT INTO activity_log (user_id, action, details) VALUES (?, ?, ?)', [userId || null, action, details || null]);
  } catch (e) {
    console.error('activity log failed:', e.message);
  }
}

// ---------------------------------------------------------------------------
// AUDIT — automatically log every create / update / delete across the app.
// Runs after the response so req.user (set by each route's auth guard) is known.
// Endpoints that log their own richer entry set req._activityLogged to skip this.
// ---------------------------------------------------------------------------
const AUDIT_VERB = { POST: 'Created', PUT: 'Updated', PATCH: 'Updated', DELETE: 'Deleted' };
const AUDIT_ROUTES = [
  [/^\/api\/projects\/\d+\/(stage|advance|status)/, 'project stage'],
  [/^\/api\/projects\/\d+\/comments/, 'project comment'],
  [/^\/api\/comments(\/\d+)?$/, 'project comment'],
  [/^\/api\/projects\/import$/, 'project import'],
  [/^\/api\/projects(\/\d+)?$/, 'project'],
  [/^\/api\/customers(\/\d+)?$/, 'customer'],
  [/^\/api\/customer-sources/, 'customer source'],
  [/^\/api\/customer-types/, 'customer type'],
  [/^\/api\/payments(\/\d+)?$/, 'payment'],
  [/^\/api\/expenses\/(categories|staff)/, 'expense category'],
  [/^\/api\/expenses(\/\d+)?$/, 'expense'],
  [/^\/api\/inventory\/items(\/\d+)?$/, 'inventory item'],
  [/^\/api\/inventory\/txns(\/\d+)?$/, 'inventory transaction'],
  [/^\/api\/inventory\/import$/, 'inventory import'],
  [/^\/api\/store\/products(\/\d+)?$/, 'store product'],
  [/^\/api\/store\/categories/, 'product category'],
  [/^\/api\/store\/sales(\/\d+)?$/, 'POS sale'],
  [/^\/api\/stores(\/\d+)?$/, 'store'],
  [/^\/api\/categories(\/[^/]+)?$/, 'project category'],
  [/^\/api\/tasks\/\d+\/done$/, 'reminder status'],
  [/^\/api\/tasks(\/\d+)?$/, 'reminder'],
  [/^\/api\/permissions$/, 'role permissions'],
  [/^\/api\/price-visibility$/, 'price visibility'],
  [/^\/api\/admin\/users(\/\d+)?$/, 'user account'],
];
const AUDIT_BODY_FIELDS = ['job_order_number', 'project_name', 'name', 'title', 'category', 'amount', 'total', 'method', 'to_status', 'status', 'staff_name', 'vendor', 'reference'];

function auditLabel(path, method) {
  const verb = AUDIT_VERB[method];
  if (!verb) return null;
  for (const [re, label] of AUDIT_ROUTES) if (re.test(path)) return `${verb} ${label}`;
  const seg = path.replace(/^\/api\//, '').split('/').filter((s) => s && !/^\d+$/.test(s));
  return `${verb} ${seg.join(' ') || 'record'}`;
}
function auditDetails(path, body) {
  const parts = [];
  const idm = path.match(/\/(\d+)(?:\/|$)/);
  if (idm) parts.push('#' + idm[1]);
  const b = body || {};
  const extra = [];
  for (const k of AUDIT_BODY_FIELDS) {
    if (b[k] != null && typeof b[k] !== 'object' && String(b[k]).trim() !== '') extra.push(`${k}: ${String(b[k]).slice(0, 40)}`);
  }
  if (extra.length) parts.push(extra.slice(0, 3).join(', '));
  return parts.join(' · ') || null;
}

app.use((req, res, next) => {
  res.on('finish', () => {
    try {
      if (req._activityLogged) return;
      if (!AUDIT_VERB[req.method]) return;
      if (res.statusCode >= 400) return;
      if (!req.user || !req.user.id) return;
      const path = (req.path || req.originalUrl || '').split('?')[0];
      if (path.startsWith('/api/auth')) return;
      const action = auditLabel(path, req.method);
      if (action) logActivity(req.user.id, action, auditDetails(path, req.body));
    } catch (e) { /* never break the response */ }
  });
  next();
});

// Default per-role tab visibility (used until an admin customizes it).
const DEFAULT_TAB_PERMS = {
  admin: ['dashboard', 'projects', 'calendar', 'customers', 'reports', 'payments', 'finance', 'inventory', 'store', 'employees', 'tasks'],
  hr: ['employees', 'calendar', 'tasks'],
  marketing: ['dashboard', 'projects', 'calendar', 'customers', 'tasks'],
  finance: ['projects', 'calendar', 'customers', 'reports', 'payments', 'finance', 'tasks'],
  purchasing: ['calendar', 'inventory', 'tasks'],
  printing: ['calendar', 'tasks'],
  cutting_sewing: ['calendar', 'tasks'],
  qa: ['calendar', 'tasks'],
  graphic_artist: ['calendar', 'tasks'],
};

async function getPermissions() {
  let stored = {};
  try {
    const row = await get("SELECT value FROM app_settings WHERE key = 'role_tabs'");
    if (row) stored = JSON.parse(row.value);
  } catch { /* table may not exist yet — fall back to defaults */ }
  return { ...DEFAULT_TAB_PERMS, ...stored };
}

// Roles allowed to see money amounts (₱ prices). Admin always can.
const DEFAULT_PRICE_ROLES = ['admin', 'superadmin', 'finance'];

async function getPriceRoles() {
  try {
    const row = await get("SELECT value FROM app_settings WHERE key = 'price_roles'");
    if (row) {
      const arr = JSON.parse(row.value);
      if (Array.isArray(arr)) return Array.from(new Set([...ADMIN_ROLES, ...arr.filter((r) => typeof r === 'string')]));
    }
  } catch { /* fall back to defaults */ }
  return DEFAULT_PRICE_ROLES;
}

// ---------------------------------------------------------------------------
// Helper: hydrate a project row with customer name + logs + tasks
// ---------------------------------------------------------------------------
async function getProjectFull(id) {
  const project = await get(`
    SELECT p.*, c.name AS customer_name, c.contact AS customer_contact,
           c.messenger_name AS customer_messenger, c.company AS customer_company
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.id = ?
  `, [id]);
  if (!project) return null;
  project.items = await query('SELECT id, description, quantity, unit_price::float AS unit_price, line_total::float AS line_total FROM project_items WHERE project_id = ? ORDER BY id', [id]);
  // Older projects (pre-line-items) present as a single synthesized product.
  if (!project.items.length) {
    project.items = [{ id: null, description: project.description, quantity: project.quantity,
      unit_price: project.unit_price != null ? Number(project.unit_price) : null,
      line_total: project.total_amount != null ? Number(project.total_amount) : null }];
  }
  project.logs = await query(`
    SELECT l.*, u.name AS changed_by_name
    FROM project_logs l
    LEFT JOIN users u ON u.id = l.changed_by
    WHERE l.project_id = ?
    ORDER BY l.created_at ASC, l.id ASC
  `, [id]);
  project.tasks = await query(`
    SELECT t.*, u.name AS assigned_name, u.role AS assigned_role
    FROM tasks t
    LEFT JOIN users u ON u.id = t.assigned_to
    WHERE t.project_id = ?
    ORDER BY t.is_done ASC, t.due_date ASC
  `, [id]);
  project.payments = await query(`
    SELECT pay.id, pay.amount::float AS amount, pay.method, pay.reference, pay.file_url, pay.paid_on,
           pay.created_at, u.name AS recorded_by_name
    FROM payments pay
    LEFT JOIN users u ON u.id = pay.recorded_by
    WHERE pay.project_id = ?
    ORDER BY pay.paid_on DESC NULLS LAST, pay.id DESC
  `, [id]);
  project.total_paid = project.payments.reduce((a, p) => a + (p.amount || 0), 0);
  project.balance = (Number(project.total_amount) || 0) - project.total_paid;
  return project;
}

// Auto-create a task for the team that owns a given stage.
async function createStageTask(project, stageKey) {
  const meta = stageMeta(stageKey);
  if (!meta) return;
  const owner = await get('SELECT id FROM users WHERE role = ? ORDER BY id LIMIT 1', [meta.owner]);
  await run(`
    INSERT INTO tasks (project_id, assigned_to, title, description, due_date)
    VALUES (?, ?, ?, ?, ?)
  `, [
    project.id,
    owner ? owner.id : null,
    `${meta.label}: ${project.job_order_number}`,
    `${project.description || 'Job order'} — Qty ${project.quantity}. Advance when ${meta.label.toLowerCase()} is complete.`,
    project.target_date,
  ]);
}

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------
app.post('/api/auth/login', loginGuard, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
  const user = await get('SELECT * FROM users WHERE lower(email) = ? ORDER BY id LIMIT 1', [email]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    recordLoginFail(req.ip);
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  clearLoginFails(req.ip);
  await logActivity(user.id, 'Logged in', user.role);
  res.json({
    token: makeToken(user),
    user: { id: user.id, name: user.name, role: user.role },
  });
}));

// Self-service password change (any logged-in user).
app.post('/api/auth/change-password', auth, wrap(async (req, res) => {
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');
  if (next.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  const user = await get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!verifyPassword(current, user.password_hash)) return res.status(400).json({ error: 'Current password is incorrect' });
  await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(next), req.user.id]);
  await logActivity(req.user.id, 'Changed password', req.user.role);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// META (stage definitions for the frontend)
// ---------------------------------------------------------------------------
app.get('/api/stages', (req, res) => res.json(STAGES));

// ---------------------------------------------------------------------------
// CATEGORIES (product types) — GET is public reference data, POST adds new
// ---------------------------------------------------------------------------
function slugify(name) {
  return String(name).trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

app.get('/api/categories', wrap(async (req, res) => {
  const rows = await query('SELECT slug, name FROM categories ORDER BY name ASC');
  res.json(rows.map((r) => ({ key: r.slug, label: r.name })));
}));

app.post('/api/categories', auth, wrap(async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Category name required' });
  const slug = slugify(name);
  if (!slug) return res.status(400).json({ error: 'Invalid category name' });

  const existing = await get('SELECT slug, name FROM categories WHERE slug = ?', [slug]);
  if (existing) return res.status(200).json({ key: existing.slug, label: existing.name });

  await run('INSERT INTO categories (slug, name) VALUES (?, ?)', [slug, name]);
  res.status(201).json({ key: slug, label: name });
}));

// Rename a product category's display name (admin). Slug stays stable so
// existing projects keep their reference.
app.put('/api/categories/:slug', auth, admin, wrap(async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Category name required' });
  const ex = await get('SELECT slug FROM categories WHERE slug = ?', [req.params.slug]);
  if (!ex) return res.status(404).json({ error: 'Category not found' });
  await run('UPDATE categories SET name = ? WHERE slug = ?', [name, req.params.slug]);
  res.json({ key: req.params.slug, label: name });
}));

// Delete a product category (admin).
app.delete('/api/categories/:slug', auth, admin, wrap(async (req, res) => {
  await run('DELETE FROM categories WHERE slug = ?', [req.params.slug]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// PROJECTS
// ---------------------------------------------------------------------------
app.get('/api/projects', auth, wrap(async (req, res) => {
  const { status, category, from, to, search } = req.query;
  const where = [];
  const params = [];
  if (status) { where.push('p.status = ?'); params.push(status); }
  if (category) { where.push('p.category = ?'); params.push(category); }
  if (from) { where.push('p.target_date >= ?'); params.push(from); }
  if (to) { where.push('p.target_date <= ?'); params.push(to); }
  if (search) {
    const like = `%${search.trim()}%`;
    where.push('(p.project_name ILIKE ? OR p.job_order_number ILIKE ? OR c.name ILIKE ? OR c.company ILIKE ? OR p.description ILIKE ?)');
    params.push(like, like, like, like, like);
  }
  const rows = await query(`
    SELECT p.*, c.name AS customer_name, c.company AS customer_company
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY p.created_at DESC
  `, params);
  res.json(rows);
}));

app.get('/api/projects/:id', auth, wrap(async (req, res) => {
  const project = await getProjectFull(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  res.json(project);
}));

// Normalize a project's product line items (variety of products in one job).
// Falls back to the single quantity/unit_price/description fields when no
// `items` array is supplied, so older clients keep working.
function normalizeItems(body) {
  let items = Array.isArray(body.items) ? body.items : null;
  if (!items || items.length === 0) {
    items = [{ description: body.description, quantity: body.quantity, unit_price: body.unit_price }];
  }
  const clean = items.map((it) => ({
    description: (it.description ?? '').toString().trim() || null,
    quantity: Math.max(0, Math.round(Number(it.quantity) || 0)),
    unit_price: it.unit_price === '' || it.unit_price == null ? 0 : Number(it.unit_price),
  })).filter((it) => it.quantity > 0);
  const totalQty = clean.reduce((a, it) => a + it.quantity, 0);
  const totalAmount = clean.reduce((a, it) => a + it.quantity * it.unit_price, 0);
  return { items: clean, totalQty, totalAmount, first: clean[0] || null };
}
async function saveProjectItems(projectId, items) {
  await run('DELETE FROM project_items WHERE project_id = ?', [projectId]);
  for (const it of items) {
    await run('INSERT INTO project_items (project_id, description, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)',
      [projectId, it.description, it.quantity, it.unit_price, it.quantity * it.unit_price]);
  }
}

app.post('/api/projects', auth, wrap(async (req, res) => {
  const {
    project_name, customer_id, category, target_date, design_notes, remarks, design_file_url, mockup_url, priority, order_date,
  } = req.body;

  const { items, totalQty, totalAmount, first } = normalizeItems(req.body);
  const deliveryFee = Math.max(0, Number(req.body.delivery_fee) || 0);
  if (!customer_id || !category || !target_date) {
    return res.status(400).json({ error: 'customer_id, category and target_date are required' });
  }
  if (!items.length) return res.status(400).json({ error: 'At least one product with a quantity is required' });

  // Order date (created_at) — defaults to now, but can be set for back-dated entries.
  const createdAt = order_date ? new Date(order_date) : new Date();
  // Job order number keyed to the order-date year: EFS-YYYY-NNN
  const prefix = `EFS-${createdAt.getFullYear()}-`;
  const last = await get(
    'SELECT job_order_number FROM projects WHERE job_order_number LIKE ? ORDER BY job_order_number DESC LIMIT 1',
    [`${prefix}%`]
  );
  let seq = 1;
  if (last) seq = parseInt(last.job_order_number.slice(prefix.length), 10) + 1;
  const job_order_number = `${prefix}${String(seq).padStart(3, '0')}`;

  const inserted = await run(`
    INSERT INTO projects
      (job_order_number, project_name, customer_id, category, description, quantity, unit_price,
       total_amount, delivery_fee, target_date, design_notes, remarks, design_file_url, mockup_url, priority, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'inquiry', ?)
    RETURNING id
  `, [
    job_order_number, project_name || null, customer_id, category, first.description, totalQty,
    first.unit_price || null, totalAmount + deliveryFee, deliveryFee, target_date, design_notes || null,
    remarks || null, design_file_url || null, mockup_url || null, priority || 'normal', createdAt,
  ]);
  const newId = inserted.rows[0].id;
  await saveProjectItems(newId, items);

  await run(`
    INSERT INTO project_logs (project_id, from_status, to_status, changed_by, notes)
    VALUES (?, NULL, 'inquiry', ?, 'Project created')
  `, [newId, req.user.id]);

  res.status(201).json(await getProjectFull(newId));
}));

// Bulk-import projects from parsed CSV rows. Each row is an object keyed by the
// (lower-cased) CSV header. Customers are matched by name/company or created.
app.post('/api/projects/import', auth, wrap(async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows) return res.status(400).json({ error: 'Expected { rows: [...] }' });
  const pick = (r, ...keys) => { for (const k of keys) { if (r[k] != null && String(r[k]).trim() !== '') return String(r[k]).trim(); } return ''; };

  // Next job-order sequence for the current year (incremented as we insert).
  const year = new Date().getFullYear();
  const prefix = `EFS-${year}-`;
  const last = await get('SELECT job_order_number FROM projects WHERE job_order_number LIKE ? ORDER BY job_order_number DESC LIMIT 1', [`${prefix}%`]);
  let seq = last ? parseInt(last.job_order_number.slice(prefix.length), 10) : 0;

  let created = 0; const skipped = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const line = idx + 2; // +1 header, +1 to 1-index
    try {
      const category = pick(r, 'category');
      const quantity = Number(pick(r, 'quantity', 'qty'));
      const target_date = pick(r, 'target_date', 'target date', 'due_date', 'deadline');
      const custName = pick(r, 'customer', 'customer_name', 'client', 'company');
      if (!category || !quantity || !target_date) { skipped.push({ line, reason: 'Missing category, quantity or target_date' }); continue; }
      if (!custName) { skipped.push({ line, reason: 'Missing customer/company' }); continue; }

      // Match a customer by name or company, else create one.
      let cust = await get('SELECT id FROM customers WHERE LOWER(name) = LOWER(?) OR LOWER(company) = LOWER(?) LIMIT 1', [custName, custName]);
      if (!cust) cust = (await run('INSERT INTO customers (company, name, source) VALUES (?, ?, ?) RETURNING id', [pick(r, 'company') || null, custName, 'import'])).rows[0];

      // Job order: use provided-and-unique value, else auto-generate.
      let jo = pick(r, 'job_order_number', 'job order', 'job_order', 'jo');
      if (jo) { const dup = await get('SELECT id FROM projects WHERE job_order_number = ?', [jo]); if (dup) { skipped.push({ line, reason: `Job order ${jo} already exists` }); continue; } }
      else { seq += 1; jo = `${prefix}${String(seq).padStart(3, '0')}`; }

      const unit_price = Number(pick(r, 'unit_price', 'unit price', 'price')) || 0;
      const total_amount = unit_price * quantity;
      const inserted = await run(`
        INSERT INTO projects (job_order_number, project_name, customer_id, category, description, quantity, unit_price,
          total_amount, target_date, design_notes, remarks, priority, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
      `, [jo, pick(r, 'project_name', 'project name') || null, cust.id, category, pick(r, 'description') || null,
        quantity, unit_price || null, total_amount, target_date,
        pick(r, 'design_notes', 'design notes') || null, pick(r, 'remarks') || null,
        pick(r, 'priority').toLowerCase() || 'normal', pick(r, 'status').toLowerCase() || 'inquiry']);
      await run('INSERT INTO project_items (project_id, description, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)',
        [inserted.rows[0].id, pick(r, 'description') || null, quantity, unit_price || null, total_amount]);
      await run('INSERT INTO project_logs (project_id, from_status, to_status, changed_by, notes) VALUES (?, NULL, ?, ?, ?)',
        [inserted.rows[0].id, pick(r, 'status').toLowerCase() || 'inquiry', req.user.id, 'Project created (CSV import)']);
      created += 1;
    } catch (e) { skipped.push({ line, reason: e.message }); }
  }
  req._activityLogged = true;
  await logActivity(req.user.id, 'Projects imported (CSV)', `${created} created, ${skipped.length} skipped`);
  res.json({ created, skipped });
}));

app.put('/api/projects/:id', auth, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM projects WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Project not found' });

  const fields = ['project_name', 'customer_id', 'category', 'description', 'quantity', 'unit_price',
    'target_date', 'design_notes', 'remarks', 'design_file_url', 'mockup_url', 'priority'];
  const merged = { ...existing };
  for (const f of fields) if (f in req.body) merged[f] = req.body[f];

  const deliveryFee = 'delivery_fee' in req.body ? Math.max(0, Number(req.body.delivery_fee) || 0) : Number(existing.delivery_fee) || 0;

  // Re-derive quantity / unit_price / subtotal from the product line items; delivery fee is added on top.
  let items = null;
  let subtotal;
  if (Array.isArray(req.body.items) || 'quantity' in req.body || 'unit_price' in req.body || 'description' in req.body) {
    const norm = normalizeItems({ ...req.body, description: merged.description, quantity: merged.quantity, unit_price: merged.unit_price });
    if (norm.items.length) {
      items = norm.items;
      merged.quantity = norm.totalQty;
      merged.unit_price = norm.first.unit_price || null;
      merged.description = norm.first.description;
      subtotal = norm.totalAmount;
    }
  }
  if (subtotal === undefined) subtotal = (Number(merged.unit_price) || 0) * (Number(merged.quantity) || 0);
  merged.delivery_fee = deliveryFee;
  merged.total_amount = subtotal + deliveryFee;

  // Allow correcting the order date (created_at) for back-dated entries.
  const createdAt = (req.body.order_date != null && String(req.body.order_date).trim() !== '') ? new Date(req.body.order_date) : new Date(existing.created_at);

  await run(`
    UPDATE projects SET
      project_name=?, customer_id=?, category=?, description=?, quantity=?, unit_price=?,
      total_amount=?, delivery_fee=?, target_date=?, design_notes=?, remarks=?, design_file_url=?, mockup_url=?,
      priority=?, created_at=?, updated_at=now()
    WHERE id=?
  `, [
    merged.project_name || null, merged.customer_id, merged.category, merged.description, merged.quantity,
    merged.unit_price, merged.total_amount, merged.delivery_fee, merged.target_date, merged.design_notes,
    merged.remarks, merged.design_file_url, merged.mockup_url || null, merged.priority, createdAt, req.params.id,
  ]);
  if (items) await saveProjectItems(req.params.id, items);
  res.json(await getProjectFull(req.params.id));
}));

// Advance to next stage (or jump to a specific status if provided)
app.put('/api/projects/:id/status', auth, wrap(async (req, res) => {
  const project = await get('SELECT * FROM projects WHERE id = ?', [req.params.id]);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const target = req.body.status || nextStage(project.status);
  if (!target) return res.status(400).json({ error: 'Project is already at the final stage' });
  if (!STAGE_KEYS.includes(target)) return res.status(400).json({ error: 'Unknown status' });

  const from = project.status;
  await run('UPDATE projects SET status=?, updated_at=now() WHERE id=?', [target, req.params.id]);
  await run(`
    INSERT INTO project_logs (project_id, from_status, to_status, changed_by, notes)
    VALUES (?, ?, ?, ?, ?)
  `, [req.params.id, from, target, req.user.id, req.body.notes || null]);

  // Skip auto-task creation when this is a "return to previous stage" (an undo).
  if (!req.body.skipTask) await createStageTask(project, target);

  res.json(await getProjectFull(req.params.id));
}));

// Delete a project (and its logs + tasks) atomically.
app.delete('/api/projects/:id', auth, wrap(async (req, res) => {
  const project = await get('SELECT id FROM projects WHERE id = ?', [req.params.id]);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM tasks WHERE project_id = $1', [req.params.id]);
    await client.query('DELETE FROM project_logs WHERE project_id = $1', [req.params.id]);
    await client.query('DELETE FROM payments WHERE project_id = $1', [req.params.id]);
    await client.query('DELETE FROM project_items WHERE project_id = $1', [req.params.id]);
    await client.query('UPDATE expenses SET project_id = NULL WHERE project_id = $1', [req.params.id]);
    await client.query('UPDATE inventory_txns SET project_id = NULL WHERE project_id = $1', [req.params.id]);
    await client.query('DELETE FROM projects WHERE id = $1', [req.params.id]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// CUSTOMERS
// ---------------------------------------------------------------------------
app.get('/api/customers', auth, wrap(async (req, res) => {
  const rows = await query(`
    SELECT c.*, COUNT(p.id)::int AS project_count
    FROM customers c
    LEFT JOIN projects p ON p.customer_id = c.id
    GROUP BY c.id
    ORDER BY c.name ASC
  `);
  res.json(rows);
}));

// Projects (job orders) belonging to a customer — for the customer detail view.
app.get('/api/customers/:id/projects', auth, wrap(async (req, res) => {
  const rows = await query(`
    SELECT id, job_order_number, project_name, category, status,
           COALESCE(total_amount, 0)::float AS total_amount, quantity, target_date, created_at
    FROM projects
    WHERE customer_id = ?
    ORDER BY created_at DESC, id DESC
  `, [req.params.id]);
  res.json(rows);
}));

app.post('/api/customers', auth, wrap(async (req, res) => {
  const { company, name, contact, messenger_name, source, region, province, type } = req.body;
  if (!name) return res.status(400).json({ error: 'Name required' });
  const inserted = await run(`
    INSERT INTO customers (company, name, contact, messenger_name, source, region, province, type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING *
  `, [company || null, name, contact || null, messenger_name || null, source || 'Social Media', region || null, province || null, type || null]);
  res.status(201).json(inserted.rows[0]);
}));

// Update an existing customer.
app.put('/api/customers/:id', auth, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM customers WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Customer not found' });
  if ('name' in req.body && !String(req.body.name || '').trim()) {
    return res.status(400).json({ error: 'Name required' });
  }
  const merged = { ...existing };
  for (const f of ['company', 'name', 'contact', 'messenger_name', 'source', 'region', 'province', 'type']) {
    if (f in req.body) merged[f] = req.body[f];
  }
  await run(
    'UPDATE customers SET company=?, name=?, contact=?, messenger_name=?, source=?, region=?, province=?, type=? WHERE id=?',
    [merged.company || null, merged.name, merged.contact || null, merged.messenger_name || null, merged.source || 'Social Media', merged.region || null, merged.province || null, merged.type || null, req.params.id]
  );
  res.json(await get('SELECT * FROM customers WHERE id = ?', [req.params.id]));
}));

// Delete a customer — blocked while they still have job orders, to avoid orphans.
app.delete('/api/customers/:id', auth, wrap(async (req, res) => {
  const customer = await get('SELECT id FROM customers WHERE id = ?', [req.params.id]);
  if (!customer) return res.status(404).json({ error: 'Customer not found' });
  const { count } = await get('SELECT COUNT(*)::int AS count FROM projects WHERE customer_id = ?', [req.params.id]);
  if (count > 0) {
    return res.status(409).json({ error: `Cannot delete: this customer has ${count} project${count !== 1 ? 's' : ''}. Delete or reassign them first.` });
  }
  await run('DELETE FROM customers WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Philippine areas — configurable region / province (+ NCR district) list used
// to categorize customers by location. The seeded set is the initial config;
// anyone signed in can add a new place (e.g. while tagging a customer).
// ---------------------------------------------------------------------------
app.get('/api/areas', auth, wrap(async (req, res) => {
  res.json(await query('SELECT id, region, province, district, active FROM ph_areas WHERE active ORDER BY region, province'));
}));

app.post('/api/areas', auth, wrap(async (req, res) => {
  const region = String(req.body.region || '').trim();
  const province = String(req.body.province || '').trim();
  const district = String(req.body.district || '').trim() || null;
  if (!region || !province) return res.status(400).json({ error: 'Region and province/city are required' });
  await run(
    'INSERT INTO ph_areas (region, province, district) VALUES (?, ?, ?) ON CONFLICT (region, province) DO NOTHING',
    [region, province, district]
  );
  const row = await get('SELECT id, region, province, district, active FROM ph_areas WHERE region = ? AND province = ?', [region, province]);
  res.status(201).json(row);
}));

// Customer sources — the managed "category" list for customers (add/rename/delete).
const DEFAULT_SOURCES = ['Referral', 'Social Media'];
async function listCustomerSources() {
  const row = await get("SELECT value FROM app_settings WHERE key='customer_sources'");
  let base = null;
  try { base = row ? JSON.parse(row.value) : null; } catch { base = null; }
  if (!base) base = DEFAULT_SOURCES.slice();
  const used = (await query("SELECT DISTINCT source FROM customers WHERE source IS NOT NULL AND source <> ''")).map((r) => r.source);
  const seen = new Set();
  const out = [];
  for (const s of [...base, ...used]) {
    const v = (s || '').trim();
    if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); }
  }
  return out;
}
app.get('/api/customer-sources', auth, wrap(async (req, res) => {
  res.json(await listCustomerSources());
}));
app.post('/api/customer-sources', auth, admin, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Source name is required' });
  const list = await listCustomerSources();
  if (!list.some((s) => s.toLowerCase() === name.toLowerCase())) list.push(name);
  await writeSetting('customer_sources', JSON.stringify(list));
  res.status(201).json(await listCustomerSources());
}));
app.put('/api/customer-sources', auth, admin, wrap(async (req, res) => {
  const oldName = String(req.body?.old || '').trim();
  const newName = String(req.body?.new || '').trim();
  if (!oldName || !newName) return res.status(400).json({ error: 'Both old and new names are required' });
  await run('UPDATE customers SET source = ? WHERE source = ?', [newName, oldName]);
  let list = (await listCustomerSources()).filter((s) => s.toLowerCase() !== oldName.toLowerCase());
  if (!list.some((s) => s.toLowerCase() === newName.toLowerCase())) list.push(newName);
  await writeSetting('customer_sources', JSON.stringify(list));
  res.json(await listCustomerSources());
}));
app.delete('/api/customer-sources', auth, admin, wrap(async (req, res) => {
  const name = String(req.body?.name || req.query?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Source name is required' });
  await run('UPDATE customers SET source = NULL WHERE source = ?', [name]);
  const list = (await listCustomerSources()).filter((s) => s.toLowerCase() !== name.toLowerCase());
  await writeSetting('customer_sources', JSON.stringify(list));
  res.json(await listCustomerSources());
}));

// Customer types / segments — managed list (Company, MCGI Committees, Company
// Brethren, …). Stored case-sensitively so acronyms like "MCGI" keep their case.
const DEFAULT_TYPES = ['Company Non-Brethren', 'Company Brethren', 'Non-Brethren Projects', 'Brethren Projects', 'MCGI Committees'];
async function listCustomerTypes() {
  const row = await get("SELECT value FROM app_settings WHERE key='customer_types'");
  let base = null;
  try { base = row ? JSON.parse(row.value) : null; } catch { base = null; }
  if (!base) base = DEFAULT_TYPES.slice();
  const used = (await query("SELECT DISTINCT type FROM customers WHERE type IS NOT NULL AND type <> ''")).map((r) => r.type);
  const seen = new Set();
  const out = [];
  for (const s of [...base, ...used]) {
    const v = (s || '').trim();
    if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); }
  }
  return out;
}
app.get('/api/customer-types', auth, wrap(async (req, res) => {
  res.json(await listCustomerTypes());
}));
app.post('/api/customer-types', auth, admin, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Type name is required' });
  const list = await listCustomerTypes();
  if (!list.some((s) => s.toLowerCase() === name.toLowerCase())) list.push(name);
  await writeSetting('customer_types', JSON.stringify(list));
  res.status(201).json(await listCustomerTypes());
}));
app.put('/api/customer-types', auth, admin, wrap(async (req, res) => {
  const oldName = String(req.body?.old || '').trim();
  const newName = String(req.body?.new || '').trim();
  if (!oldName || !newName) return res.status(400).json({ error: 'Both old and new names are required' });
  await run('UPDATE customers SET type = ? WHERE type = ?', [newName, oldName]);
  let list = (await listCustomerTypes()).filter((s) => s.toLowerCase() !== oldName.toLowerCase());
  if (!list.some((s) => s.toLowerCase() === newName.toLowerCase())) list.push(newName);
  await writeSetting('customer_types', JSON.stringify(list));
  res.json(await listCustomerTypes());
}));
app.delete('/api/customer-types', auth, admin, wrap(async (req, res) => {
  const name = String(req.body?.name || req.query?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Type name is required' });
  await run('UPDATE customers SET type = NULL WHERE type = ?', [name]);
  const list = (await listCustomerTypes()).filter((s) => s.toLowerCase() !== name.toLowerCase());
  await writeSetting('customer_types', JSON.stringify(list));
  res.json(await listCustomerTypes());
}));

// ---------------------------------------------------------------------------
// RESELLERS — directory, standalone orders, payments, and a dashboard summary.
// ---------------------------------------------------------------------------
const RESELLER_ORDER_STATUSES = ['pending', 'fulfilled', 'cancelled'];

// Normalize POS-style line items and compute order roll-ups (subtotal, qty, total).
// Resolve reseller line items: a line tied to a sellable uniform is priced at
// its SRP, draws on that item's stock, and (when size-tracked) carries a size.
async function resolveResellerItems(rawItems) {
  const items = Array.isArray(rawItems) ? rawItems : [];
  if (!items.length) return [];
  const out = [];
  for (const it of items) {
    const quantity = Math.max(0, Number(it.quantity) || 0);
    const unit_price = Math.max(0, Number(it.unit_price) || 0);
    const discount = Math.max(0, Number(it.discount) || 0);
    let description = (it.description || '').toString().trim() || null;
    const product_id = it.product_id ? Number(it.product_id) : null;
    const variant_id = it.variant_id ? Number(it.variant_id) : null;
    const size = (it.size || '').toString().trim() || null;
    // Not tied to the Inventory module; product/variant link drives the product's
    // own manual stock and defaults the line description.
    if (product_id && !description) {
      const prod = await get('SELECT name FROM store_products WHERE id = ?', [product_id]);
      if (prod) description = `${prod.name}${size ? ` — ${size}` : ''}`;
    }
    out.push({ description, product_id, variant_id, inventory_item_id: null, size, quantity, unit_price, discount,
               line_total: Math.max(0, quantity * unit_price - discount) });
  }
  return out.filter((it) => it.description || it.quantity || it.unit_price);
}

async function normalizeResellerOrder(body) {
  const order_discount = Math.max(0, Number(body.order_discount) || 0);
  const delivery_charge = Math.max(0, Number(body.delivery_charge) || 0);
  const items = await resolveResellerItems(body.items);
  if (items.length) {
    const subtotal = items.reduce((a, it) => a + it.quantity * it.unit_price, 0);
    const lineDisc = items.reduce((a, it) => a + it.discount, 0);
    return {
      items,
      quantity: items.reduce((a, it) => a + it.quantity, 0),
      total_amount: Math.max(0, subtotal - lineDisc - order_discount) + delivery_charge,
      order_discount, delivery_charge,
    };
  }
  // No items supplied — fall back to the flat quantity/total fields (legacy path).
  return {
    items: [],
    quantity: Number(body.quantity) || 0,
    total_amount: Math.max(0, (Number(body.total_amount) || 0) - order_discount) + delivery_charge,
    order_discount, delivery_charge,
  };
}

async function writeResellerItems(client, orderId, items) {
  await client.query('DELETE FROM reseller_order_items WHERE order_id = $1', [orderId]);
  for (const it of items) {
    await client.query(
      `INSERT INTO reseller_order_items (order_id, description, quantity, unit_price, discount, line_total, product_id, size, inventory_item_id, variant_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [orderId, it.description, it.quantity, it.unit_price, it.discount, it.line_total, it.product_id || null, it.size || null, it.inventory_item_id || null, it.variant_id || null]
    );
  }
}

// Stock a set of order lines ties up, keyed "itemId|size". `active` is false
// for cancelled orders (which hold no stock).
function deductionSet(items, active) {
  const m = {};
  if (active) for (const it of items) if (it.inventory_item_id) {
    const k = `${it.inventory_item_id}|${it.size || ''}`;
    m[k] = (m[k] || 0) + Number(it.quantity || 0);
  }
  return m;
}
// Net change between two deduction sets → { out:[…], inn:[…] } moves.
function diffDeductions(oldM, newM) {
  const keys = new Set([...Object.keys(oldM), ...Object.keys(newM)]);
  const out = [], inn = [];
  for (const k of keys) {
    const delta = (newM[k] || 0) - (oldM[k] || 0);
    const [item_id, size] = k.split('|');
    if (delta > 0) out.push({ inventory_item_id: Number(item_id), size: size || null, qty: delta });
    else if (delta < 0) inn.push({ inventory_item_id: Number(item_id), size: size || null, qty: -delta });
  }
  return { out, inn };
}
// Verify OUT moves fit current on-hand. Returns an error message or null.
async function assertStockFor(moves) {
  if (!moves.length) return null;
  const stockByItem = await uniformStockByItem();
  const sellable = await sellableItemsById();
  for (const d of moves) {
    const onHand = stockByItem[d.inventory_item_id]?.sizes?.[d.size || ''] || 0;
    if (d.qty > onHand) return `Not enough stock for ${sellable[d.inventory_item_id]?.name || 'item'}${d.size ? ` (size ${d.size})` : ''} — only ${onHand} in stock.`;
  }
  return null;
}

async function getResellerOrderFull(id) {
  const o = await get(`
    SELECT o.*, r.name AS reseller_name, r.company AS reseller_company
    FROM reseller_orders o JOIN resellers r ON r.id = o.reseller_id WHERE o.id = ?
  `, [id]);
  if (!o) return null;
  o.items = await query(`
    SELECT id, description, quantity, unit_price::float AS unit_price, discount::float AS discount, line_total::float AS line_total,
           product_id, size, inventory_item_id, variant_id
    FROM reseller_order_items WHERE order_id = ? ORDER BY id
  `, [id]);
  o.payments = await query(`
    SELECT p.*, u.name AS recorded_by_name FROM reseller_payments p
    LEFT JOIN users u ON u.id = p.recorded_by WHERE p.order_id = ? ORDER BY p.paid_on DESC NULLS LAST, p.id DESC
  `, [id]);
  o.total_paid = o.payments.reduce((a, p) => a + Number(p.amount || 0), 0);
  o.balance = (Number(o.total_amount) || 0) - o.total_paid;
  return o;
}

// Directory list — each reseller with order/sales/paid/balance roll-ups.
app.get('/api/resellers', auth, wrap(async (req, res) => {
  const rows = await query(`
    SELECT r.*,
           COUNT(o.id)::int AS order_count,
           COALESCE(SUM(o.total_amount), 0)::float AS total_sales,
           COALESCE((SELECT SUM(p.amount) FROM reseller_payments p
                     JOIN reseller_orders o2 ON o2.id = p.order_id
                     WHERE o2.reseller_id = r.id AND o2.status <> 'cancelled'), 0)::float AS total_paid
    FROM resellers r
    LEFT JOIN reseller_orders o ON o.reseller_id = r.id AND o.status <> 'cancelled'
    GROUP BY r.id
    ORDER BY r.name ASC
  `);
  rows.forEach((r) => { r.balance = (r.total_sales || 0) - (r.total_paid || 0); });
  res.json(rows);
}));

app.post('/api/resellers', auth, wrap(async (req, res) => {
  const { name, company, contact, messenger_name, region, province, commission_rate, status, notes } = req.body;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name required' });
  const inserted = await run(`
    INSERT INTO resellers (name, company, contact, messenger_name, region, province, commission_rate, status, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
  `, [name.trim(), company || null, contact || null, messenger_name || null, region || null, province || null,
      Number(commission_rate) || 0, status || 'active', notes || null]);
  res.status(201).json(inserted.rows[0]);
}));

app.put('/api/resellers/:id', auth, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM resellers WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Reseller not found' });
  const m = { ...existing };
  for (const f of ['name', 'company', 'contact', 'messenger_name', 'region', 'province', 'commission_rate', 'status', 'notes']) {
    if (f in req.body) m[f] = req.body[f];
  }
  if (!String(m.name || '').trim()) return res.status(400).json({ error: 'Name required' });
  await run(`
    UPDATE resellers SET name=?, company=?, contact=?, messenger_name=?, region=?, province=?, commission_rate=?, status=?, notes=? WHERE id=?
  `, [String(m.name).trim(), m.company || null, m.contact || null, m.messenger_name || null, m.region || null,
      m.province || null, Number(m.commission_rate) || 0, m.status || 'active', m.notes || null, req.params.id]);
  res.json(await get('SELECT * FROM resellers WHERE id = ?', [req.params.id]));
}));

app.delete('/api/resellers/:id', auth, admin, wrap(async (req, res) => {
  const existing = await get('SELECT id FROM resellers WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Reseller not found' });
  await run('DELETE FROM resellers WHERE id = ?', [req.params.id]); // cascades to orders + payments
  res.json({ ok: true });
}));

// Orders list (Tab 2) — reseller name + paid/balance per order. Optional filters.
app.get('/api/reseller-orders', auth, wrap(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.reseller_id) { where.push('o.reseller_id = ?'); params.push(req.query.reseller_id); }
  if (req.query.status) { where.push('o.status = ?'); params.push(req.query.status); }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const rows = await query(`
    SELECT o.*, r.name AS reseller_name, r.company AS reseller_company,
           COALESCE((SELECT SUM(p.amount) FROM reseller_payments p WHERE p.order_id = o.id), 0)::float AS total_paid
    FROM reseller_orders o
    JOIN resellers r ON r.id = o.reseller_id
    ${whereSql}
    ORDER BY o.order_date DESC NULLS LAST, o.id DESC
  `, params);
  rows.forEach((o) => { o.balance = (Number(o.total_amount) || 0) - (o.total_paid || 0); });
  res.json(rows);
}));

// Single order with its payments.
app.get('/api/reseller-orders/:id', auth, wrap(async (req, res) => {
  const o = await getResellerOrderFull(req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
}));

app.post('/api/reseller-orders', auth, wrap(async (req, res) => {
  const { reseller_id, order_date, description, status, notes, discount_note } = req.body;
  if (!reseller_id) return res.status(400).json({ error: 'Reseller is required' });
  const norm = await normalizeResellerOrder(req.body);
  const finalStatus = RESELLER_ORDER_STATUSES.includes(status) ? status : 'pending';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ins = await client.query(`
      INSERT INTO reseller_orders (reseller_id, order_date, description, quantity, total_amount, order_discount, delivery_charge, discount_note, status, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id
    `, [reseller_id, order_date || null, description || null, norm.quantity, norm.total_amount, norm.order_discount,
        norm.delivery_charge, discount_note || null, finalStatus, notes || null]);
    const orderId = ins.rows[0].id;
    if (norm.items.length) await writeResellerItems(client, orderId, norm.items);
    // A non-cancelled order draws down Reseller stock.
    await applyStoreStock(client, storeStockSet(norm.items, finalStatus !== 'cancelled'), -1, 'reseller');
    await client.query('COMMIT');
    res.status(201).json(await getResellerOrderFull(orderId));
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}));

app.put('/api/reseller-orders/:id', auth, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM reseller_orders WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Order not found' });
  const pick = (f) => (f in req.body ? req.body[f] : existing[f]);
  const reseller_id = pick('reseller_id');
  const order_date = pick('order_date');
  const description = pick('description');
  const notes = pick('notes');
  const discount_note = pick('discount_note');
  const status = RESELLER_ORDER_STATUSES.includes(pick('status')) ? pick('status') : 'pending';

  // When an items[] array is sent, recompute roll-ups + rewrite items; otherwise keep the flat totals.
  let quantity, total_amount, order_discount, delivery_charge, rewriteItems = false, items = [];
  if ('items' in req.body) {
    const norm = await normalizeResellerOrder(req.body);
    ({ quantity, total_amount, order_discount, delivery_charge, items } = norm);
    rewriteItems = true;
  } else {
    quantity = 'quantity' in req.body ? Number(req.body.quantity) || 0 : existing.quantity;
    total_amount = 'total_amount' in req.body ? Number(req.body.total_amount) || 0 : existing.total_amount;
    order_discount = 'order_discount' in req.body ? Number(req.body.order_discount) || 0 : existing.order_discount;
    delivery_charge = 'delivery_charge' in req.body ? Number(req.body.delivery_charge) || 0 : existing.delivery_charge;
  }

  // Reconcile manual stock: compare what the order held before vs. after this edit.
  const oldItems = await query('SELECT product_id, variant_id, quantity FROM reseller_order_items WHERE order_id = ?', [req.params.id]);
  const newItems = rewriteItems ? items : oldItems;
  const oldM = storeStockSet(oldItems, existing.status !== 'cancelled');
  const newM = storeStockSet(newItems, status !== 'cancelled');
  const { dec, inc } = diffStoreStock(oldM, newM);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      UPDATE reseller_orders SET reseller_id=$1, order_date=$2, description=$3, quantity=$4, total_amount=$5,
             order_discount=$6, delivery_charge=$7, discount_note=$8, status=$9, notes=$10 WHERE id=$11
    `, [reseller_id, order_date || null, description || null, Number(quantity) || 0, Number(total_amount) || 0,
        Number(order_discount) || 0, Number(delivery_charge) || 0, discount_note || null, status, notes || null, req.params.id]);
    if (rewriteItems) await writeResellerItems(client, req.params.id, items);
    await applyStoreStock(client, dec, -1, 'reseller');
    await applyStoreStock(client, inc, +1, 'reseller');
    await client.query('COMMIT');
    res.json(await getResellerOrderFull(req.params.id));
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}));

app.delete('/api/reseller-orders/:id', auth, admin, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM reseller_orders WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Order not found' });
  const items = await query('SELECT product_id, variant_id, quantity FROM reseller_order_items WHERE order_id = ?', [req.params.id]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Give back the Reseller stock this order was holding (if it wasn't cancelled).
    await applyStoreStock(client, storeStockSet(items, existing.status !== 'cancelled'), +1, 'reseller');
    await client.query('DELETE FROM reseller_orders WHERE id = $1', [req.params.id]); // cascades to items + payments
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}));

// Record a payment against a reseller order.
// Receipt links must point to Google Drive (drive.google.com / docs.google.com).
function isDriveUrl(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'drive.google.com' || h === 'docs.google.com';
  } catch { return false; }
}

app.post('/api/reseller-orders/:id/payments', auth, wrap(async (req, res) => {
  const order = await get('SELECT id FROM reseller_orders WHERE id = ?', [req.params.id]);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const amount = Number(req.body.amount);
  if (!amount || amount <= 0) return res.status(400).json({ error: 'A positive amount is required' });
  const receiptUrl = (req.body.receipt_url || '').trim() || null;
  if (receiptUrl && !isDriveUrl(receiptUrl)) return res.status(400).json({ error: 'Receipt link must be a Google Drive link (drive.google.com or docs.google.com).' });
  const inserted = await run(`
    INSERT INTO reseller_payments (order_id, amount, method, reference, paid_on, recorded_by, receipt_url)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *
  `, [req.params.id, amount, req.body.method || 'cash', req.body.reference || null,
      req.body.paid_on || null, req.user?.id || null, receiptUrl]);
  res.status(201).json(inserted.rows[0]);
}));

app.delete('/api/reseller-payments/:id', auth, admin, wrap(async (req, res) => {
  await run('DELETE FROM reseller_payments WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// Dashboard summary (Tab 1).
app.get('/api/resellers/dashboard', auth, wrap(async (req, res) => {
  const resellerCounts = await get(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'active')::int AS active
    FROM resellers
  `);
  const orderTotals = await get(`
    SELECT COUNT(*)::int AS count,
           COALESCE(SUM(total_amount),0)::float AS total_sales
    FROM reseller_orders WHERE status <> 'cancelled'
  `);
  const { paid } = await get(`
    SELECT COALESCE(SUM(p.amount),0)::float AS paid
    FROM reseller_payments p JOIN reseller_orders o ON o.id = p.order_id
    WHERE o.status <> 'cancelled'
  `);
  const topResellers = await query(`
    SELECT r.id, r.name, r.company,
           COUNT(DISTINCT o.id)::int AS orders,
           COALESCE(SUM(o.total_amount),0)::float AS sales,
           COALESCE((SELECT SUM(p.amount) FROM reseller_payments p
                     JOIN reseller_orders o2 ON o2.id = p.order_id
                     WHERE o2.reseller_id = r.id AND o2.status <> 'cancelled'),0)::float AS paid
    FROM resellers r
    LEFT JOIN reseller_orders o ON o.reseller_id = r.id AND o.status <> 'cancelled'
    GROUP BY r.id
    HAVING COALESCE(SUM(o.total_amount),0) > 0
    ORDER BY sales DESC
    LIMIT 5
  `);
  topResellers.forEach((r) => { r.balance = (r.sales || 0) - (r.paid || 0); });
  const recentOrders = await query(`
    SELECT o.id, o.order_date, o.total_amount::float AS total_amount, o.status, o.description,
           r.name AS reseller_name,
           COALESCE((SELECT SUM(p.amount) FROM reseller_payments p WHERE p.order_id = o.id),0)::float AS total_paid
    FROM reseller_orders o JOIN resellers r ON r.id = o.reseller_id
    ORDER BY o.order_date DESC NULLS LAST, o.id DESC
    LIMIT 8
  `);
  recentOrders.forEach((o) => { o.balance = (Number(o.total_amount) || 0) - (o.total_paid || 0); });
  const byStatus = await query(`
    SELECT status, COUNT(*)::int AS count, COALESCE(SUM(total_amount),0)::float AS sales
    FROM reseller_orders GROUP BY status
  `);
  res.json({
    resellers: resellerCounts,
    orders: {
      count: orderTotals.count,
      totalSales: orderTotals.total_sales,
      totalPaid: paid,
      outstanding: (orderTotals.total_sales || 0) - (paid || 0),
    },
    topResellers,
    recentOrders,
    byStatus,
  });
}));

// ---------------------------------------------------------------------------
// USERS (for assigning tasks)
// ---------------------------------------------------------------------------
app.get('/api/users', auth, wrap(async (req, res) => {
  res.json(await query('SELECT id, name, role FROM users ORDER BY name'));
}));

// ---------------------------------------------------------------------------
// ADMIN — user management (includes PINs) + per-role tab permissions
// ---------------------------------------------------------------------------
app.get('/api/admin/users', auth, superadmin, wrap(async (req, res) => {
  // PINs are never sent to the browser — only whether one is set.
  res.json(await query('SELECT id, name, role, email, created_at FROM users ORDER BY id'));
}));

app.post('/api/admin/users', auth, superadmin, wrap(async (req, res) => {
  const name = (req.body.name || '').trim();
  const role = (req.body.role || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  if (!name || !role || !email) return res.status(400).json({ error: 'Name, role and email are required' });
  const clash = await get('SELECT id FROM users WHERE lower(email) = ?', [email]);
  if (clash) return res.status(409).json({ error: 'That email is already used by another user' });
  // Password optional — defaults to the shared starter password (staff1234),
  // which the user changes after their first login.
  const password = String(req.body.password || '').trim() || DEFAULT_PASSWORD;
  const r = await run('INSERT INTO users (name, role, email, password_hash) VALUES (?, ?, ?, ?) RETURNING id, name, role, email',
    [name, role, email, hashPassword(password)]);
  res.status(201).json(r.rows[0]);
}));

app.put('/api/admin/users/:id', auth, superadmin, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'User not found' });

  const merged = { ...existing };
  for (const f of ['name', 'role']) if (f in req.body) merged[f] = String(req.body[f]).trim();
  if ('email' in req.body) merged.email = String(req.body.email || '').trim().toLowerCase() || null;
  if (!merged.name || !merged.role || !merged.email) return res.status(400).json({ error: 'Name, role and email are required' });

  // Email must stay unique across users.
  const clash = await get('SELECT id FROM users WHERE lower(email) = ? AND id <> ?', [merged.email, req.params.id]);
  if (clash) return res.status(409).json({ error: 'That email is already used by another user' });

  // Password reset is optional — a blank/absent password keeps the current one.
  const newPassword = String(req.body.password || '').trim();
  const passwordHash = newPassword ? hashPassword(newPassword) : existing.password_hash;

  // Don't allow demoting the last remaining owner-level account (admin/superadmin).
  if (isAdminRole(existing.role) && !isAdminRole(merged.role)) {
    const { n } = await get("SELECT COUNT(*)::int AS n FROM users WHERE role IN ('admin','superadmin')");
    if (n <= 1) return res.status(400).json({ error: 'Cannot change the role of the only admin' });
  }

  await run('UPDATE users SET name = ?, role = ?, email = ?, password_hash = ? WHERE id = ?',
    [merged.name, merged.role, merged.email, passwordHash, req.params.id]);
  res.json(await get('SELECT id, name, role, email FROM users WHERE id = ?', [req.params.id]));
}));

app.delete('/api/admin/users/:id', auth, superadmin, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'User not found' });
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
  if (isAdminRole(existing.role)) {
    const { n } = await get("SELECT COUNT(*)::int AS n FROM users WHERE role IN ('admin','superadmin')");
    if (n <= 1) return res.status(400).json({ error: 'Cannot delete the only admin' });
  }
  // Keep referential history intact: detach this user from every record that
  // references them (tasks, logs, payments, expenses, inventory, sales,
  // activity), then delete the account — all atomically.
  const id = req.params.id;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE tasks SET assigned_to = NULL WHERE assigned_to = $1', [id]);
    await client.query('UPDATE project_logs SET changed_by = NULL WHERE changed_by = $1', [id]);
    await client.query('UPDATE payments SET recorded_by = NULL WHERE recorded_by = $1', [id]);
    await client.query('UPDATE expenses SET recorded_by = NULL WHERE recorded_by = $1', [id]);
    await client.query('UPDATE expenses SET staff_id = NULL WHERE staff_id = $1', [id]);
    await client.query('UPDATE inventory_txns SET recorded_by = NULL WHERE recorded_by = $1', [id]);
    await client.query('UPDATE store_sales SET sold_by = NULL WHERE sold_by = $1', [id]);
    await client.query('UPDATE activity_log SET user_id = NULL WHERE user_id = $1', [id]);
    await client.query('DELETE FROM users WHERE id = $1', [id]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  res.json({ ok: true });
}));

// Per-role tab visibility — public reference data used to build each nav.
app.get('/api/permissions', wrap(async (req, res) => {
  res.json(await getPermissions());
}));

app.put('/api/permissions', auth, superadmin, wrap(async (req, res) => {
  const map = req.body && typeof req.body === 'object' ? req.body : {};
  // Admin always retains every tab.
  map.admin = DEFAULT_TAB_PERMS.admin;
  await run(
    `INSERT INTO app_settings (key, value) VALUES ('role_tabs', ?)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify(map)]
  );
  res.json(await getPermissions());
}));

// Per-role price/amount visibility — public reference data (list of roles that see ₱).
app.get('/api/price-visibility', wrap(async (req, res) => {
  res.json(await getPriceRoles());
}));

app.put('/api/price-visibility', auth, superadmin, wrap(async (req, res) => {
  const raw = Array.isArray(req.body) ? req.body : (Array.isArray(req.body?.roles) ? req.body.roles : []);
  const clean = Array.from(new Set([...ADMIN_ROLES, ...raw.filter((r) => typeof r === 'string')]));
  await writeSetting('price_roles', JSON.stringify(clean));
  res.json(await getPriceRoles());
}));

// ---------------------------------------------------------------------------
// PROJECT COMMENTS — updates feed with @mentions of other users
// ---------------------------------------------------------------------------
app.get('/api/projects/:id/comments', auth, wrap(async (req, res) => {
  res.json(await query(`
    SELECT c.id, c.body, c.mentions, c.created_at, c.user_id,
           u.name AS user_name, u.role AS user_role
    FROM project_comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.project_id = ?
    ORDER BY c.id ASC
  `, [req.params.id]));
}));

app.post('/api/projects/:id/comments', auth, wrap(async (req, res) => {
  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Comment cannot be empty' });
  const project = await get('SELECT id, job_order_number FROM projects WHERE id = ?', [req.params.id]);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  // Validate @mentions against real users; drop the author and duplicates.
  let mentions = Array.isArray(req.body?.mentions) ? req.body.mentions.map(Number).filter(Boolean) : [];
  if (mentions.length) {
    const valid = await query('SELECT id FROM users WHERE id = ANY(?)', [mentions]);
    const validIds = new Set(valid.map((v) => v.id));
    mentions = [...new Set(mentions.filter((m) => validIds.has(m) && m !== req.user.id))];
  }

  const inserted = await run(
    'INSERT INTO project_comments (project_id, user_id, body, mentions) VALUES (?, ?, ?, ?) RETURNING id',
    [req.params.id, req.user.id, body, JSON.stringify(mentions)]
  );

  // Notify each mentioned user via a reminder linked to this project.
  const snippet = body.length > 120 ? body.slice(0, 117) + '…' : body;
  for (const uid of mentions) {
    await run('INSERT INTO tasks (project_id, assigned_to, title, description) VALUES (?, ?, ?, ?)',
      [req.params.id, uid, `Tagged in ${project.job_order_number}`, snippet]);
  }

  const full = await get(`
    SELECT c.id, c.body, c.mentions, c.created_at, c.user_id, u.name AS user_name, u.role AS user_role
    FROM project_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?
  `, [inserted.rows[0].id]);
  res.status(201).json(full);
}));

app.delete('/api/comments/:id', auth, wrap(async (req, res) => {
  const c = await get('SELECT user_id FROM project_comments WHERE id = ?', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Comment not found' });
  if (c.user_id !== req.user.id && !isAdminRole(req.user.role)) {
    return res.status(403).json({ error: 'Only the author or an admin can delete a comment' });
  }
  await run('DELETE FROM project_comments WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// TASKS
// ---------------------------------------------------------------------------
app.get('/api/tasks', auth, wrap(async (req, res) => {
  const { assigned_to, project_id, done } = req.query;
  const where = [];
  const params = [];
  if (assigned_to) { where.push('t.assigned_to = ?'); params.push(assigned_to); }
  if (project_id) { where.push('t.project_id = ?'); params.push(project_id); }
  if (done === '0' || done === '1') { where.push('t.is_done = ?'); params.push(Number(done)); }
  const rows = await query(`
    SELECT t.*, u.name AS assigned_name, u.role AS assigned_role,
           p.job_order_number, c.name AS customer_name
    FROM tasks t
    LEFT JOIN users u ON u.id = t.assigned_to
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN customers c ON c.id = p.customer_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY t.is_done ASC, t.due_date ASC, t.id DESC
  `, params);
  res.json(rows);
}));

// Any signed-in user can create a reminder and tag it to a person, several
// people, or everyone (all staff). 'all' / an array broadcasts one copy each.
app.post('/api/tasks', auth, wrap(async (req, res) => {
  const { project_id, assigned_to, title, description, due_date } = req.body;
  if (!title) return res.status(400).json({ error: 'Title required' });
  let assignees;
  if (assigned_to === 'all') {
    assignees = (await query('SELECT id FROM users ORDER BY id')).map((u) => u.id);
  } else if (Array.isArray(assigned_to)) {
    assignees = assigned_to.filter(Boolean).map(Number);
  } else {
    assignees = [assigned_to ? Number(assigned_to) : null];
  }
  if (assignees.length === 0) assignees = [null];
  const created = [];
  for (const a of assignees) {
    const inserted = await run(`
      INSERT INTO tasks (project_id, assigned_to, title, description, due_date)
      VALUES (?, ?, ?, ?, ?)
      RETURNING *
    `, [project_id || null, a || null, title, description || null, due_date || null]);
    created.push(inserted.rows[0]);
  }
  res.status(201).json({ count: created.length, tasks: created });
}));

app.put('/api/tasks/:id/done', auth, wrap(async (req, res) => {
  const done = req.body.is_done === undefined ? 1 : Number(req.body.is_done);
  const updated = await run('UPDATE tasks SET is_done = ? WHERE id = ? RETURNING *', [done, req.params.id]);
  res.json(updated.rows[0]);
}));

// ---------------------------------------------------------------------------
// DASHBOARD
// ---------------------------------------------------------------------------
app.get('/api/dashboard', auth, wrap(async (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const weekAhead = new Date();
  weekAhead.setDate(weekAhead.getDate() + 7);
  const weekStr = weekAhead.toISOString().slice(0, 10);
  const monthStart = today.slice(0, 8) + '01';
  // Rolling 30-day window for "due this month" so it always covers "due this week".
  const monthAhead = new Date();
  monthAhead.setDate(monthAhead.getDate() + 30);
  const monthStr = monthAhead.toISOString().slice(0, 10);

  const activeStatuses = "('inquiry','quotation','confirmed','layout_pattern','purchasing','printing','cutting_sewing','qa','ready')";

  const { n: totalActive } = await get(
    `SELECT COUNT(*)::int AS n FROM projects WHERE status IN ${activeStatuses}`
  );
  const { n: dueThisWeek } = await get(
    `SELECT COUNT(*)::int AS n FROM projects WHERE status IN ${activeStatuses}
     AND target_date >= ? AND target_date <= ?`, [today, weekStr]
  );
  const { n: overdue } = await get(
    `SELECT COUNT(*)::int AS n FROM projects WHERE status IN ${activeStatuses} AND target_date < ?`, [today]
  );
  const { n: completedThisMonth } = await get(
    `SELECT COUNT(*)::int AS n FROM projects WHERE status IN ('delivered','for_payment','paid') AND updated_at >= ?`, [monthStart]
  );

  // Total pieces / units due (sum of quantity) among active orders.
  const { n: unitsDueThisWeek } = await get(
    `SELECT COALESCE(SUM(quantity), 0)::int AS n FROM projects
     WHERE status IN ${activeStatuses} AND target_date >= ? AND target_date <= ?`, [today, weekStr]
  );
  const { n: unitsDueThisMonth } = await get(
    `SELECT COALESCE(SUM(quantity), 0)::int AS n FROM projects
     WHERE status IN ${activeStatuses} AND target_date >= ? AND target_date <= ?`, [today, monthStr]
  );

  const byStageRows = await query('SELECT status, COUNT(*)::int AS n FROM projects GROUP BY status');
  const byStage = {};
  STAGE_KEYS.forEach((k) => { byStage[k] = 0; });
  byStageRows.forEach((r) => { byStage[r.status] = r.n; });

  res.json({ totalActive, dueThisWeek, overdue, completedThisMonth, unitsDueThisWeek, unitsDueThisMonth, byStage });
}));

// ---------------------------------------------------------------------------
// OWNER DASHBOARD — executive year/month totals + monthly series (by order date)
// ---------------------------------------------------------------------------
app.get('/api/owner-dashboard', auth, superadmin, wrap(async (req, res) => {
  const year = new Date().getFullYear();
  const currentMonth = new Date().getMonth() + 1; // 1-12
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;

  // One pass: per-month sales (revenue), project count, and pieces (units).
  // Sales (revenue) only counts Confirmed+ orders; project/piece counts show the full pipeline.
  const rows = await query(`
    SELECT EXTRACT(MONTH FROM created_at::date)::int AS m,
           COUNT(*)::int AS projects,
           COALESCE(SUM(quantity), 0)::int AS pieces,
           COALESCE(SUM(total_amount) FILTER (WHERE status NOT IN ('inquiry','quotation')), 0)::float AS sales
    FROM projects
    WHERE created_at::date >= ?::date AND created_at::date <= ?::date
    GROUP BY m
  `, [yearStart, yearEnd]);

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const byMonth = {};
  rows.forEach((r) => { byMonth[r.m] = r; });
  const monthly = MONTHS.map((label, i) => {
    const r = byMonth[i + 1] || {};
    return { month: i + 1, label, sales: r.sales || 0, projects: r.projects || 0, pieces: r.pieces || 0 };
  });

  const sum = (key) => monthly.reduce((a, m) => a + m[key], 0);
  const cur = monthly[currentMonth - 1] || { sales: 0, projects: 0, pieces: 0 };

  // Money actually collected (sum of payments) vs outstanding balance.
  const { n: totalCollected } = await get('SELECT COALESCE(SUM(amount),0)::float AS n FROM payments');
  const { n: confirmedSales } = await get(
    `SELECT COALESCE(SUM(total_amount),0)::float AS n FROM projects WHERE status NOT IN ('inquiry','quotation')`
  );
  const outstanding = confirmedSales - totalCollected;

  // Sales (revenue) by product category — this year. Revenue counts Confirmed+ orders only.
  const byCategory = await query(`
    SELECT category,
           COUNT(*)::int AS projects,
           COALESCE(SUM(total_amount) FILTER (WHERE status NOT IN ('inquiry','quotation')),0)::float AS sales,
           COALESCE(SUM(quantity),0)::int AS pieces
    FROM projects
    WHERE created_at::date >= ?::date AND created_at::date <= ?::date
    GROUP BY category
    ORDER BY sales DESC
  `, [yearStart, yearEnd]);

  // Sales by customer REGION — this year, ranked (top regions first). Revenue counts Confirmed+ orders only.
  const byRegion = await query(`
    SELECT COALESCE(NULLIF(TRIM(c.region), ''), 'Unspecified') AS region,
           COUNT(*)::int AS projects,
           COALESCE(SUM(p.total_amount) FILTER (WHERE p.status NOT IN ('inquiry','quotation')),0)::float AS sales,
           COALESCE(SUM(p.quantity),0)::int AS pieces
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.created_at::date >= ?::date AND p.created_at::date <= ?::date
    GROUP BY region
    ORDER BY sales DESC, projects DESC
  `, [yearStart, yearEnd]);

  // Sales by customer TYPE — this year (shown as a percentage share). Revenue counts Confirmed+ orders only.
  const byType = await query(`
    SELECT COALESCE(NULLIF(TRIM(c.type), ''), 'Untyped') AS type,
           COUNT(*)::int AS projects,
           COALESCE(SUM(p.total_amount) FILTER (WHERE p.status NOT IN ('inquiry','quotation')),0)::float AS sales,
           COALESCE(SUM(p.quantity),0)::int AS pieces
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.created_at::date >= ?::date AND p.created_at::date <= ?::date
    GROUP BY type
    ORDER BY sales DESC, projects DESC
  `, [yearStart, yearEnd]);

  // POS / store sales summary (total, today, this month, by store).
  const ymd = new Date().toISOString().slice(0, 10);
  const ym = ymd.slice(0, 7);
  const [posTot, posToday, posMonth, posByStore] = await Promise.all([
    get('SELECT COALESCE(SUM(total),0)::float AS total, COUNT(*)::int AS count FROM store_sales'),
    get("SELECT COALESCE(SUM(total),0)::float AS total, COUNT(*)::int AS count FROM store_sales WHERE sold_at::date = ?", [ymd]),
    get("SELECT COALESCE(SUM(total),0)::float AS total FROM store_sales WHERE to_char(sold_at,'YYYY-MM') = ?", [ym]),
    query('SELECT st.name AS store, COALESCE(SUM(sa.total),0)::float AS total, COUNT(*)::int AS count FROM store_sales sa LEFT JOIN stores st ON st.id = sa.store_id GROUP BY st.name ORDER BY total DESC'),
  ]);
  const pos = { total: posTot.total, count: posTot.count, today: posToday.total, todayCount: posToday.count, thisMonth: posMonth.total, byStore: posByStore };

  // Reseller collections — payments received on non-cancelled reseller orders.
  const resellerAgg = await get(`
    SELECT COALESCE((SELECT SUM(p.amount) FROM reseller_payments p
                     JOIN reseller_orders o ON o.id = p.order_id
                     WHERE o.status <> 'cancelled'), 0)::float AS collected,
           COALESCE((SELECT SUM(total_amount) FROM reseller_orders WHERE status <> 'cancelled'), 0)::float AS sales,
           (SELECT COUNT(*)::int FROM reseller_orders WHERE status <> 'cancelled') AS orders
  `);
  const resellers = {
    collected: resellerAgg.collected,
    sales: resellerAgg.sales,
    orders: resellerAgg.orders,
    outstanding: (resellerAgg.sales || 0) - (resellerAgg.collected || 0),
  };

  res.json({
    year,
    summary: {
      salesYear: sum('sales'),
      salesMonth: cur.sales,
      totalCollected,
      outstanding,
      confirmedSales,
      projectsYear: sum('projects'),
      projectsMonth: cur.projects,
      piecesYear: sum('pieces'),
      piecesMonth: cur.pieces,
      // Combined collected sales across project payments + POS store sales + reseller payments.
      collectedProjects: totalCollected,
      collectedPos: pos.total,
      collectedResellers: resellers.collected,
      collectedTotal: totalCollected + pos.total + resellers.collected,
    },
    pos,
    resellers,
    monthly,
    byCategory,
    byRegion,
    byType,
  });
}));

// ---------------------------------------------------------------------------
// REPORTS — flexible aggregation grouped by time period / product / customer …
// ---------------------------------------------------------------------------
app.get('/api/reports', auth, wrap(async (req, res) => {
  const { groupBy = 'month', dateField = 'created', from, to, status = 'all' } = req.query;

  const dateCol = dateField === 'target' ? 'p.target_date' : 'p.created_at';

  const where = [];
  const params = [];
  // Financials only reflect Confirmed+ orders — new Inquiry/Quotation projects are excluded.
  where.push(`p.status NOT IN ('inquiry','quotation')`);
  if (from) { where.push(`${dateCol}::date >= ?::date`); params.push(from); }
  if (to) { where.push(`${dateCol}::date <= ?::date`); params.push(to); }
  if (status === 'delivered') where.push(`p.status = 'delivered'`);
  else if (status === 'for_payment') where.push(`p.status = 'for_payment'`);
  else if (status === 'paid') where.push(`p.status = 'paid'`);
  else if (status === 'active') where.push(`p.status NOT IN ('delivered','for_payment','paid')`);
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  let keyExpr;
  let joinSql = '';
  let chronological = false;
  switch (groupBy) {
    case 'year':     keyExpr = `to_char(${dateCol}, 'YYYY')`;          chronological = true; break;
    case 'week':     keyExpr = `to_char(${dateCol}, 'IYYY-"W"IW')`;    chronological = true; break;
    case 'category': keyExpr = `p.category`; break;
    case 'status':   keyExpr = `p.status`; break;
    case 'priority': keyExpr = `p.priority`; break;
    case 'customer':
      keyExpr = `COALESCE(NULLIF(c.company, ''), c.name)`;
      joinSql = 'LEFT JOIN customers c ON c.id = p.customer_id';
      break;
    case 'month':
    default:         keyExpr = `to_char(${dateCol}, 'YYYY-MM')`;       chronological = true; break;
  }

  const orderSql = chronological ? 'gkey ASC' : 'revenue DESC, orders DESC';

  const rows = (await query(`
    SELECT ${keyExpr} AS gkey,
           COUNT(*)::int AS orders,
           COALESCE(SUM(p.quantity), 0)::int AS units,
           COALESCE(SUM(p.total_amount), 0)::float AS revenue
    FROM projects p
    ${joinSql}
    ${whereSql}
    GROUP BY gkey
    ORDER BY ${orderSql}
  `, params)).map((r) => ({ key: r.gkey ?? '—', orders: r.orders, units: r.units, revenue: r.revenue }));

  const summary = await get(`
    SELECT COUNT(*)::int AS orders,
           COALESCE(SUM(p.quantity), 0)::int AS units,
           COALESCE(SUM(p.total_amount), 0)::float AS revenue
    FROM projects p
    ${joinSql}
    ${whereSql}
  `, params);
  summary.avgOrderValue = summary.orders ? summary.revenue / summary.orders : 0;

  res.json({ groupBy, dateField, from: from || null, to: to || null, status, chronological, summary, rows });
}));

// ---------------------------------------------------------------------------
// PAYMENTS — partials/installments per project; balances & collection summary
// ---------------------------------------------------------------------------
// "Confirmed" sales = orders past the quotation stage.
const NOT_CONFIRMED = "('inquiry','quotation')";

function paymentStatus(total, paid) {
  if (paid <= 0) return 'unpaid';
  if (total - paid > 0.009) return 'partial';
  return 'paid';
}

// Payment file links must point to Google Drive (drive.google.com / docs.google.com).
function isGoogleDriveLink(url) {
  try {
    const h = new URL(String(url).trim()).hostname.toLowerCase();
    return h === 'drive.google.com' || h === 'docs.google.com';
  } catch {
    return false;
  }
}

async function projectBalances() {
  const rows = await query(`
    SELECT p.id, p.job_order_number, p.project_name,
           p.total_amount::float AS total_amount, p.status,
           c.name AS customer_name, c.company AS customer_company,
           COALESCE(pay.paid, 0)::float AS total_paid
    FROM projects p
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN (SELECT project_id, SUM(amount) AS paid FROM payments GROUP BY project_id) pay ON pay.project_id = p.id
    WHERE p.status NOT IN ${NOT_CONFIRMED}
    ORDER BY p.job_order_number DESC
  `);
  return rows.map((r) => {
    const balance = (r.total_amount || 0) - (r.total_paid || 0);
    return { ...r, balance, payment_status: paymentStatus(r.total_amount || 0, r.total_paid || 0) };
  });
}

// Per-project balance table.
app.get('/api/payments/projects', auth, wrap(async (req, res) => {
  res.json(await projectBalances());
}));

// Sales / collection summary.
app.get('/api/payments/summary', auth, wrap(async (req, res) => {
  const bal = await projectBalances();
  const totalSales = bal.reduce((a, p) => a + (p.total_amount || 0), 0);
  const totalCollected = bal.reduce((a, p) => a + (p.total_paid || 0), 0);
  const counts = { paid: 0, partial: 0, unpaid: 0 };
  bal.forEach((p) => { counts[p.payment_status] += 1; });
  res.json({
    totalSales,
    totalCollected,
    totalOutstanding: totalSales - totalCollected,
    fullyPaid: counts.paid,
    partiallyPaid: counts.partial,
    unpaid: counts.unpaid,
  });
}));

// Transaction history (filters: from, to, method, project_id, status).
app.get('/api/payments', auth, wrap(async (req, res) => {
  const { from, to, method, project_id, status } = req.query;
  const where = [];
  const params = [];
  if (from) { where.push('pay.paid_on >= ?'); params.push(from); }
  if (to) { where.push('pay.paid_on <= ?'); params.push(to); }
  if (method) { where.push('pay.method = ?'); params.push(method); }
  if (project_id) { where.push('pay.project_id = ?'); params.push(project_id); }

  let rows = await query(`
    SELECT pay.id, pay.paid_on, pay.amount::float AS amount, pay.method, pay.reference, pay.file_url, pay.created_at,
           p.id AS project_id, p.job_order_number, p.project_name,
           c.name AS customer_name, c.company AS customer_company,
           u.name AS recorded_by_name
    FROM payments pay
    LEFT JOIN projects p ON p.id = pay.project_id
    LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN users u ON u.id = pay.recorded_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY pay.paid_on DESC NULLS LAST, pay.id DESC
  `, params);

  // Filter by the project's payment status, if requested.
  if (status && ['unpaid', 'partial', 'paid'].includes(status)) {
    const bal = await projectBalances();
    const ok = new Set(bal.filter((b) => b.payment_status === status).map((b) => b.id));
    rows = rows.filter((r) => ok.has(r.project_id));
  }
  res.json(rows);
}));

// Record a payment.
app.post('/api/payments', auth, wrap(async (req, res) => {
  const { project_id, amount, method, reference, file_url, paid_on } = req.body;
  const amt = Number(amount);
  if (!project_id) return res.status(400).json({ error: 'Project is required' });
  if (!amt || amt <= 0) return res.status(400).json({ error: 'A positive amount is required' });
  const project = await get('SELECT id, status FROM projects WHERE id = ?', [project_id]);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  if (['inquiry', 'quotation'].includes(project.status)) {
    return res.status(400).json({ error: 'This order must be Confirmed before payments can be recorded.' });
  }
  const fileLink = (file_url || '').trim();
  if (fileLink && !isGoogleDriveLink(fileLink)) {
    return res.status(400).json({ error: 'The payment file link must be a Google Drive link (drive.google.com or docs.google.com).' });
  }
  const today = new Date().toISOString().slice(0, 10);
  const inserted = await run(`
    INSERT INTO payments (project_id, amount, method, reference, file_url, paid_on, recorded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [project_id, amt, method || 'cash', reference || null, fileLink || null, paid_on || today, req.user.id]);
  res.status(201).json({ id: inserted.rows[0].id });
}));

// Delete a payment (admin/finance — correction).
// Edit a payment (admin/finance) — amount, method, reference, file link, date.
app.put('/api/payments/:id', auth, wrap(async (req, res) => {
  if (!(isAdminRole(req.user.role) || req.user.role === 'finance')) return res.status(403).json({ error: 'Only admin or finance can edit payments' });
  const existing = await get('SELECT * FROM payments WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Payment not found' });
  const { amount, method, reference, file_url, paid_on } = req.body;
  const amt = amount === undefined ? Number(existing.amount) : Number(amount);
  if (!amt || amt <= 0) return res.status(400).json({ error: 'A positive amount is required' });
  const fileUrl = file_url === undefined ? existing.file_url : (String(file_url || '').trim() || null);
  if (fileUrl && !isGoogleDriveLink(fileUrl)) {
    return res.status(400).json({ error: 'The payment file link must be a Google Drive link (drive.google.com or docs.google.com).' });
  }
  const ref = reference === undefined ? existing.reference : (String(reference || '').trim() || null);
  await run(
    'UPDATE payments SET amount=?, method=?, reference=?, file_url=?, paid_on=? WHERE id=?',
    [amt, method || existing.method, ref, fileUrl, paid_on || existing.paid_on, req.params.id]
  );
  res.json({ ok: true });
}));

app.delete('/api/payments/:id', auth, wrap(async (req, res) => {
  if (!(isAdminRole(req.user.role) || req.user.role === 'finance')) return res.status(403).json({ error: 'Only admin or finance can delete payments' });
  await run('DELETE FROM payments WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// EXPENSES — categorized business spending + finance summary/reporting
// ---------------------------------------------------------------------------
// Only admin/finance may add, edit or delete expenses.
function finGuard(req, res, next) {
  if (!(isAdminRole(req.user?.role) || req.user?.role === 'finance')) return res.status(403).json({ error: 'Only admin or finance can manage expenses' });
  next();
}

// Default expense categories (mirrors the frontend). Custom ones added in the
// form are persisted in app_settings so they show up next time.
const EXPENSE_DEFAULT_CATEGORIES = [
  'Fabric & Materials', 'Labor & Wages', 'Utilities', 'Rent', 'Equipment & Machine',
  'Delivery & Transport', 'Supplies', 'Marketing', 'Taxes & Fees', 'Miscellaneous',
];
async function readCustomCategories() {
  const row = await get("SELECT value FROM app_settings WHERE key='expense_categories'");
  try { return row ? JSON.parse(row.value) : []; } catch { return []; }
}
async function readHiddenCategories() {
  const row = await get("SELECT value FROM app_settings WHERE key='expense_categories_hidden'");
  try { return row ? JSON.parse(row.value) : []; } catch { return []; }
}
// Merged list: defaults, then saved custom, then any category already in use,
// minus any categories an admin has hidden/deleted.
async function listExpenseCategories() {
  const custom = await readCustomCategories();
  const hidden = await readHiddenCategories();
  const used = (await query('SELECT DISTINCT category FROM expenses WHERE category IS NOT NULL')).map((r) => r.category);
  const hiddenLc = new Set(hidden.map((h) => h.toLowerCase()));
  const seen = new Set();
  const out = [];
  for (const c of [...EXPENSE_DEFAULT_CATEGORIES, ...custom, ...used]) {
    const name = (c || '').trim();
    if (name && !hiddenLc.has(name.toLowerCase()) && !seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}
// Remember a newly-used category so it appears in the dropdown next time.
async function rememberCategory(name) {
  name = String(name || '').trim();
  if (!name || EXPENSE_DEFAULT_CATEGORIES.includes(name)) return;
  const custom = await readCustomCategories();
  if (custom.includes(name)) return;
  custom.push(name);
  const val = JSON.stringify(custom);
  const row = await get("SELECT value FROM app_settings WHERE key='expense_categories'");
  if (row) await run("UPDATE app_settings SET value=? WHERE key='expense_categories'", [val]);
  else await run("INSERT INTO app_settings (key, value) VALUES ('expense_categories', ?)", [val]);
}

// Category list for the expense form.
app.get('/api/expenses/categories', auth, wrap(async (req, res) => {
  res.json(await listExpenseCategories());
}));

// Add a custom category up-front (also happens automatically on save).
app.post('/api/expenses/categories', auth, finGuard, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Category name is required' });
  await rememberCategory(name);
  res.status(201).json({ ok: true, categories: await listExpenseCategories() });
}));

// Rename an expense category (admin/finance) — updates all expenses that use it.
app.put('/api/expenses/categories', auth, finGuard, wrap(async (req, res) => {
  const oldName = String(req.body?.old || '').trim();
  const newName = String(req.body?.new || '').trim();
  if (!oldName || !newName) return res.status(400).json({ error: 'Both old and new category names are required' });
  await run('UPDATE expenses SET category = ? WHERE category = ?', [newName, oldName]);
  let custom = (await readCustomCategories()).filter((c) => c.toLowerCase() !== oldName.toLowerCase());
  if (!EXPENSE_DEFAULT_CATEGORIES.includes(newName) && !custom.some((c) => c.toLowerCase() === newName.toLowerCase())) custom.push(newName);
  await writeSetting('expense_categories', JSON.stringify(custom));
  if (EXPENSE_DEFAULT_CATEGORIES.includes(oldName)) {
    const hid = await readHiddenCategories();
    if (!hid.includes(oldName)) { hid.push(oldName); await writeSetting('expense_categories_hidden', JSON.stringify(hid)); }
  }
  res.json({ ok: true, categories: await listExpenseCategories() });
}));

// Delete an expense category (admin/finance) — blocked while still in use.
app.delete('/api/expenses/categories', auth, finGuard, wrap(async (req, res) => {
  const name = String(req.body?.name || req.query?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Category name is required' });
  const { n } = await get('SELECT COUNT(*)::int AS n FROM expenses WHERE category = ?', [name]);
  if (n > 0) return res.status(409).json({ error: `Cannot delete: ${n} expense${n !== 1 ? 's' : ''} use "${name}". Rename it or reassign those first.` });
  const custom = (await readCustomCategories()).filter((c) => c.toLowerCase() !== name.toLowerCase());
  await writeSetting('expense_categories', JSON.stringify(custom));
  if (EXPENSE_DEFAULT_CATEGORIES.includes(name)) {
    const hid = await readHiddenCategories();
    if (!hid.includes(name)) { hid.push(name); await writeSetting('expense_categories_hidden', JSON.stringify(hid)); }
  }
  res.json({ ok: true, categories: await listExpenseCategories() });
}));

// Staff names for the "Staff assigned" field — free-text names (not limited to
// app user accounts). Merges saved user names, custom names, and names in use.
async function readCustomStaff() {
  const row = await get("SELECT value FROM app_settings WHERE key='expense_staff'");
  try { return row ? JSON.parse(row.value) : []; } catch { return []; }
}
async function listExpenseStaff() {
  const [users, custom, used] = await Promise.all([
    query('SELECT name FROM users'),
    readCustomStaff(),
    query("SELECT DISTINCT staff_name FROM expenses WHERE staff_name IS NOT NULL AND staff_name <> ''"),
  ]);
  const seen = new Set();
  const out = [];
  for (const c of [...users.map((u) => u.name), ...custom, ...used.map((r) => r.staff_name)]) {
    const name = (c || '').trim();
    if (name && !seen.has(name.toLowerCase())) { seen.add(name.toLowerCase()); out.push(name); }
  }
  return out.sort((a, b) => a.localeCompare(b));
}
async function rememberStaff(name) {
  name = String(name || '').trim();
  if (!name) return;
  const existing = await listExpenseStaff();
  if (existing.some((n) => n.toLowerCase() === name.toLowerCase())) return;
  const custom = await readCustomStaff();
  custom.push(name);
  const val = JSON.stringify(custom);
  const row = await get("SELECT value FROM app_settings WHERE key='expense_staff'");
  if (row) await run("UPDATE app_settings SET value=? WHERE key='expense_staff'", [val]);
  else await run("INSERT INTO app_settings (key, value) VALUES ('expense_staff', ?)", [val]);
}

// Staff name list for the expense form.
app.get('/api/expenses/staff', auth, wrap(async (req, res) => {
  res.json(await listExpenseStaff());
}));

// Add a staff name up-front (also happens automatically on save).
app.post('/api/expenses/staff', auth, finGuard, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Staff name is required' });
  await rememberStaff(name);
  res.status(201).json({ ok: true, staff: await listExpenseStaff() });
}));

// Summary: totals, by-category, monthly trend, and net vs. collected income.
app.get('/api/expenses/summary', auth, wrap(async (req, res) => {
  const ym = new Date().toISOString().slice(0, 7); // YYYY-MM
  const [tot, month, byCat, byMonth] = await Promise.all([
    get('SELECT COALESCE(SUM(amount),0)::float AS total, COUNT(*)::int AS count FROM expenses'),
    get("SELECT COALESCE(SUM(amount),0)::float AS total FROM expenses WHERE to_char(spent_on,'YYYY-MM') = ?", [ym]),
    query('SELECT category, SUM(amount)::float AS total, COUNT(*)::int AS count FROM expenses GROUP BY category ORDER BY total DESC'),
    query("SELECT to_char(spent_on,'YYYY-MM') AS month, SUM(amount)::float AS total FROM expenses WHERE spent_on IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 6"),
  ]);
  // Income = payments collected (so finance can see net cash flow).
  const inc = await get('SELECT COALESCE(SUM(amount),0)::float AS total FROM payments');
  res.json({
    total: tot.total,
    count: tot.count,
    thisMonth: month.total,
    income: inc.total,
    byCategory: byCat,
    byMonth: byMonth.reverse(),
  });
}));

// List expenses (filters: from, to, category, method, project_id, staff_id).
app.get('/api/expenses', auth, wrap(async (req, res) => {
  const { from, to, category, method, project_id, staff } = req.query;
  const where = [];
  const params = [];
  if (from) { where.push('e.spent_on >= ?'); params.push(from); }
  if (to) { where.push('e.spent_on <= ?'); params.push(to); }
  if (category) { where.push('e.category = ?'); params.push(category); }
  if (method) { where.push('e.method = ?'); params.push(method); }
  if (project_id) { where.push('e.project_id = ?'); params.push(project_id); }
  if (staff) { where.push('COALESCE(e.staff_name, s.name) = ?'); params.push(staff); }
  const rows = await query(`
    SELECT e.id, e.category, e.description, e.amount::float AS amount, e.vendor, e.method,
           e.file_url, e.spent_on, e.created_at, e.project_id, p.job_order_number, p.project_name,
           COALESCE(e.staff_name, s.name) AS staff_name,
           u.name AS recorded_by_name
    FROM expenses e
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN users s ON s.id = e.staff_id
    LEFT JOIN users u ON u.id = e.recorded_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY e.spent_on DESC NULLS LAST, e.id DESC
  `, params);
  res.json(rows);
}));

// Record an expense.
app.post('/api/expenses', auth, finGuard, wrap(async (req, res) => {
  const { category, description, amount, vendor, method, project_id, staff_name, file_url, spent_on } = req.body;
  const cat = String(category || '').trim();
  const staff = String(staff_name || '').trim() || null;
  const fileUrl = String(file_url || '').trim() || null;
  const amt = Number(amount);
  if (!cat) return res.status(400).json({ error: 'Category is required' });
  if (!amt || amt <= 0) return res.status(400).json({ error: 'A positive amount is required' });
  const today = new Date().toISOString().slice(0, 10);
  const inserted = await run(`
    INSERT INTO expenses (category, description, amount, vendor, method, project_id, staff_name, file_url, spent_on, recorded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [cat, description || null, amt, vendor || null, method || 'cash', project_id || null, staff, fileUrl, spent_on || today, req.user.id]);
  await rememberCategory(cat);
  if (staff) await rememberStaff(staff);
  res.status(201).json({ id: inserted.rows[0].id });
}));

// Edit an expense.
app.put('/api/expenses/:id', auth, finGuard, wrap(async (req, res) => {
  const { category, description, amount, vendor, method, project_id, staff_name, file_url, spent_on } = req.body;
  const cat = String(category || '').trim();
  const staff = String(staff_name || '').trim() || null;
  const fileUrl = String(file_url || '').trim() || null;
  const amt = Number(amount);
  if (!cat) return res.status(400).json({ error: 'Category is required' });
  if (!amt || amt <= 0) return res.status(400).json({ error: 'A positive amount is required' });
  await run(`
    UPDATE expenses SET category=?, description=?, amount=?, vendor=?, method=?, project_id=?, staff_name=?, staff_id=NULL, file_url=?, spent_on=?
    WHERE id=?
  `, [cat, description || null, amt, vendor || null, method || 'cash', project_id || null, staff, fileUrl, spent_on || null, req.params.id]);
  await rememberCategory(cat);
  if (staff) await rememberStaff(staff);
  res.json({ ok: true });
}));

// Delete an expense.
app.delete('/api/expenses/:id', auth, finGuard, wrap(async (req, res) => {
  await run('DELETE FROM expenses WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// INVENTORY — items + IN/OUT stock transactions (per item, per size)
// ---------------------------------------------------------------------------
function invManage(req, res, next) {
  if (!(isAdminRole(req.user.role) || req.user.role === 'purchasing')) return res.status(403).json({ error: 'Only admin or purchasing can manage inventory' });
  next();
}

app.get('/api/inventory/items', auth, wrap(async (req, res) => {
  res.json(await query('SELECT * FROM inventory_items ORDER BY category, name'));
}));

// Items whose total stock is at/below their low-stock threshold (for dashboards).
app.get('/api/inventory/low-stock', auth, wrap(async (req, res) => {
  const items = await query('SELECT * FROM inventory_items ORDER BY category, name');
  const stockRows = await query(`
    SELECT item_id, SUM(CASE WHEN type = 'in' THEN qty ELSE -qty END)::int AS total
    FROM inventory_txns GROUP BY item_id
  `);
  const totalById = {};
  stockRows.forEach((r) => { totalById[r.item_id] = r.total; });
  const low = items
    .map((it) => ({ ...it, total: totalById[it.id] || 0 }))
    .filter((it) => it.total <= (it.low_stock_threshold ?? 0))
    .sort((a, b) => a.total - b.total);
  res.json({ count: low.length, outOfStock: low.filter((i) => i.total <= 0).length, items: low });
}));

// A sellable item (finished good / uniform) carries an SRP; the SRP is only
// kept when the item is marked sellable.
function invSrpSellable(body, fallback = {}) {
  const sellable = 'sellable' in body ? !!body.sellable : !!fallback.sellable;
  const srpRaw = 'srp' in body ? body.srp : fallback.srp;
  const srp = sellable && srpRaw !== '' && srpRaw != null ? Number(srpRaw) : null;
  return { sellable, srp };
}

// Manual Cost of Good per unit (null when blank).
function invCost(body, fallback = {}) {
  const raw = 'cost' in body ? body.cost : fallback.cost;
  return raw !== '' && raw != null ? Number(raw) : null;
}

app.post('/api/inventory/items', auth, invManage, wrap(async (req, res) => {
  const { name, category, tracks_size, unit, low_stock_threshold } = req.body;
  if (!name || !category) return res.status(400).json({ error: 'Name and category are required' });
  const { sellable, srp } = invSrpSellable(req.body);
  const cost = invCost(req.body);
  const image_url = (req.body.image_url || '').trim() || null;
  const product_line = (req.body.product_line || '').trim() || null;
  const warehouse_location = (req.body.warehouse_location || '').trim() || null;
  const r = await run(`
    INSERT INTO inventory_items (name, category, tracks_size, unit, low_stock_threshold, srp, sellable, cost, image_url, product_line, warehouse_location)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
  `, [name.trim(), category, !!tracks_size, unit || 'pcs', Number(low_stock_threshold) || 10, srp, sellable, cost, image_url, product_line, warehouse_location]);
  res.status(201).json(r.rows[0]);
}));

app.put('/api/inventory/items/:id', auth, invManage, wrap(async (req, res) => {
  const existing = await get('SELECT * FROM inventory_items WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Item not found' });
  const m = { ...existing };
  for (const f of ['name', 'category', 'tracks_size', 'unit', 'low_stock_threshold']) if (f in req.body) m[f] = req.body[f];
  const { sellable, srp } = invSrpSellable(req.body, existing);
  const cost = invCost(req.body, existing);
  const image_url = 'image_url' in req.body ? ((req.body.image_url || '').trim() || null) : existing.image_url;
  const product_line = 'product_line' in req.body ? ((req.body.product_line || '').trim() || null) : existing.product_line;
  const warehouse_location = 'warehouse_location' in req.body ? ((req.body.warehouse_location || '').trim() || null) : existing.warehouse_location;
  await run('UPDATE inventory_items SET name=?, category=?, tracks_size=?, unit=?, low_stock_threshold=?, srp=?, sellable=?, cost=?, image_url=?, product_line=?, warehouse_location=? WHERE id=?',
    [m.name, m.category, !!m.tracks_size, m.unit || 'pcs', Number(m.low_stock_threshold) || 10, srp, sellable, cost, image_url, product_line, warehouse_location, req.params.id]);
  res.json(await get('SELECT * FROM inventory_items WHERE id = ?', [req.params.id]));
}));

app.delete('/api/inventory/items/:id', auth, invManage, wrap(async (req, res) => {
  await run('DELETE FROM inventory_txns WHERE item_id = ?', [req.params.id]);
  await run('DELETE FROM inventory_items WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// Current stock per item per size (+ totals & low-stock flag).
app.get('/api/inventory/summary', auth, wrap(async (req, res) => {
  const items = await query('SELECT * FROM inventory_items ORDER BY category, name');
  const stockRows = await query(`
    SELECT item_id, COALESCE(size, '') AS size,
           SUM(CASE WHEN type = 'in' THEN qty ELSE -qty END)::int AS stock
    FROM inventory_txns GROUP BY item_id, COALESCE(size, '')
  `);
  const byItem = {};
  stockRows.forEach((r) => { (byItem[r.item_id] = byItem[r.item_id] || {})[r.size] = r.stock; });
  const out = items.map((it) => {
    const sizes = byItem[it.id] || {};
    const total = Object.values(sizes).reduce((a, b) => a + b, 0);
    return { ...it, sizes, total };
  });
  res.json(out);
}));

// Stock valuation + cost/retail summary (weighted-average costing).
//  - cost value   = on-hand x weighted-average purchase cost
//  - retail value = on-hand x SRP   (sellable finished goods only)
app.get('/api/inventory/valuation', auth, wrap(async (req, res) => {
  const items = await query('SELECT * FROM inventory_items ORDER BY category, name');
  const onHandRows = await query(`
    SELECT item_id, SUM(CASE WHEN type = 'in' THEN qty ELSE -qty END)::int AS on_hand
    FROM inventory_txns GROUP BY item_id
  `);
  // Weighted-average cost per item from costed purchases (IN with a unit_cost).
  const costRows = await query(`
    SELECT item_id, SUM(qty * unit_cost)::float AS cost_sum, SUM(qty)::int AS in_qty
    FROM inventory_txns WHERE type = 'in' AND unit_cost IS NOT NULL GROUP BY item_id
  `);
  const onHand = {}; onHandRows.forEach((r) => { onHand[r.item_id] = r.on_hand; });
  const wac = {}; costRows.forEach((r) => { wac[r.item_id] = r.in_qty > 0 ? r.cost_sum / r.in_qty : 0; });

  const rows = items.map((it) => {
    const qty = Math.max(0, onHand[it.id] || 0);
    // Prefer weighted-average cost from costed purchases; fall back to the
    // item's manually-entered Cost of Good (COG) when none exists yet.
    const manualCost = it.cost != null ? Number(it.cost) : 0;
    const avgCost = wac[it.id] || manualCost;
    const costValue = +(qty * avgCost).toFixed(2);
    const srp = it.srp != null ? Number(it.srp) : null;
    const retailValue = it.sellable && srp != null ? +(qty * srp).toFixed(2) : null;
    return {
      id: it.id, name: it.name, category: it.category, unit: it.unit,
      sellable: it.sellable, on_hand: qty, avg_cost: +avgCost.toFixed(2),
      cost_value: costValue, srp, retail_value: retailValue,
      margin: retailValue != null ? +(retailValue - costValue).toFixed(2) : null,
    };
  });

  // Totals by category + overall.
  const byCategory = {};
  let totalCost = 0, uniformsRetail = 0, uniformsCost = 0;
  rows.forEach((r) => {
    const c = (byCategory[r.category] = byCategory[r.category] || { category: r.category, cost_value: 0, items: 0, on_hand: 0 });
    c.cost_value += r.cost_value; c.items += 1; c.on_hand += r.on_hand;
    totalCost += r.cost_value;
    if (r.retail_value != null) { uniformsRetail += r.retail_value; uniformsCost += r.cost_value; }
  });
  res.json({
    items: rows,
    byCategory: Object.values(byCategory).map((c) => ({ ...c, cost_value: +c.cost_value.toFixed(2) })).sort((a, b) => b.cost_value - a.cost_value),
    totals: {
      cost_value: +totalCost.toFixed(2),
      uniforms_retail_value: +uniformsRetail.toFixed(2),
      uniforms_cost_value: +uniformsCost.toFixed(2),
      uniforms_margin: +(uniformsRetail - uniformsCost).toFixed(2),
    },
  });
}));

// Transaction history (filters: from, to, item_id, type, category).
app.get('/api/inventory/txns', auth, wrap(async (req, res) => {
  const { from, to, item_id, type, category } = req.query;
  const where = [];
  const params = [];
  if (from) { where.push('t.txn_date >= ?'); params.push(from); }
  if (to) { where.push('t.txn_date <= ?'); params.push(to); }
  if (item_id) { where.push('t.item_id = ?'); params.push(item_id); }
  if (type) { where.push('t.type = ?'); params.push(type); }
  if (category) { where.push('i.category = ?'); params.push(category); }
  const rows = await query(`
    SELECT t.id, t.size, t.qty, t.type, t.supplier, t.notes, t.reason, t.txn_date, t.created_at,
           i.name AS item_name, i.category, i.unit,
           p.job_order_number, u.name AS recorded_by_name
    FROM inventory_txns t
    LEFT JOIN inventory_items i ON i.id = t.item_id
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN users u ON u.id = t.recorded_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY t.txn_date DESC NULLS LAST, t.id DESC
  `, params);
  res.json(rows);
}));

// Log a stock movement.
app.post('/api/inventory/txns', auth, wrap(async (req, res) => {
  const { item_id, size, qty, type, supplier, project_id, notes, txn_date } = req.body;
  const q = Number(qty);
  if (!item_id || !q || q <= 0) return res.status(400).json({ error: 'Item and a positive quantity are required' });
  if (!['in', 'out'].includes(type)) return res.status(400).json({ error: 'Type must be in or out' });
  const item = await get('SELECT * FROM inventory_items WHERE id = ?', [item_id]);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  // Unit cost is only meaningful on a purchase (IN); it feeds weighted-average costing.
  const unitCost = type === 'in' && req.body.unit_cost !== '' && req.body.unit_cost != null ? Number(req.body.unit_cost) : null;
  const today = new Date().toISOString().slice(0, 10);
  const r = await run(`
    INSERT INTO inventory_txns (item_id, size, qty, type, supplier, project_id, notes, txn_date, recorded_by, unit_cost)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [item_id, item.tracks_size ? (size || null) : null, q, type, supplier || null, project_id || null, notes || null, txn_date || today, req.user.id, unitCost]);
  res.status(201).json({ id: r.rows[0].id });
}));

app.delete('/api/inventory/txns/:id', auth, invManage, wrap(async (req, res) => {
  await run('DELETE FROM inventory_txns WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// Adjust stock to an actual counted quantity. The caller sends the counted
// amount; the server computes the difference against current on-hand and writes
// one correcting IN/OUT tagged with a reason (keeps the ledger + audit trail
// intact). Adjustment INs carry no unit cost, so weighted-average cost is
// unaffected — an adjustment corrects quantity, not cost.
app.post('/api/inventory/adjust', auth, wrap(async (req, res) => {
  const { item_id, reason, notes, txn_date } = req.body;
  const counted = Number(req.body.counted_qty);
  if (!item_id) return res.status(400).json({ error: 'Select an item' });
  if (!Number.isFinite(counted) || counted < 0) return res.status(400).json({ error: 'Counted quantity must be zero or more' });
  if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A reason is required' });
  const item = await get('SELECT * FROM inventory_items WHERE id = ?', [item_id]);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const size = item.tracks_size ? (req.body.size || null) : null;
  if (item.tracks_size && !size) return res.status(400).json({ error: 'Select a size' });

  const cur = await get(`
    SELECT COALESCE(SUM(CASE WHEN type = 'in' THEN qty ELSE -qty END), 0)::int AS stock
    FROM inventory_txns WHERE item_id = ? AND COALESCE(size, '') = ?
  `, [item_id, size || '']);
  const current = cur.stock;
  const delta = Math.round(counted) - current;
  if (delta === 0) return res.json({ ok: true, delta: 0, current, counted: Math.round(counted) });

  const type = delta > 0 ? 'in' : 'out';
  const qty = Math.abs(delta);
  const today = new Date().toISOString().slice(0, 10);
  const r = await run(`
    INSERT INTO inventory_txns (item_id, size, qty, type, notes, reason, txn_date, recorded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [item_id, size, qty, type, notes || null, String(reason).trim(), txn_date || today, req.user.id]);
  res.status(201).json({ ok: true, id: r.rows[0].id, delta, type, qty, current, counted: Math.round(counted) });
}));

// Bulk-import inventory items from parsed CSV rows. Items are matched by
// name+category (updated) or created. An optional `stock` column adjusts the
// current stock to that level via a correcting transaction.
app.post('/api/inventory/import', auth, invManage, wrap(async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows) return res.status(400).json({ error: 'Expected { rows: [...] }' });
  const pick = (r, ...keys) => { for (const k of keys) { if (r[k] != null && String(r[k]).trim() !== '') return String(r[k]).trim(); } return ''; };
  const truthy = (v) => ['1', 'true', 'yes', 'y', 't'].includes(String(v).toLowerCase());
  const today = new Date().toISOString().slice(0, 10);

  let created = 0, updated = 0, stockAdjusted = 0; const skipped = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const line = idx + 2;
    try {
      const name = pick(r, 'name', 'item', 'item_name');
      if (!name) { skipped.push({ line, reason: 'Missing item name' }); continue; }
      const category = pick(r, 'category') || 'Uncategorized';
      const unit = pick(r, 'unit', 'uom') || 'pcs';
      const tracks_size = r.tracks_size != null ? truthy(r.tracks_size) : false;
      const threshold = Number(pick(r, 'low_stock_threshold', 'low stock threshold', 'threshold')) || 10;

      let item = await get('SELECT * FROM inventory_items WHERE LOWER(name) = LOWER(?) AND LOWER(category) = LOWER(?) LIMIT 1', [name, category]);
      if (item) {
        await run('UPDATE inventory_items SET unit=?, tracks_size=?, low_stock_threshold=? WHERE id=?', [unit, tracks_size, threshold, item.id]);
        updated += 1;
      } else {
        item = (await run('INSERT INTO inventory_items (name, category, tracks_size, unit, low_stock_threshold) VALUES (?, ?, ?, ?, ?) RETURNING *', [name, category, tracks_size, unit, threshold])).rows[0];
        created += 1;
      }

      // Optional stock level → adjust to target via a correcting txn.
      const stockRaw = pick(r, 'stock', 'quantity', 'qty', 'on_hand');
      if (stockRaw !== '') {
        const target = Number(stockRaw);
        if (!Number.isNaN(target)) {
          const size = item.tracks_size ? (pick(r, 'size') || null) : null;
          const cur = await get(`SELECT COALESCE(SUM(CASE WHEN type='in' THEN qty ELSE -qty END),0)::int AS s FROM inventory_txns WHERE item_id=? AND COALESCE(size,'')=COALESCE(?,'')`, [item.id, size]);
          const delta = target - (cur?.s || 0);
          if (delta !== 0) {
            await run('INSERT INTO inventory_txns (item_id, size, qty, type, notes, txn_date, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
              [item.id, size, Math.abs(delta), delta > 0 ? 'in' : 'out', 'CSV import adjustment', today, req.user.id]);
            stockAdjusted += 1;
          }
        }
      }
    } catch (e) { skipped.push({ line, reason: e.message }); }
  }
  req._activityLogged = true;
  await logActivity(req.user.id, 'Inventory imported (CSV)', `${created} created, ${updated} updated, ${stockAdjusted} stock adj, ${skipped.length} skipped`);
  res.json({ created, updated, stockAdjusted, skipped });
}));

// ---------------------------------------------------------------------------
// INVENTORY FORMS — Request (issue OUT) / Return (bring IN), approval-gated.
// Stock moves only on approval. Create/edit = admin or purchasing (invManage);
// approve / reject / delete = admin only.
// ---------------------------------------------------------------------------
const formNumber = (f) => `${f.form_type === 'return' ? 'RET' : 'REQ'}-${String(f.id).padStart(4, '0')}`;

async function loadForm(id) {
  const f = await get(`
    SELECT f.*, c.name AS created_by_name, a.name AS approved_by_name
    FROM inventory_forms f
    LEFT JOIN users c ON c.id = f.created_by
    LEFT JOIN users a ON a.id = f.approved_by
    WHERE f.id = ?`, [id]);
  if (!f) return null;
  const items = await query(`
    SELECT fi.*, it.name AS item_name, it.category, it.unit, it.tracks_size
    FROM inventory_form_items fi
    LEFT JOIN inventory_items it ON it.id = fi.item_id
    WHERE fi.form_id = ? ORDER BY fi.id`, [id]);
  return { ...f, form_number: formNumber(f), items };
}

// A form whose department is POS or Reseller also moves the POS/Reseller
// (store) sales stock on approval.
function isFloorDept(committee) {
  const d = (committee || '').trim().toLowerCase();
  return d === 'pos' || d === 'reseller';
}
// Map inventory-form lines to store-stock targets (keyed v<id>/p<id>), via each
// store product's `inventory_item_id` link and size→variant match.
// Returns { map, errors }; errors are human-readable (block approval when any).
async function resolveStoreTargets(items) {
  const map = {}; const errors = [];
  for (const it of items) {
    const label = `${it.item_name || 'item'}${it.size ? ` (size ${it.size})` : ''}`;
    const prods = await query('SELECT id, name FROM store_products WHERE inventory_item_id = ?', [it.item_id]);
    if (prods.length === 0) { errors.push(`${label}: no POS/Reseller product is linked to this inventory item`); continue; }
    if (prods.length > 1) { errors.push(`${label}: ${prods.length} store products link to it — link exactly one`); continue; }
    const prod = prods[0];
    const variants = await query('SELECT id, name FROM store_product_variants WHERE product_id = ?', [prod.id]);
    if (variants.length) {
      const want = canonSize(it.size);
      const v = want ? variants.find((x) => canonSize(x.name) === want) : null;
      if (!v) { errors.push(`${label}: "${prod.name}" has no variant matching this size`); continue; }
      map[`v${v.id}`] = (map[`v${v.id}`] || 0) + it.qty;
    } else {
      map[`p${prod.id}`] = (map[`p${prod.id}`] || 0) + it.qty;
    }
  }
  return { map, errors };
}

// List (newest first) with filters: type, status.
app.get('/api/inventory/forms', auth, wrap(async (req, res) => {
  const { type, status } = req.query;
  const where = [];
  const params = [];
  if (type) { where.push('f.form_type = ?'); params.push(type); }
  if (status) { where.push('f.status = ?'); params.push(status); }
  const rows = await query(`
    SELECT f.*, c.name AS created_by_name, a.name AS approved_by_name,
           (SELECT COUNT(*)::int FROM inventory_form_items fi WHERE fi.form_id = f.id) AS item_count,
           (SELECT COALESCE(SUM(fi.qty),0)::int FROM inventory_form_items fi WHERE fi.form_id = f.id) AS qty_total
    FROM inventory_forms f
    LEFT JOIN users c ON c.id = f.created_by
    LEFT JOIN users a ON a.id = f.approved_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY f.created_at DESC, f.id DESC`, params);
  res.json(rows.map((f) => ({ ...f, form_number: formNumber(f) })));
}));

app.get('/api/inventory/forms/:id', auth, wrap(async (req, res) => {
  const f = await loadForm(req.params.id);
  if (!f) return res.status(404).json({ error: 'Form not found' });
  res.json(f);
}));

// Clean + validate incoming line items against inventory.
async function cleanFormItems(items) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const item_id = Number(it.item_id);
    const qty = Math.round(Number(it.qty));
    if (!item_id || !qty || qty <= 0) continue;
    const inv = await get('SELECT id, name, tracks_size FROM inventory_items WHERE id = ?', [item_id]);
    if (!inv) throw new Error('One of the items no longer exists.');
    const size = inv.tracks_size ? canonSize(it.size) || (it.size || '').toString().trim() : null;
    if (inv.tracks_size && !size) throw new Error(`Select a size for ${inv.name}.`);
    out.push({ item_id, size, qty, notes: (it.notes || '').toString().trim() || null });
  }
  return out;
}

app.post('/api/inventory/forms', auth, invManage, wrap(async (req, res) => {
  const b = req.body || {};
  const form_type = b.form_type === 'return' ? 'return' : 'request';
  let items;
  try { items = await cleanFormItems(b.items); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!items.length) return res.status(400).json({ error: 'Add at least one item.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `INSERT INTO inventory_forms (form_type, status, committee, requested_by, purpose, notes, form_date, created_by)
       VALUES ($1,'pending',$2,$3,$4,$5,COALESCE($6, CURRENT_DATE),$7) RETURNING id`,
      [form_type, (b.committee || '').trim() || null, (b.requested_by || '').trim() || null, (b.purpose || '').trim() || null, (b.notes || '').trim() || null, b.form_date || null, req.user.id]
    );
    const id = r.rows[0].id;
    for (const it of items) {
      await client.query('INSERT INTO inventory_form_items (form_id, item_id, size, qty, notes) VALUES ($1,$2,$3,$4,$5)',
        [id, it.item_id, it.size, it.qty, it.notes]);
    }
    await client.query('COMMIT');
    res.status(201).json(await loadForm(id));
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}));

// Edit — only while still pending.
app.put('/api/inventory/forms/:id', auth, invManage, wrap(async (req, res) => {
  const f = await get('SELECT * FROM inventory_forms WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Form not found' });
  if (f.status !== 'pending') return res.status(409).json({ error: 'Only pending forms can be edited.' });
  const b = req.body || {};
  let items;
  try { items = await cleanFormItems(b.items); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!items.length) return res.status(400).json({ error: 'Add at least one item.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE inventory_forms SET committee=$1, requested_by=$2, purpose=$3, notes=$4, form_date=COALESCE($5, form_date) WHERE id=$6`,
      [(b.committee || '').trim() || null, (b.requested_by || '').trim() || null, (b.purpose || '').trim() || null, (b.notes || '').trim() || null, b.form_date || null, f.id]
    );
    await client.query('DELETE FROM inventory_form_items WHERE form_id = $1', [f.id]);
    for (const it of items) {
      await client.query('INSERT INTO inventory_form_items (form_id, item_id, size, qty, notes) VALUES ($1,$2,$3,$4,$5)',
        [f.id, it.item_id, it.size, it.qty, it.notes]);
    }
    await client.query('COMMIT');
    res.json(await loadForm(f.id));
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}));

// Approve — moves stock (request → OUT, return → IN). Admin only.
app.post('/api/inventory/forms/:id/approve', auth, admin, wrap(async (req, res) => {
  const f = await loadForm(req.params.id);
  if (!f) return res.status(404).json({ error: 'Form not found' });
  if (f.status !== 'pending') return res.status(409).json({ error: `This form is already ${f.status}.` });
  if (!f.items.length) return res.status(400).json({ error: 'This form has no items.' });
  const isRequest = f.form_type === 'request';
  // Requests can't issue more than is on hand (per item + size).
  if (isRequest) {
    const stockByItem = await uniformStockByItem();
    const need = {};
    f.items.forEach((it) => { const k = `${it.item_id}|${it.size || ''}`; need[k] = (need[k] || 0) + it.qty; });
    for (const [k, q] of Object.entries(need)) {
      const [itemId, sz] = k.split('|');
      const onHand = stockByItem[itemId]?.sizes?.[sz] || 0;
      if (q > onHand) {
        const nm = f.items.find((x) => String(x.item_id) === itemId)?.item_name || 'item';
        return res.status(409).json({ error: `Not enough stock for ${nm}${sz ? ` (size ${sz})` : ''} — only ${onHand} on hand.` });
      }
    }
  }
  // POS/Reseller department → also move the store sales stock. Request adds to
  // the floor (+), return pulls it back (−). Block if any line can't be mapped.
  const toFloor = isFloorDept(f.committee);
  let floorMap = null;
  if (toFloor) {
    const { map, errors } = await resolveStoreTargets(f.items);
    if (errors.length) return res.status(409).json({ error: `Can't route to ${f.committee.trim()} stock:\n• ${errors.join('\n• ')}` });
    floorMap = map;
  }
  const note = (req.body?.decided_note || '').toString().trim() || null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE inventory_forms SET status=$1, approved_by=$2, approved_at=now(), decided_note=$3 WHERE id=$4',
      ['approved', req.user.id, note, f.id]);
    await writeStockTxns(client,
      f.items.map((it) => ({ inventory_item_id: it.item_id, size: it.size, qty: it.qty })),
      isRequest ? 'out' : 'in', `${isRequest ? 'Request' : 'Return'} ${f.form_number}`, req.user.id);
    if (floorMap) await applyStoreStock(client, floorMap, isRequest ? +1 : -1, channelOf(f.committee));
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  req._activityLogged = true;
  await logActivity(req.user.id, `Inventory ${isRequest ? 'request' : 'return'} approved`, `${f.form_number} · ${f.items.length} line(s)${toFloor ? ` · → ${f.committee.trim()} stock` : ''}`);
  res.json(await loadForm(f.id));
}));

// Reject — only from pending, no stock movement. Admin only.
app.post('/api/inventory/forms/:id/reject', auth, admin, wrap(async (req, res) => {
  const f = await get('SELECT * FROM inventory_forms WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Form not found' });
  if (f.status !== 'pending') return res.status(409).json({ error: `This form is already ${f.status}.` });
  const note = (req.body?.decided_note || '').toString().trim() || null;
  await run('UPDATE inventory_forms SET status=?, approved_by=?, approved_at=now(), decided_note=? WHERE id=?',
    ['rejected', req.user.id, note, f.id]);
  res.json(await loadForm(f.id));
}));

// Delete — reverses stock if the form was approved. Admin only.
app.delete('/api/inventory/forms/:id', auth, admin, wrap(async (req, res) => {
  const f = await loadForm(req.params.id);
  if (!f) return res.status(404).json({ error: 'Form not found' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (f.status === 'approved') {
      // Reverse the movement: request put stock OUT → add back IN, and vice-versa.
      const isRequest = f.form_type === 'request';
      await writeStockTxns(client,
        f.items.map((it) => ({ inventory_item_id: it.item_id, size: it.size, qty: it.qty })),
        isRequest ? 'in' : 'out', `Reversal — deleted ${f.form_number}`, req.user.id);
      // Undo any POS/Reseller stock this form had moved (best-effort on delete).
      if (isFloorDept(f.committee)) {
        const { map } = await resolveStoreTargets(f.items);
        await applyStoreStock(client, map, isRequest ? -1 : +1, channelOf(f.committee));
      }
    }
    await client.query('DELETE FROM inventory_form_items WHERE form_id = $1', [f.id]);
    await client.query('DELETE FROM inventory_forms WHERE id = $1', [f.id]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// STORE — products + per-store pricing across multiple stores (admin-managed)
// ---------------------------------------------------------------------------
// Stores -------------------------------------------------------------------
app.get('/api/stores', auth, wrap(async (req, res) => {
  res.json(await query('SELECT * FROM stores ORDER BY name'));
}));
app.post('/api/stores', auth, admin, wrap(async (req, res) => {
  const { name, location, is_active } = req.body;
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Store name is required' });
  const r = await run('INSERT INTO stores (name, location, is_active) VALUES (?, ?, ?) RETURNING id',
    [name.trim(), location || null, is_active === false ? false : true]);
  res.status(201).json({ id: r.rows[0].id });
}));
app.put('/api/stores/:id', auth, admin, wrap(async (req, res) => {
  const { name, location, is_active } = req.body;
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Store name is required' });
  await run('UPDATE stores SET name=?, location=?, is_active=? WHERE id=?',
    [name.trim(), location || null, is_active === false ? false : true, req.params.id]);
  res.json({ ok: true });
}));
app.delete('/api/stores/:id', auth, admin, wrap(async (req, res) => {
  await run('DELETE FROM store_prices WHERE store_id = ?', [req.params.id]);
  await run('DELETE FROM stores WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// Products (each returned with a prices map { store_id: price } + variants) --
// ===========================================================================
// Finished-good (uniform) selling — shared pricing + per-size stock across
// POS, Reseller, and the public Online form. A store product linked to a
// sellable inventory item is priced at that item's SRP and draws on its live
// stock (per size when the item tracks sizes). One shared pool, so a sale in
// any channel reduces availability everywhere.
// ===========================================================================
const SIZE_LIST = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];

// Normalize a free-text size / variant name to a canonical inventory size
// token so POS size variants (SMALL, 2XL, …) map onto inventory per-size stock.
const SIZE_ALIASES = {
  XS: 'XS', 'EXTRA SMALL': 'XS', XSMALL: 'XS',
  S: 'S', SMALL: 'S', SM: 'S',
  M: 'M', MEDIUM: 'M', MED: 'M',
  L: 'L', LARGE: 'L', LG: 'L',
  XL: 'XL', 'EXTRA LARGE': 'XL', '1XL': 'XL',
  XXL: 'XXL', '2XL': 'XXL', '2X': 'XXL', XXLARGE: 'XXL',
  '3XL': '3XL', '3X': '3XL', XXXL: '3XL',
  '4XL': '4XL', '4X': '4XL',
  '5XL': '5XL', '5X': '5XL',
};
function canonSize(name) {
  if (!name) return '';
  const k = String(name).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return SIZE_ALIASES[k] || SIZE_ALIASES[k.replace(/\s+/g, '')] || k;
}
// All inventory items referenced by store products (not just "sellable"),
// keyed by id — so a linked product tracks stock without needing an SRP.
async function inventoryItemsById() {
  const rows = await query('SELECT id, name, tracks_size, image_url FROM inventory_items');
  const by = {};
  rows.forEach((r) => { by[r.id] = r; });
  return by;
}
// Live stock descriptor for a store product linked to an inventory item.
// Keeps the product's own (variant/store) pricing; only availability comes
// from inventory. { total, tracks_size, by_size }.
function stockDescriptor(item, stockByItem, pendingByItem) {
  if (!item) return null;
  const d = { inventory_item_id: item.id, item_name: item.name, tracks_size: !!item.tracks_size, image_url: item.image_url || null };
  if (item.tracks_size) {
    const by = {};
    SIZE_LIST.forEach((s) => { by[s] = availFor(stockByItem, pendingByItem, item.id, s); });
    d.by_size = by;
    d.total = Object.values(by).reduce((a, b) => a + b, 0);
  } else {
    d.total = availFor(stockByItem, pendingByItem, item.id, '');
  }
  return d;
}

// On-hand per inventory item split by size: { [id]: { total, sizes: {size:qty} } }.
async function uniformStockByItem() {
  const rows = await query(`
    SELECT item_id, COALESCE(size,'') AS size,
           SUM(CASE WHEN type='in' THEN qty ELSE -qty END)::int AS qty
    FROM inventory_txns GROUP BY item_id, COALESCE(size,'')
  `);
  const by = {};
  rows.forEach((r) => { const m = by[r.item_id] = by[r.item_id] || { total: 0, sizes: {} }; m.sizes[r.size] = r.qty; m.total += r.qty; });
  return by;
}
// Quantities held by pending public orders, per item + size.
async function uniformPendingByItem() {
  const rows = await query(`
    SELECT i.inventory_item_id AS item_id, COALESCE(i.size,'') AS size, COALESCE(SUM(i.quantity),0)::int AS qty
    FROM public_order_items i JOIN public_orders o ON o.id = i.order_id
    WHERE o.status='pending' AND i.inventory_item_id IS NOT NULL
    GROUP BY i.inventory_item_id, COALESCE(i.size,'')
  `);
  const by = {};
  rows.forEach((r) => { (by[r.item_id] = by[r.item_id] || {})[r.size] = r.qty; });
  return by;
}
async function sellableItemsById() {
  const rows = await query('SELECT id, name, tracks_size, srp::float AS srp FROM inventory_items WHERE sellable = true');
  const by = {};
  rows.forEach((r) => { by[r.id] = r; });
  return by;
}
// Available to sell for an item+size = on-hand − pending online holds.
function availFor(stockByItem, pendingByItem, itemId, size) {
  const s = size || '';
  const onHand = stockByItem[itemId]?.sizes?.[s] || 0;
  const pending = pendingByItem[itemId]?.[s] || 0;
  return Math.max(0, onHand - pending);
}
// Build the `uniform` descriptor attached to a store product linked to a
// sellable item: SRP price, per-size (or total) availability.
function uniformDescriptor(item, stockByItem, pendingByItem) {
  if (!item) return null;
  const d = { inventory_item_id: item.id, tracks_size: !!item.tracks_size, srp: item.srp != null ? Number(item.srp) : null };
  if (item.tracks_size) {
    const sizes = {};
    SIZE_LIST.forEach((s) => { const a = availFor(stockByItem, pendingByItem, item.id, s); if (a > 0) sizes[s] = a; });
    d.stock_by_size = sizes;
    d.stock = Object.values(sizes).reduce((a, b) => a + b, 0);
  } else {
    d.stock = availFor(stockByItem, pendingByItem, item.id, '');
  }
  return d;
}
// Deduct / restore stock by writing OUT / IN transactions.
async function writeStockTxns(client, moves, type, note, userId) {
  for (const m of moves) {
    if (!m.inventory_item_id || !m.qty) continue;
    await client.query(
      `INSERT INTO inventory_txns (item_id, size, qty, type, notes, txn_date, recorded_by)
       VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,$6)`,
      [m.inventory_item_id, m.size || null, m.qty, type, note, userId || null]
    );
  }
}

// ---- Manual POS/Reseller stock (self-contained, not the Inventory module) ----
// A line draws on its variant's stock when it has one, else the product's stock.
// Keys are "v<variantId>" / "p<productId>". Counts may go negative (no block).
function storeStockSet(items, active = true) {
  const m = {};
  if (!active) return m;
  for (const it of items || []) {
    const qty = Math.round(Number(it.qty ?? it.quantity) || 0);
    if (!qty) continue;
    const key = it.variant_id ? `v${it.variant_id}` : (it.product_id ? `p${it.product_id}` : null);
    if (!key) continue;
    m[key] = (m[key] || 0) + qty;
  }
  return m;
}
// Which physical column a channel maps to (whitelist — safe to interpolate).
const STOCK_COL = { pos: 'pos_stock', reseller: 'reseller_stock' };
// 'pos' | 'reseller' | null for an inventory-form department string.
function channelOf(committee) {
  const d = (committee || '').trim().toLowerCase();
  return d === 'pos' ? 'pos' : d === 'reseller' ? 'reseller' : null;
}
// Apply a store-stock map to ONE channel's column: sign -1 deducts (a sale),
// +1 restores (a reversal). Counts may go negative (no block).
async function applyStoreStock(client, map, sign, channel) {
  const col = STOCK_COL[channel];
  if (!col) return;
  for (const [key, qty] of Object.entries(map || {})) {
    if (!qty) continue;
    const delta = sign * qty;
    if (key[0] === 'v') await client.query(`UPDATE store_product_variants SET ${col} = COALESCE(${col},0) + $1 WHERE id = $2`, [delta, Number(key.slice(1))]);
    else await client.query(`UPDATE store_products SET ${col} = COALESCE(${col},0) + $1 WHERE id = $2`, [delta, Number(key.slice(1))]);
  }
}
// Net change old→new: { dec } to deduct more, { inc } to give back.
function diffStoreStock(oldM, newM) {
  const keys = new Set([...Object.keys(oldM || {}), ...Object.keys(newM || {})]);
  const dec = {}, inc = {};
  for (const k of keys) {
    const d = (newM[k] || 0) - (oldM[k] || 0);
    if (d > 0) dec[k] = d; else if (d < 0) inc[k] = -d;
  }
  return { dec, inc };
}

app.get('/api/store/products', auth, wrap(async (req, res) => {
  const products = await query('SELECT * FROM store_products ORDER BY name');
  const priceRows = await query('SELECT product_id, store_id, price::float AS price FROM store_prices');
  const variantRows = await query('SELECT id, product_id, name, sku, price::float AS price, COALESCE(pos_stock,0)::int AS pos_stock, COALESCE(reseller_stock,0)::int AS reseller_stock FROM store_product_variants ORDER BY id');
  const byProduct = {};
  priceRows.forEach((r) => { (byProduct[r.product_id] = byProduct[r.product_id] || {})[r.store_id] = r.price; });
  const variantsByProduct = {};
  variantRows.forEach((v) => { (variantsByProduct[v.product_id] = variantsByProduct[v.product_id] || []).push(v); });
  const invItems = await inventoryItemsById();
  res.json(products.map((p) => {
    const linked = p.inventory_item_id ? invItems[p.inventory_item_id] : null;
    return {
      ...p,
      pos_on_hand: Number(p.pos_stock) || 0,            // product-level POS stock (no variants)
      reseller_on_hand: Number(p.reseller_stock) || 0,  // product-level Reseller stock (no variants)
      on_hand: Number(p.pos_stock) || 0,                // legacy alias → POS
      prices: byProduct[p.id] || {},
      variants: variantsByProduct[p.id] || [],
      // Display-only link (name + photo) to an inventory item; carries no stock.
      inv_link: linked ? { inventory_item_id: linked.id, item_name: linked.name, image_url: linked.image_url || null } : null,
    };
  }));
}));

async function savePrices(productId, prices) {
  if (!prices || typeof prices !== 'object') return;
  for (const [storeId, val] of Object.entries(prices)) {
    const sid = Number(storeId);
    if (!sid) continue;
    if (val === '' || val === null || val === undefined) {
      await run('DELETE FROM store_prices WHERE product_id=? AND store_id=?', [productId, sid]);
    } else {
      await run(`
        INSERT INTO store_prices (product_id, store_id, price) VALUES (?, ?, ?)
        ON CONFLICT (product_id, store_id) DO UPDATE SET price = EXCLUDED.price
      `, [productId, sid, Number(val)]);
    }
  }
}

// Reconcile a product's variants against the submitted list (update / insert /
// delete). Existing rows are kept by id so past sales keep their reference.
async function saveVariants(productId, variants) {
  if (!Array.isArray(variants)) return;
  const clean = variants.filter((v) => String(v.name || '').trim());
  const keepIds = clean.filter((v) => v.id).map((v) => Number(v.id));
  const existing = (await query('SELECT id FROM store_product_variants WHERE product_id = ?', [productId])).map((r) => r.id);
  for (const id of existing) {
    if (!keepIds.includes(id)) await run('DELETE FROM store_product_variants WHERE id = ?', [id]);
  }
  for (const v of clean) {
    const price = v.price === '' || v.price === null || v.price === undefined ? null : Number(v.price);
    // NOTE: stock is NOT written here — per-channel stock (pos_stock/reseller_stock)
    // is managed only in the Stocks tabs, so editing a product never clobbers it.
    if (v.id) {
      await run('UPDATE store_product_variants SET name=?, sku=?, price=? WHERE id=? AND product_id=?',
        [v.name.trim(), v.sku || null, price, Number(v.id), productId]);
    } else {
      await run('INSERT INTO store_product_variants (product_id, name, sku, price) VALUES (?, ?, ?, ?)',
        [productId, v.name.trim(), v.sku || null, price]);
    }
  }
}

// Normalize the public-order fields: a product can only be published to the
// public form if it is linked to an inventory item (its live stock source).
function publicFields(body) {
  const inventory_item_id = body.inventory_item_id ? Number(body.inventory_item_id) : null;
  const public_orderable = !!body.public_orderable;
  if (public_orderable && !inventory_item_id) {
    const err = new Error('Link an inventory item to track stock before showing this on the public order form.');
    err.status = 400;
    throw err;
  }
  return { inventory_item_id, public_orderable };
}

app.post('/api/store/products', auth, admin, wrap(async (req, res) => {
  const { sku, name, category, description, uom, status, prices, variants } = req.body;
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Item name is required' });
  let pub;
  try { pub = publicFields(req.body); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  const r = await run(`
    INSERT INTO store_products (sku, name, category, description, uom, status, inventory_item_id, public_orderable)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `, [sku || null, name.trim(), category || null, description || null, uom || 'pcs', status === 'inactive' ? 'inactive' : 'active', pub.inventory_item_id, pub.public_orderable]);
  await savePrices(r.rows[0].id, prices);
  await saveVariants(r.rows[0].id, variants);
  res.status(201).json({ id: r.rows[0].id });
}));

app.put('/api/store/products/:id', auth, admin, wrap(async (req, res) => {
  const { sku, name, category, description, uom, status, prices, variants } = req.body;
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Item name is required' });
  let pub;
  try { pub = publicFields(req.body); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  await run(`
    UPDATE store_products SET sku=?, name=?, category=?, description=?, uom=?, status=?, inventory_item_id=?, public_orderable=? WHERE id=?
  `, [sku || null, name.trim(), category || null, description || null, uom || 'pcs', status === 'inactive' ? 'inactive' : 'active', pub.inventory_item_id, pub.public_orderable, req.params.id]);
  await savePrices(req.params.id, prices);
  await saveVariants(req.params.id, variants);
  res.json({ ok: true });
}));

app.delete('/api/store/products/:id', auth, admin, wrap(async (req, res) => {
  await run('DELETE FROM store_prices WHERE product_id = ?', [req.params.id]);
  await run('DELETE FROM store_products WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// Set the absolute on-hand for one product/variant in one channel (pos|reseller).
// Used by the Stocks tabs. Admins always; otherwise the user must have the
// matching module tab (store → POS, resellers → Reseller).
app.post('/api/store/stock', auth, wrap(async (req, res) => {
  const channel = req.body.channel === 'reseller' ? 'reseller' : req.body.channel === 'pos' ? 'pos' : null;
  if (!channel) return res.status(400).json({ error: 'channel must be pos or reseller' });
  if (!isAdminRole(req.user.role)) {
    const perms = await getPermissions();
    const tabs = perms[req.user.role] || [];
    const ok = channel === 'pos' ? tabs.includes('store') : tabs.includes('resellers');
    if (!ok) return res.status(403).json({ error: 'You cannot edit this stock' });
  }
  const value = Math.round(Number(req.body.value));
  if (!Number.isFinite(value)) return res.status(400).json({ error: 'A whole-number quantity is required' });
  const col = STOCK_COL[channel];
  const variantId = req.body.variant_id ? Number(req.body.variant_id) : null;
  const productId = req.body.product_id ? Number(req.body.product_id) : null;
  if (variantId) {
    const r = await run(`UPDATE store_product_variants SET ${col} = ? WHERE id = ?`, [value, variantId]);
    if (!r.rowCount) return res.status(404).json({ error: 'Variant not found' });
  } else if (productId) {
    const r = await run(`UPDATE store_products SET ${col} = ? WHERE id = ?`, [value, productId]);
    if (!r.rowCount) return res.status(404).json({ error: 'Product not found' });
  } else {
    return res.status(400).json({ error: 'product_id or variant_id is required' });
  }
  res.json({ ok: true });
}));

// Store product categories (free-text on products) — list / rename / delete.
app.get('/api/store/categories', auth, wrap(async (req, res) => {
  const rows = await query("SELECT DISTINCT category FROM store_products WHERE category IS NOT NULL AND category <> '' ORDER BY category");
  res.json(rows.map((r) => r.category));
}));
app.put('/api/store/categories', auth, admin, wrap(async (req, res) => {
  const oldName = String(req.body?.old || '').trim();
  const newName = String(req.body?.new || '').trim();
  if (!oldName || !newName) return res.status(400).json({ error: 'Both old and new category names are required' });
  await run('UPDATE store_products SET category = ? WHERE category = ?', [newName, oldName]);
  res.json({ ok: true });
}));
app.delete('/api/store/categories', auth, admin, wrap(async (req, res) => {
  const name = String(req.body?.name || req.query?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Category name is required' });
  await run('UPDATE store_products SET category = NULL WHERE category = ?', [name]);
  res.json({ ok: true });
}));

// POS sales -----------------------------------------------------------------
// Record a sale (any signed-in user can ring a sale). Totals are computed
// server-side from the line items so they can't be tampered with.
app.post('/api/store/sales', auth, wrap(async (req, res) => {
  const { store_id, customer_name, payment_method, items } = req.body;
  const orderDiscount = Math.max(0, Number(req.body.order_discount) || 0);
  const discountNote = (req.body.discount_note || '').toString().trim() || null;
  if (!store_id) return res.status(400).json({ error: 'Select a store first' });
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Add at least one product' });

  // Build line items with a snapshot of product/variant name/sku. Prices are
  // resolved server-side. NOTE: POS sales no longer touch inventory stock —
  // the inventory link is used only to show the inventory item's name.
  const invItems = await inventoryItemsById(); // display name only
  const lines = [];
  let subtotal = 0, discountTotal = 0;
  for (const it of items) {
    const qty = Number(it.qty);
    const disc = Math.max(0, Number(it.discount) || 0);
    if (!it.product_id || !qty || qty <= 0) continue;
    const prod = await get('SELECT name, sku, inventory_item_id FROM store_products WHERE id = ?', [it.product_id]);
    const linked = prod?.inventory_item_id ? invItems[prod.inventory_item_id] : null;
    let variant = null;
    if (it.variant_id) variant = await get('SELECT id, name, sku, price::float AS price FROM store_product_variants WHERE id = ? AND product_id = ?', [it.variant_id, it.product_id]);
    let price = variant && variant.price != null ? variant.price : null;
    if (price == null) {
      const sp = await get('SELECT price::float AS price FROM store_prices WHERE product_id = ? AND store_id = ?', [it.product_id, store_id]);
      price = sp ? sp.price : (Number(it.unit_price) || 0);
    }
    const variantId = variant?.id || null;
    const baseName = linked?.name || prod?.name || ''; // show inventory item's name when linked
    const name = variant ? `${baseName} — ${variant.name}` : baseName;
    const sku = variant?.sku || prod?.sku || null;
    const lineTotal = Math.max(0, qty * price - disc);
    subtotal += qty * price;
    discountTotal += disc;
    lines.push({ product_id: it.product_id, variant_id: variantId, inventory_item_id: null, size: null, name, sku, qty, unit_price: price, discount: disc, line_total: lineTotal });
  }
  if (lines.length === 0) return res.status(400).json({ error: 'Add at least one valid product line' });
  discountTotal += orderDiscount; // line discounts + order-level discount
  const total = Math.max(0, subtotal - discountTotal);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const saleRes = await client.query(
      `INSERT INTO store_sales (store_id, customer_name, subtotal, discount, order_discount, discount_note, total, payment_method, sold_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [store_id, customer_name || null, subtotal, discountTotal, orderDiscount, discountNote, total, payment_method || 'cash', req.user.id]
    );
    const saleId = saleRes.rows[0].id;
    for (const l of lines) {
      await client.query(
        `INSERT INTO store_sale_items (sale_id, product_id, variant_id, name, sku, qty, unit_price, discount, line_total, size, inventory_item_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [saleId, l.product_id, l.variant_id, l.name, l.sku, l.qty, l.unit_price, l.discount, l.line_total, l.size, l.inventory_item_id]
      );
    }
    // Draw down POS stock (may go negative — no block).
    await applyStoreStock(client, storeStockSet(lines), -1, 'pos');
    await client.query('COMMIT');
    res.status(201).json({ id: saleId, subtotal, discount: discountTotal, total });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// List sales (filters: from, to, store_id).
app.get('/api/store/sales', auth, wrap(async (req, res) => {
  const { from, to, store_id } = req.query;
  const where = [];
  const params = [];
  if (from) { where.push('sa.sold_at::date >= ?'); params.push(from); }
  if (to) { where.push('sa.sold_at::date <= ?'); params.push(to); }
  if (store_id) { where.push('sa.store_id = ?'); params.push(store_id); }
  const rows = await query(`
    SELECT sa.id, sa.customer_name, sa.subtotal::float AS subtotal, sa.discount::float AS discount,
           sa.order_discount::float AS order_discount, sa.discount_note,
           sa.total::float AS total, sa.payment_method, sa.sold_at, sa.store_id,
           st.name AS store_name, u.name AS sold_by_name,
           (SELECT COUNT(*)::int FROM store_sale_items si WHERE si.sale_id = sa.id) AS item_count
    FROM store_sales sa
    LEFT JOIN stores st ON st.id = sa.store_id
    LEFT JOIN users u ON u.id = sa.sold_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY sa.sold_at DESC, sa.id DESC
  `, params);
  res.json(rows);
}));

// Sales summary for the POS dashboard + sales report sync.
// NOTE: must be declared before '/:id' so 'summary' isn't matched as an id.
app.get('/api/store/sales/summary', auth, wrap(async (req, res) => {
  const ymd = new Date().toISOString().slice(0, 10);
  const ym = ymd.slice(0, 7);
  const [tot, today, month, byStore, byDay] = await Promise.all([
    get('SELECT COALESCE(SUM(total),0)::float AS total, COUNT(*)::int AS count FROM store_sales'),
    get("SELECT COALESCE(SUM(total),0)::float AS total, COUNT(*)::int AS count FROM store_sales WHERE sold_at::date = ?", [ymd]),
    get("SELECT COALESCE(SUM(total),0)::float AS total FROM store_sales WHERE to_char(sold_at,'YYYY-MM') = ?", [ym]),
    query('SELECT st.name AS store, COALESCE(SUM(sa.total),0)::float AS total, COUNT(*)::int AS count FROM store_sales sa LEFT JOIN stores st ON st.id = sa.store_id GROUP BY st.name ORDER BY total DESC'),
    query("SELECT sold_at::date AS day, SUM(total)::float AS total FROM store_sales GROUP BY 1 ORDER BY 1 DESC LIMIT 7"),
  ]);
  res.json({
    total: tot.total, count: tot.count,
    today: today.total, todayCount: today.count,
    thisMonth: month.total,
    byStore, byDay: byDay.reverse(),
  });
}));

// One sale + its line items (receipt).
app.get('/api/store/sales/:id', auth, wrap(async (req, res) => {
  const sale = await get(`
    SELECT sa.*, st.name AS store_name, u.name AS sold_by_name
    FROM store_sales sa LEFT JOIN stores st ON st.id = sa.store_id LEFT JOIN users u ON u.id = sa.sold_by
    WHERE sa.id = ?
  `, [req.params.id]);
  if (!sale) return res.status(404).json({ error: 'Sale not found' });
  sale.items = await query('SELECT *, qty::float AS qty, unit_price::float AS unit_price, discount::float AS discount, line_total::float AS line_total FROM store_sale_items WHERE sale_id = ? ORDER BY id', [req.params.id]);
  res.json(sale);
}));

// Edit a sale (admin only) — customer, payment method, order-level discount + note.
// Line items are unchanged; totals are recomputed server-side.
app.put('/api/store/sales/:id', auth, admin, wrap(async (req, res) => {
  const sale = await get('SELECT * FROM store_sales WHERE id = ?', [req.params.id]);
  if (!sale) return res.status(404).json({ error: 'Sale not found' });
  const { customer_name, payment_method } = req.body;
  const orderDiscount = Math.max(0, Number(req.body.order_discount) || 0);
  const discountNote = (req.body.discount_note || '').toString().trim() || null;
  const lineDisc = await get('SELECT COALESCE(SUM(discount),0)::float AS d FROM store_sale_items WHERE sale_id = ?', [req.params.id]);
  const subtotal = Number(sale.subtotal) || 0;
  const discountTotal = (lineDisc.d || 0) + orderDiscount;
  const total = Math.max(0, subtotal - discountTotal);
  await run(`
    UPDATE store_sales SET customer_name=?, payment_method=?, order_discount=?, discount_note=?, discount=?, total=?
    WHERE id=?
  `, [customer_name || null, payment_method || sale.payment_method, orderDiscount, discountNote, discountTotal, total, req.params.id]);
  req._activityLogged = true;
  await logActivity(req.user.id, 'POS sale edited', `Sale #${req.params.id} — total ${total}`);
  res.json({ ok: true, total });
}));

// Delete a sale (admin only). Cascades to its line items.
app.delete('/api/store/sales/:id', auth, admin, wrap(async (req, res) => {
  const sale = await get('SELECT id, total FROM store_sales WHERE id = ?', [req.params.id]);
  if (!sale) return res.status(404).json({ error: 'Sale not found' });
  // Give the sold stock back to each product/variant, then delete the sale.
  const stockLines = await query('SELECT product_id, variant_id, qty FROM store_sale_items WHERE sale_id = ?', [req.params.id]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM store_sale_items WHERE sale_id = $1', [req.params.id]);
    await client.query('DELETE FROM store_sales WHERE id = $1', [req.params.id]);
    await applyStoreStock(client, storeStockSet(stockLines), +1, 'pos');
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  req._activityLogged = true;
  await logActivity(req.user.id, 'POS sale deleted', `Sale #${req.params.id} — total ${sale.total}`);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// HR — Employee directory / 201 file.
// Holds salaries + government IDs, so the whole module is admin/superadmin/hr.
// ---------------------------------------------------------------------------
const EMPLOYEE_FIELDS = [
  'employee_code', 'first_name', 'middle_name', 'last_name', 'suffix', 'photo_url',
  'position', 'department', 'employment_type', 'date_hired', 'date_regularized', 'date_separated',
  'status', 'pay_type', 'rate', 'sss_no', 'philhealth_no', 'pagibig_no', 'tin',
  'birthdate', 'gender', 'civil_status', 'mobile', 'email', 'address', 'region', 'province', 'city', 'barangay',
  'emergency_name', 'emergency_relation', 'emergency_contact', 'notes',
];
const EMP_DATE_FIELDS = new Set(['date_hired', 'date_regularized', 'date_separated', 'birthdate']);

// Normalize an incoming employee body into the full column set (full-field upsert).
function cleanEmployee(body) {
  const out = {};
  for (const f of EMPLOYEE_FIELDS) {
    let v = (f in body) ? body[f] : null;
    if (f === 'rate') { out[f] = (v === '' || v == null) ? null : (Number.isFinite(Number(v)) ? Number(v) : null); continue; }
    if (EMP_DATE_FIELDS.has(f)) { out[f] = v || null; continue; }
    v = (v == null ? '' : String(v)).trim();
    out[f] = v || null;
  }
  out.status = ['active', 'inactive', 'separated'].includes(out.status) ? out.status : 'active';
  return out;
}
function employeeOut(e) {
  if (!e) return e;
  const mid = e.middle_name ? ` ${e.middle_name.trim()[0]}.` : '';
  const suf = e.suffix ? ` ${e.suffix}` : '';
  return {
    ...e,
    rate: e.rate == null ? null : Number(e.rate),
    full_name: `${e.first_name || ''}${mid} ${e.last_name || ''}${suf}`.replace(/\s+/g, ' ').trim(),
    list_name: `${e.last_name || ''}, ${e.first_name || ''}${mid}${suf}`.replace(/\s+/g, ' ').trim(),
  };
}

app.get('/api/employees', auth, hrAccess, wrap(async (req, res) => {
  const rows = await query('SELECT * FROM employees ORDER BY status <> \'active\', last_name, first_name');
  res.json(rows.map(employeeOut));
}));

app.get('/api/employees/:id', auth, hrAccess, wrap(async (req, res) => {
  const e = await get('SELECT * FROM employees WHERE id = ?', [req.params.id]);
  if (!e) return res.status(404).json({ error: 'Employee not found' });
  res.json(employeeOut(e));
}));

app.post('/api/employees', auth, hrAccess, wrap(async (req, res) => {
  const e = cleanEmployee(req.body || {});
  if (!e.first_name || !e.last_name) return res.status(400).json({ error: 'First name and last name are required.' });
  const cols = EMPLOYEE_FIELDS;
  const qmarks = cols.map(() => '?').join(', ');
  const r = await run(
    `INSERT INTO employees (${cols.join(', ')}, created_by) VALUES (${qmarks}, ?) RETURNING *`,
    [...cols.map((c) => e[c]), req.user.id]
  );
  await logActivity(req.user.id, 'Employee added', `${e.first_name} ${e.last_name}`);
  res.status(201).json(employeeOut(r.rows[0]));
}));

app.put('/api/employees/:id', auth, hrAccess, wrap(async (req, res) => {
  const existing = await get('SELECT id FROM employees WHERE id = ?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Employee not found' });
  const e = cleanEmployee(req.body || {});
  if (!e.first_name || !e.last_name) return res.status(400).json({ error: 'First name and last name are required.' });
  const cols = EMPLOYEE_FIELDS;
  await run(
    `UPDATE employees SET ${cols.map((c) => `${c}=?`).join(', ')}, updated_at=now() WHERE id=?`,
    [...cols.map((c) => e[c]), req.params.id]
  );
  await logActivity(req.user.id, 'Employee updated', `${e.first_name} ${e.last_name}`);
  res.json(employeeOut(await get('SELECT * FROM employees WHERE id = ?', [req.params.id])));
}));

// Delete is destructive master-data removal → admin only. HR can set status=separated instead.
app.delete('/api/employees/:id', auth, admin, wrap(async (req, res) => {
  const e = await get('SELECT first_name, last_name FROM employees WHERE id = ?', [req.params.id]);
  if (!e) return res.status(404).json({ error: 'Employee not found' });
  await run('DELETE FROM employees WHERE id = ?', [req.params.id]);
  await logActivity(req.user.id, 'Employee deleted', `${e.first_name} ${e.last_name}`);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Full-database backup / restore / reset (admin only).
// Backup is a JSON snapshot of every table; restore replaces all data with a
// snapshot; reset clears operational data but keeps user accounts + settings.
// ---------------------------------------------------------------------------
// Tables in foreign-key dependency order (parents first). Insert in this order
// on restore; delete in reverse.
const BACKUP_TABLES = [
  'users', 'customers', 'categories', 'ph_areas', 'projects', 'project_items', 'project_comments',
  'project_logs', 'tasks', 'payments', 'expenses', 'inventory_items', 'inventory_txns',
  'stores', 'store_products', 'store_product_variants', 'store_prices', 'store_sales', 'store_sale_items',
  'employees', 'activity_log', 'app_settings',
];
// Tables whose id sequence must be re-synced after a restore.
const SERIAL_TABLES = [
  'users', 'customers', 'categories', 'ph_areas', 'projects', 'project_items', 'project_comments',
  'project_logs', 'tasks', 'payments', 'expenses', 'inventory_items', 'inventory_txns',
  'stores', 'store_products', 'store_product_variants', 'store_prices', 'store_sales', 'store_sale_items',
  'employees', 'activity_log',
];
// Operational data cleared by a reset (reverse dependency order). Users,
// app_settings and categories are intentionally preserved so login + role
// permissions keep working after a reset.
const RESET_TABLES = [
  'store_sale_items', 'store_sales', 'store_prices', 'store_product_variants', 'store_products', 'stores',
  'inventory_txns', 'inventory_items', 'expenses', 'payments', 'tasks', 'project_comments', 'project_logs', 'project_items', 'projects', 'customers',
];

// Download a full snapshot of the database.
app.get('/api/admin/backup', backupAuth, wrap(async (req, res) => {
  const tables = {};
  for (const t of BACKUP_TABLES) {
    tables[t] = await query(`SELECT * FROM ${t} ORDER BY ${t === 'app_settings' ? 'key' : 'id'}`);
  }
  const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
  const totalRecords = Object.values(counts).reduce((a, n) => a + n, 0);
  await logActivity(req.user.id, 'Database backup exported', `${totalRecords} records${req.user.id === null ? ' (automated)' : ''}`);
  res.json({ app: 'efs-garments', version: 1, exported_at: new Date().toISOString(), counts, tables });
}));

// Recent major-change activity (admin).
app.get('/api/admin/activity', auth, admin, wrap(async (req, res) => {
  const { search, user_id } = req.query;
  const where = [];
  const params = [];
  if (user_id) { where.push('a.user_id = ?'); params.push(user_id); }
  if (search) { const l = `%${String(search).trim()}%`; where.push('(a.action ILIKE ? OR a.details ILIKE ? OR u.name ILIKE ?)'); params.push(l, l, l); }
  res.json(await query(`
    SELECT a.id, a.action, a.details, a.created_at, u.name AS user_name, u.role AS user_role
    FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY a.id DESC LIMIT 500
  `, params));
}));

// Replace ALL data with the contents of a backup file.
app.post('/api/admin/restore', auth, admin, wrap(async (req, res) => {
  const backup = req.body;
  if (!backup || typeof backup !== 'object' || !backup.tables || typeof backup.tables !== 'object') {
    return res.status(400).json({ error: 'Invalid backup file (missing "tables").' });
  }
  const data = backup.tables;
  // Only accept tables we know about; ignore anything unexpected.
  const unknown = Object.keys(data).filter((t) => !BACKUP_TABLES.includes(t));
  if (unknown.length) return res.status(400).json({ error: `Unknown table(s) in backup: ${unknown.join(', ')}` });

  const client = await pool.connect();
  const counts = {};
  try {
    await client.query('BEGIN');
    // Clear everything (reverse dependency order).
    for (const t of [...BACKUP_TABLES].reverse()) await client.query(`DELETE FROM ${t}`);
    // Re-insert (dependency order).
    for (const t of BACKUP_TABLES) {
      const rows = Array.isArray(data[t]) ? data[t] : [];
      counts[t] = rows.length;
      for (const row of rows) {
        const cols = Object.keys(row);
        if (!cols.length) continue;
        const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
        await client.query(
          `INSERT INTO ${t} (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders})`,
          cols.map((c) => row[c])
        );
      }
    }
    // Re-sync id sequences so future inserts don't collide.
    for (const t of SERIAL_TABLES) {
      await client.query(
        `SELECT setval(pg_get_serial_sequence('${t}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${t}), 1))`
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Restore failed:', e);
    return res.status(500).json({ error: `Restore failed: ${e.message}` });
  } finally {
    client.release();
  }
  const totalRecords = Object.values(counts).reduce((a, n) => a + n, 0);
  req._activityLogged = true;
  await logActivity(req.user.id, 'Database restored from backup', `${totalRecords} records loaded`);
  res.json({ ok: true, restored: counts });
}));

// Wipe operational data to start fresh (keeps users + settings + categories).
app.post('/api/admin/reset', auth, admin, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const t of RESET_TABLES) await client.query(`DELETE FROM ${t}`);
    for (const t of RESET_TABLES) {
      await client.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), 1, false)`);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Reset failed:', e);
    return res.status(500).json({ error: `Reset failed: ${e.message}` });
  } finally {
    client.release();
  }
  req._activityLogged = true;
  await logActivity(req.user.id, 'Database reset', `Cleared: ${RESET_TABLES.join(', ')}`);
  res.json({ ok: true, cleared: RESET_TABLES });
}));

// ===========================================================================
// PUBLIC ONLINE ORDER FORM  —  no authentication.
// A login-free catalog of inventory-backed products + an order submission
// endpoint. Prices and stock are always computed server-side; the client's
// numbers are never trusted. Orders arrive as "pending" for staff review.
// ===========================================================================

// On-hand per inventory item (IN minus OUT), as a { itemId: qty } map.
async function inventoryOnHand() {
  const rows = await query(`
    SELECT item_id, SUM(CASE WHEN type = 'in' THEN qty ELSE -qty END)::int AS total
    FROM inventory_txns GROUP BY item_id
  `);
  const by = {};
  rows.forEach((r) => { by[r.item_id] = r.total; });
  return by;
}

// Quantities already tied up in pending public orders, per inventory item,
// so two buyers cannot both claim the last piece before staff confirm.
async function pendingReserved() {
  const rows = await query(`
    SELECT i.inventory_item_id AS item_id, COALESCE(SUM(i.quantity), 0)::int AS qty
    FROM public_order_items i
    JOIN public_orders o ON o.id = i.order_id
    WHERE o.status = 'pending' AND i.inventory_item_id IS NOT NULL
    GROUP BY i.inventory_item_id
  `);
  const by = {};
  rows.forEach((r) => { by[r.item_id] = r.qty; });
  return by;
}

// The public price for a product: prefer the "Online" store, else the highest set price.
function pickPublicPrice(pricesForProduct, onlineStoreId) {
  const m = pricesForProduct || {};
  if (onlineStoreId != null && m[onlineStoreId] != null) return Number(m[onlineStoreId]);
  const vals = Object.values(m).filter((x) => x != null).map(Number);
  return vals.length ? Math.max(...vals) : null;
}

async function buildPublicCatalog() {
  const products = await query(`
    SELECT p.id, p.name, p.category, p.description, p.uom, p.inventory_item_id
    FROM store_products p
    JOIN inventory_items ii ON ii.id = p.inventory_item_id
    WHERE p.public_orderable = true AND p.status = 'active'
    ORDER BY COALESCE(p.category, 'zzz'), p.name
  `);
  if (!products.length) return [];
  const online = await get("SELECT id FROM stores WHERE lower(name) = 'online' LIMIT 1");
  const onlineId = online ? online.id : null;
  const priceRows = await query('SELECT product_id, store_id, price::float AS price FROM store_prices');
  const pricesByProduct = {};
  priceRows.forEach((r) => { (pricesByProduct[r.product_id] = pricesByProduct[r.product_id] || {})[r.store_id] = r.price; });
  const variantRows = await query('SELECT id, product_id, name, price::float AS price FROM store_product_variants ORDER BY id');
  const variantsByProduct = {};
  variantRows.forEach((v) => { (variantsByProduct[v.product_id] = variantsByProduct[v.product_id] || []).push(v); });
  const sellable = await sellableItemsById();
  const stockByItem = await uniformStockByItem();
  const pendingByItem = await uniformPendingByItem();
  const totalAvail = (id) => {
    const oh = stockByItem[id]?.total || 0;
    const pend = Object.values(pendingByItem[id] || {}).reduce((a, b) => a + b, 0);
    return Math.max(0, oh - pend);
  };
  return products.map((p) => {
    const item = sellable[p.inventory_item_id];
    const base = { id: p.id, inventory_item_id: p.inventory_item_id, name: p.name, category: p.category || null, description: p.description || null, uom: p.uom };
    if (item) {
      // Sellable uniform → SRP price; per-size availability when size-tracked.
      const srp = item.srp != null ? Number(item.srp) : pickPublicPrice(pricesByProduct[p.id], onlineId);
      if (item.tracks_size) {
        const sizes = [];
        SIZE_LIST.forEach((s) => { const a = availFor(stockByItem, pendingByItem, item.id, s); if (a > 0) sizes.push({ size: s, available: a }); });
        return { ...base, price: srp, tracks_size: true, sizes, available: sizes.reduce((a, s) => a + s.available, 0), variants: [] };
      }
      return { ...base, price: srp, tracks_size: false, sizes: null, available: availFor(stockByItem, pendingByItem, item.id, ''), variants: [] };
    }
    // Linked but not marked sellable → legacy behaviour (online price, store variants).
    const price = pickPublicPrice(pricesByProduct[p.id], onlineId);
    return {
      ...base, price, tracks_size: false, sizes: null, available: totalAvail(p.inventory_item_id),
      variants: (variantsByProduct[p.id] || []).map((v) => ({ id: v.id, name: v.name, price: v.price != null ? Number(v.price) : price })),
    };
  });
}

app.get('/api/public/catalog', wrap(async (req, res) => {
  const products = await buildPublicCatalog();
  // Don't leak internal inventory ids to the public.
  res.json({ products: products.map(({ inventory_item_id, ...rest }) => rest) });
}));

// Simple per-IP throttle so the public endpoint can't be flooded.
const publicOrderHits = new Map(); // ip -> { count, first }
const PUB_WINDOW_MS = 10 * 60 * 1000;
const PUB_MAX = 10;
function publicOrderGuard(req, res, next) {
  const now = Date.now();
  let rec = publicOrderHits.get(req.ip);
  if (!rec || now - rec.first > PUB_WINDOW_MS) rec = { count: 0, first: now };
  rec.count += 1;
  publicOrderHits.set(req.ip, rec);
  if (rec.count > PUB_MAX) return res.status(429).json({ error: 'Too many orders from this connection. Please try again later.' });
  next();
}

app.post('/api/public/orders', publicOrderGuard, wrap(async (req, res) => {
  const { customer_name, contact, area, notes, items } = req.body || {};
  // Honeypot: real buyers never fill this hidden field.
  if (String(req.body?.website || '').trim()) return res.status(200).json({ ok: true, id: null });
  if (!String(customer_name || '').trim()) return res.status(400).json({ error: 'Please enter your name.' });
  if (!String(contact || '').trim()) return res.status(400).json({ error: 'Please enter a contact number.' });
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Your cart is empty.' });

  // Rebuild everything from the catalog — never trust client prices/stock.
  const catalog = await buildPublicCatalog();
  const byId = {};
  catalog.forEach((p) => { byId[p.id] = p; });

  const needKey = {};   // "itemId|size" -> qty requested
  const availKey = {};  // "itemId|size" -> available
  const lines = [];
  for (const raw of items) {
    const prod = byId[Number(raw.product_id)];
    const qty = Math.floor(Number(raw.quantity) || 0);
    if (!prod) return res.status(400).json({ error: 'One of the items is no longer available.' });
    if (qty <= 0) return res.status(400).json({ error: `Enter a quantity for ${prod.name}.` });
    let size = null, variantId = null, unit = prod.price, suffix = '';
    if (prod.tracks_size) {
      size = (raw.size || '').toString().trim();
      const so = (prod.sizes || []).find((s) => s.size === size);
      if (!size || !so) return res.status(400).json({ error: `Please choose an available size for ${prod.name}.` });
      availKey[`${prod.inventory_item_id}|${size}`] = so.available;
      suffix = ` — ${size}`;
    } else if (raw.variant_id && prod.variants && prod.variants.length) {
      const v = prod.variants.find((x) => x.id === Number(raw.variant_id));
      if (!v) return res.status(400).json({ error: `That option for ${prod.name} is no longer available.` });
      variantId = v.id; unit = v.price; suffix = ` — ${v.name}`;
      availKey[`${prod.inventory_item_id}|`] = prod.available;
    } else {
      availKey[`${prod.inventory_item_id}|`] = prod.available;
    }
    const k = `${prod.inventory_item_id}|${size || ''}`;
    needKey[k] = (needKey[k] || 0) + qty;
    lines.push({
      product_id: prod.id, variant_id: variantId, inventory_item_id: prod.inventory_item_id, size,
      description: `${prod.name}${suffix}`,
      quantity: qty, unit_price: unit != null ? unit : 0,
      line_total: +(qty * (unit != null ? unit : 0)).toFixed(2),
    });
  }
  // Stock check: requested per item+size must fit availability.
  for (const [k, need] of Object.entries(needKey)) {
    const avail = availKey[k];
    if (avail != null && need > avail) {
      const sz = k.split('|')[1];
      return res.status(409).json({ error: `Not enough stock${sz ? ` (size ${sz})` : ''} — only ${avail} available.` });
    }
  }
  const total = lines.reduce((a, l) => a + l.line_total, 0);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ord = await client.query(
      `INSERT INTO public_orders (customer_name, contact, area, notes, status, total_amount)
       VALUES ($1,$2,$3,$4,'pending',$5) RETURNING id`,
      [String(customer_name).trim(), String(contact).trim(), area ? String(area).trim() : null, notes ? String(notes).trim() : null, total]
    );
    const orderId = ord.rows[0].id;
    for (const l of lines) {
      await client.query(
        `INSERT INTO public_order_items (order_id, product_id, variant_id, inventory_item_id, size, description, quantity, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [orderId, l.product_id, l.variant_id, l.inventory_item_id, l.size, l.description, l.quantity, l.unit_price, l.line_total]
      );
    }
    await client.query('COMMIT');
    res.status(201).json({ ok: true, id: orderId });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// ---- Staff side: review inbox for public orders (admin only) --------------
app.get('/api/public-orders', auth, admin, wrap(async (req, res) => {
  const { status } = req.query;
  const where = status ? 'WHERE o.status = ?' : '';
  const params = status ? [status] : [];
  const rows = await query(`
    SELECT o.*, COALESCE(COUNT(i.id), 0)::int AS item_count, COALESCE(SUM(i.quantity), 0)::int AS pieces
    FROM public_orders o
    LEFT JOIN public_order_items i ON i.order_id = o.id
    ${where}
    GROUP BY o.id
    ORDER BY o.created_at DESC
  `, params);
  const pending = await get("SELECT COUNT(*)::int AS n FROM public_orders WHERE status = 'pending'");
  res.json({ orders: rows, pendingCount: pending.n });
}));

app.get('/api/public-orders/pending-count', auth, wrap(async (req, res) => {
  const row = await get("SELECT COUNT(*)::int AS n FROM public_orders WHERE status = 'pending'");
  res.json({ count: row.n });
}));

app.get('/api/public-orders/:id', auth, admin, wrap(async (req, res) => {
  const order = await get('SELECT * FROM public_orders WHERE id = ?', [req.params.id]);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  order.items = await query('SELECT * FROM public_order_items WHERE order_id = ? ORDER BY id', [req.params.id]);
  res.json(order);
}));

// Confirm a pending order: deduct stock by writing an inventory OUT txn per line.
app.post('/api/public-orders/:id/confirm', auth, admin, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ord = (await client.query("SELECT * FROM public_orders WHERE id = $1 FOR UPDATE", [req.params.id])).rows[0];
    if (!ord) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    if (ord.status !== 'pending') { await client.query('ROLLBACK'); return res.status(400).json({ error: `Order is already ${ord.status}.` }); }
    // Confirm only — marks the order confirmed. Stock is NOT deducted here;
    // inventory is managed separately.
    await client.query("UPDATE public_orders SET status = 'confirmed', confirmed_by = $1, confirmed_at = now() WHERE id = $2", [req.user.id || null, req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

app.post('/api/public-orders/:id/cancel', auth, admin, wrap(async (req, res) => {
  const ord = await get('SELECT * FROM public_orders WHERE id = ?', [req.params.id]);
  if (!ord) return res.status(404).json({ error: 'Order not found' });
  if (ord.status === 'confirmed') return res.status(400).json({ error: 'This order was already confirmed and stock was deducted.' });
  await run("UPDATE public_orders SET status = 'cancelled' WHERE id = ?", [req.params.id]);
  res.json({ ok: true });
}));

app.delete('/api/public-orders/:id', auth, admin, wrap(async (req, res) => {
  await run('DELETE FROM public_orders WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Serve built frontend (used when running locally; on Vercel the static
// files are served by the platform and only /api/* reaches this function).
// ---------------------------------------------------------------------------
const clientDist = path.join(__dirname, '..', 'client', 'dist');
app.use(express.static(clientDist));
app.get(/^(?!\/api).*/, (req, res) => {
  res.sendFile(path.join(clientDist, 'index.html'), (err) => {
    if (err) res.status(404).end();
  });
});

// JSON error handler.
app.use((err, req, res, next) => {
  console.error('API error:', err);
  res.status(500).json({ error: 'Server error' });
});

module.exports = app;
