-- EFS Garments — Postgres schema (Supabase)
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  pin TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  company TEXT,
  name TEXT NOT NULL,
  contact TEXT,
  messenger_name TEXT,
  source TEXT DEFAULT 'facebook',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  job_order_number TEXT UNIQUE NOT NULL,
  project_name TEXT,
  customer_id INTEGER REFERENCES customers(id),
  category TEXT NOT NULL,
  description TEXT,
  quantity INTEGER NOT NULL,
  unit_price NUMERIC(10,2),
  total_amount NUMERIC(10,2),
  target_date DATE NOT NULL,
  design_notes TEXT,
  remarks TEXT,
  design_file_url TEXT,
  status TEXT DEFAULT 'inquiry',
  priority TEXT DEFAULT 'normal',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_logs (
  id SERIAL PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id),
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by INTEGER REFERENCES users(id),
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id),
  assigned_to INTEGER REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT,
  due_date DATE,
  is_done INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Line items — lets one project/job order hold several products (variety).
CREATE TABLE IF NOT EXISTS project_items (
  id SERIAL PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  description TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price NUMERIC(10,2),
  line_total NUMERIC(10,2),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Migrations for existing databases.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS project_name TEXT;

-- Payments (multiple per project — partials / installments).
CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id),
  amount NUMERIC(10,2) NOT NULL,
  method TEXT DEFAULT 'cash',
  reference TEXT,
  file_url TEXT,
  paid_on DATE,
  recorded_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS file_url TEXT;

-- Inventory items + IN/OUT stock transactions (per item, per size).
CREATE TABLE IF NOT EXISTS inventory_items (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  tracks_size BOOLEAN DEFAULT false,
  unit TEXT DEFAULT 'pcs',
  low_stock_threshold INTEGER DEFAULT 10,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_txns (
  id SERIAL PRIMARY KEY,
  item_id INTEGER REFERENCES inventory_items(id),
  size TEXT,
  qty INTEGER NOT NULL,
  type TEXT NOT NULL,            -- 'in' | 'out'
  supplier TEXT,
  project_id INTEGER REFERENCES projects(id),
  notes TEXT,
  txn_date DATE,
  recorded_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Expenses (business spending — categorized for finance reporting).
CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  category TEXT NOT NULL,
  description TEXT,
  amount NUMERIC(10,2) NOT NULL,
  vendor TEXT,
  method TEXT DEFAULT 'cash',
  project_id INTEGER REFERENCES projects(id),
  staff_id INTEGER REFERENCES users(id),
  staff_name TEXT,
  file_url TEXT,
  spent_on DATE,
  recorded_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS staff_id INTEGER REFERENCES users(id);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS staff_name TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS file_url TEXT;

-- Store module — products + per-store pricing across multiple stores.
CREATE TABLE IF NOT EXISTS stores (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  location TEXT,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS store_products (
  id SERIAL PRIMARY KEY,
  sku TEXT,
  name TEXT NOT NULL,
  category TEXT,
  description TEXT,
  uom TEXT DEFAULT 'pcs',
  status TEXT DEFAULT 'active',   -- 'active' | 'inactive'
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS store_prices (
  id SERIAL PRIMARY KEY,
  product_id INTEGER REFERENCES store_products(id) ON DELETE CASCADE,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  price NUMERIC(10,2),
  UNIQUE (product_id, store_id)
);

-- Optional product variants (e.g. sizes/colors). price is an optional override;
-- when null the variant uses the product's per-store price.
CREATE TABLE IF NOT EXISTS store_product_variants (
  id SERIAL PRIMARY KEY,
  product_id INTEGER REFERENCES store_products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sku TEXT,
  price NUMERIC(10,2),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- POS sales (header) + line items. Sales sync into the sales report.
CREATE TABLE IF NOT EXISTS store_sales (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id),
  customer_name TEXT,
  subtotal NUMERIC(10,2) NOT NULL DEFAULT 0,
  discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  order_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  discount_note TEXT,
  total NUMERIC(10,2) NOT NULL DEFAULT 0,
  payment_method TEXT DEFAULT 'cash',
  sold_by INTEGER REFERENCES users(id),
  sold_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE store_sales ADD COLUMN IF NOT EXISTS order_discount NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE store_sales ADD COLUMN IF NOT EXISTS discount_note TEXT;
CREATE TABLE IF NOT EXISTS store_sale_items (
  id SERIAL PRIMARY KEY,
  sale_id INTEGER REFERENCES store_sales(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES store_products(id),
  variant_id INTEGER REFERENCES store_product_variants(id) ON DELETE SET NULL,
  name TEXT,
  sku TEXT,
  qty NUMERIC(10,2) NOT NULL,
  unit_price NUMERIC(10,2) NOT NULL,
  discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(10,2) NOT NULL
);
ALTER TABLE store_sale_items ADD COLUMN IF NOT EXISTS variant_id INTEGER REFERENCES store_product_variants(id) ON DELETE SET NULL;

-- Activity log — audit trail of major changes (resets, restores, imports…).
CREATE TABLE IF NOT EXISTS activity_log (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  details TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Project comments / updates feed (with @mentions of other users).
CREATE TABLE IF NOT EXISTS project_comments (
  id SERIAL PRIMARY KEY,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  body TEXT NOT NULL,
  mentions JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT now()
);

-- App settings (key/value JSON) — e.g. per-role tab permissions.
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Default product categories (idempotent).
INSERT INTO categories (slug, name) VALUES
  ('sportswear', 'Sportswear'),
  ('activewear', 'Activewear'),
  ('corporate', 'Corporate Uniform'),
  ('school', 'School Uniform')
ON CONFLICT (slug) DO NOTHING;

-- Philippine geographic coverage — tag each customer by region + province.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS province TEXT;

-- Customer type/segment (Company, MCGI Committees, Company Brethren, …).
-- The managed list lives in app_settings key 'customer_types' (configurable).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS type TEXT;

-- Configurable monitoring areas: region -> province; for NCR the "province"
-- column holds the city/municipality and "district" holds its NCR district.
-- New places can be added at runtime; this seed is the initial configuration
-- and only fills gaps (ON CONFLICT DO NOTHING), so manual edits are preserved.
CREATE TABLE IF NOT EXISTS ph_areas (
  id SERIAL PRIMARY KEY,
  region TEXT NOT NULL,
  province TEXT NOT NULL,
  district TEXT,
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (region, province)
);

INSERT INTO ph_areas (region, province, district) VALUES
  ('Region 1', 'Abra', NULL),
  ('Region 1', 'Mountain Province', NULL),
  ('Region 1', 'Benguet', NULL),
  ('Region 1', 'La Union', NULL),
  ('Region 1', 'Ifugao', NULL),
  ('Region 1', 'Kalinga', NULL),
  ('Region 1', 'Apayao', NULL),
  ('Region 1', 'Ilocos Norte', NULL),
  ('Region 1', 'Ilocos Sur', NULL),
  ('Region 1', 'Pangasinan', NULL),
  ('Region 2', 'Batanes', NULL),
  ('Region 2', 'Cagayan', NULL),
  ('Region 2', 'Isabela', NULL),
  ('Region 2', 'Quirino', NULL),
  ('Region 2', 'Nueva Vizcaya', NULL),
  ('Region 3', 'Aurora', NULL),
  ('Region 3', 'Bataan', NULL),
  ('Region 3', 'Bulacan', NULL),
  ('Region 3', 'Nueva Ecija', NULL),
  ('Region 3', 'Pampanga', NULL),
  ('Region 3', 'Tarlac', NULL),
  ('Region 3', 'Zambales', NULL),
  ('Region 4', 'Batangas', NULL),
  ('Region 4', 'Cavite', NULL),
  ('Region 4', 'Laguna', NULL),
  ('Region 4', 'Quezon', NULL),
  ('Region 4', 'Rizal', NULL),
  ('Region 4', 'Marinduque', NULL),
  ('Region 4', 'Occidental Mindoro', NULL),
  ('Region 4', 'Oriental Mindoro', NULL),
  ('Region 4', 'Palawan', NULL),
  ('Region 4', 'Romblon', NULL),
  ('Region 5', 'Albay', NULL),
  ('Region 5', 'Camarines Norte', NULL),
  ('Region 5', 'Camarines Sur', NULL),
  ('Region 5', 'Catanduanes', NULL),
  ('Region 5', 'Masbate', NULL),
  ('Region 5', 'Sorsogon', NULL),
  ('Region 6', 'Aklan', NULL),
  ('Region 6', 'Antique', NULL),
  ('Region 6', 'Capiz', NULL),
  ('Region 6', 'Guimaras', NULL),
  ('Region 6', 'Iloilo', NULL),
  ('Region 6', 'Negros Occidental', NULL),
  ('Region 7', 'Bohol', NULL),
  ('Region 7', 'Cebu', NULL),
  ('Region 7', 'Negros Oriental', NULL),
  ('Region 7', 'Siquijor', NULL),
  ('Region 8', 'Biliran', NULL),
  ('Region 8', 'Eastern Samar', NULL),
  ('Region 8', 'Leyte', NULL),
  ('Region 8', 'Northern Samar', NULL),
  ('Region 8', 'Samar', NULL),
  ('Region 8', 'Southern Leyte', NULL),
  ('Region 9', 'Zamboanga del Norte', NULL),
  ('Region 9', 'Zamboanga del Sur', NULL),
  ('Region 9', 'Basilan', NULL),
  ('Region 9', 'Sulu', NULL),
  ('Region 9', 'Tawi-Tawi', NULL),
  ('Region 9', 'Zamboanga Sibugay', NULL),
  ('Region 10', 'Bukidnon', NULL),
  ('Region 10', 'Camiguin', NULL),
  ('Region 10', 'Lanao del Norte', NULL),
  ('Region 10', 'Misamis Occidental', NULL),
  ('Region 10', 'Misamis Oriental', NULL),
  ('Region 11', 'Agusan del Norte', NULL),
  ('Region 11', 'Agusan del Sur', NULL),
  ('Region 11', 'Davao de Oro', NULL),
  ('Region 11', 'Davao del Norte', NULL),
  ('Region 11', 'Davao del Sur', NULL),
  ('Region 11', 'Davao Occidental', NULL),
  ('Region 11', 'Davao Oriental', NULL),
  ('Region 11', 'Dinagat Islands', NULL),
  ('Region 11', 'Surigao del Norte', NULL),
  ('Region 11', 'Surigao del Sur', NULL),
  ('Region 12', 'North Cotabato', NULL),
  ('Region 12', 'Cotabato City', NULL),
  ('Region 12', 'General Santos', NULL),
  ('Region 12', 'Sarangani', NULL),
  ('Region 12', 'South Cotabato', NULL),
  ('Region 12', 'Sultan Kudarat', NULL),
  ('Region 12', 'Lanao del Sur', NULL),
  ('Region 12', 'Maguindanao', NULL),
  ('NCR District 1', 'Caloocan City', NULL),
  ('NCR District 1', 'Malabon City', NULL),
  ('NCR District 1', 'Navotas City', NULL),
  ('NCR District 1', 'Valenzuela City', NULL),
  ('NCR District 2', 'Las Piñas City', NULL),
  ('NCR District 2', 'Muntinlupa City', NULL),
  ('NCR District 2', 'Parañaque City', NULL),
  ('NCR District 2', 'Pateros Municipality', NULL),
  ('NCR District 2', 'Taguig City', NULL),
  ('NCR District 3', 'Makati City', NULL),
  ('NCR District 3', 'Pasay City', NULL),
  ('NCR District 4', 'Manila City', NULL),
  ('NCR District 4', 'San Juan City', NULL),
  ('NCR District 5', 'Marikina City', NULL),
  ('NCR District 5', 'Pasig City', NULL),
  ('NCR District 6', 'Mandaluyong City', NULL),
  ('NCR District 6', 'Quezon City', NULL)
ON CONFLICT (region, province) DO NOTHING;

-- ---------------------------------------------------------------------------
-- RESELLERS — directory, their standalone orders, and payments against orders.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS resellers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT,
  contact TEXT,
  messenger_name TEXT,
  region TEXT,
  province TEXT,
  commission_rate NUMERIC(5,2) DEFAULT 0,
  status TEXT DEFAULT 'active',
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reseller_orders (
  id SERIAL PRIMARY KEY,
  reseller_id INTEGER REFERENCES resellers(id) ON DELETE CASCADE,
  order_date DATE,
  description TEXT,
  quantity INTEGER DEFAULT 0,
  total_amount NUMERIC(12,2) DEFAULT 0,
  status TEXT DEFAULT 'pending',
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reseller_payments (
  id SERIAL PRIMARY KEY,
  order_id INTEGER REFERENCES reseller_orders(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL,
  method TEXT DEFAULT 'cash',
  reference TEXT,
  paid_on DATE,
  recorded_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Reseller order line items (POS-style: qty, unit price, per-item discount).
ALTER TABLE reseller_orders ADD COLUMN IF NOT EXISTS order_discount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE reseller_orders ADD COLUMN IF NOT EXISTS discount_note TEXT;
CREATE TABLE IF NOT EXISTS reseller_order_items (
  id SERIAL PRIMARY KEY,
  order_id INTEGER REFERENCES reseller_orders(id) ON DELETE CASCADE,
  description TEXT,
  quantity INTEGER NOT NULL DEFAULT 0,
  unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount NUMERIC(12,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE reseller_orders ADD COLUMN IF NOT EXISTS delivery_charge NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(10,2) NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- Public online order form — a login-free /order page backed by live inventory.
-- Each sellable product may be linked to an inventory item (stock source) and
-- flagged as orderable by the public. Submissions land as pending orders for
-- staff to review; confirming one writes an inventory OUT transaction.
-- ---------------------------------------------------------------------------
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS inventory_item_id INTEGER REFERENCES inventory_items(id);
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS public_orderable BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public_orders (
  id SERIAL PRIMARY KEY,
  customer_name TEXT NOT NULL,
  contact TEXT,
  area TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending',   -- 'pending' | 'confirmed' | 'cancelled'
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  confirmed_by INTEGER REFERENCES users(id),
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public_order_items (
  id SERIAL PRIMARY KEY,
  order_id INTEGER REFERENCES public_orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES store_products(id),
  variant_id INTEGER REFERENCES store_product_variants(id),
  inventory_item_id INTEGER REFERENCES inventory_items(id),
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_public_order_items_order ON public_order_items(order_id);

-- ---------------------------------------------------------------------------
-- Inventory costing (weighted-average) + finished-goods pricing.
-- unit_cost is captured per purchase (IN txn); an item's cost is the weighted
-- average of its costed purchases. srp + sellable mark finished goods (Uniforms)
-- that carry a selling price and can be sold through the sales channels.
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_txns ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(10,2);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS srp NUMERIC(10,2);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS sellable BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- Inventory Phase 2 — sell finished-good uniforms across POS / Reseller /
-- Online with per-size stock drawn from one shared inventory pool. Sale lines
-- carry the size sold + the inventory item so each channel can deduct stock.
-- ---------------------------------------------------------------------------
ALTER TABLE store_sale_items ADD COLUMN IF NOT EXISTS size TEXT;
ALTER TABLE store_sale_items ADD COLUMN IF NOT EXISTS inventory_item_id INTEGER REFERENCES inventory_items(id);
ALTER TABLE public_order_items ADD COLUMN IF NOT EXISTS size TEXT;
ALTER TABLE reseller_order_items ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES store_products(id);
ALTER TABLE reseller_order_items ADD COLUMN IF NOT EXISTS size TEXT;
ALTER TABLE reseller_order_items ADD COLUMN IF NOT EXISTS inventory_item_id INTEGER REFERENCES inventory_items(id);

-- ---------------------------------------------------------------------------
-- Manual Cost of Good (COG) per unit on an inventory item. Used as the costing
-- fallback when no weighted-average cost exists from costed stock-ins.
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS cost NUMERIC(10,2);

-- ---------------------------------------------------------------------------
-- Optional email address per user (shown in User Management).
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;

-- ---------------------------------------------------------------------------
-- Stock adjustments: a reason tag on a correcting IN/OUT transaction created
-- by the "Adjust stock" flow (physical count, damage, loss, etc.). NULL for
-- ordinary purchases (IN) and consumption (OUT).
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_txns ADD COLUMN IF NOT EXISTS reason TEXT;

-- ---------------------------------------------------------------------------
-- Sample / mockup photo link per project (previewed on the project page,
-- below the design-file link).
-- ---------------------------------------------------------------------------
ALTER TABLE projects ADD COLUMN IF NOT EXISTS mockup_url TEXT;

-- ---------------------------------------------------------------------------
-- Optional Google Drive receipt link on a reseller payment.
-- ---------------------------------------------------------------------------
ALTER TABLE reseller_payments ADD COLUMN IF NOT EXISTS receipt_url TEXT;

-- ---------------------------------------------------------------------------
-- Email + password login (replaces PIN login). Passwords are stored as a
-- scrypt hash. The legacy `pin` column is kept but no longer required.
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ALTER COLUMN pin DROP NOT NULL;

-- ---------------------------------------------------------------------------
-- Optional item photo link (hosted image URL, e.g. Cloudinary) on inventory.
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS image_url TEXT;

-- ---------------------------------------------------------------------------
-- Product line (business lineup, e.g. 'MCGI Cares', 'Committee Uniforms',
-- 'RTW'). Orthogonal to category/group; null = Unassigned (shared stock).
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS product_line TEXT;

-- ---------------------------------------------------------------------------
-- Inventory Forms — Request (issue stock OUT) and Return (bring stock IN),
-- approval-gated: stock moves only when an admin approves. Each form records a
-- committee/department, a requested-by person, and a free-text purpose.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_forms (
  id SERIAL PRIMARY KEY,
  form_type TEXT NOT NULL,                 -- 'request' | 'return'
  status TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'approved' | 'rejected'
  committee TEXT,                          -- committee / department
  requested_by TEXT,                       -- person who requested / will receive
  purpose TEXT,                            -- free-text reason
  notes TEXT,
  form_date DATE,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  approved_by INTEGER REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  decided_note TEXT                         -- approver's note / rejection reason
);
CREATE TABLE IF NOT EXISTS inventory_form_items (
  id SERIAL PRIMARY KEY,
  form_id INTEGER REFERENCES inventory_forms(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES inventory_items(id),
  size TEXT,
  qty INTEGER NOT NULL,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_inventory_form_items_form ON inventory_form_items(form_id);

-- Warehouse / storage location of an inventory item (e.g. "Rack A3, Bin 12").
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS warehouse_location TEXT;

-- Manual POS/Reseller stock (self-contained, independent of the Inventory module).
-- Per-variant stock when a product has variants; product-level `stock` otherwise.
-- Shared by POS sales and Reseller orders; sales may drive it negative (no block).
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE store_product_variants ADD COLUMN IF NOT EXISTS stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reseller_order_items ADD COLUMN IF NOT EXISTS variant_id INTEGER;

-- Separate POS vs Reseller stock: each channel keeps its own on-hand per product
-- /variant. POS sales draw on *_pos_stock; Reseller orders draw on *_reseller_stock;
-- an inventory-form routed to POS/Reseller moves the matching channel. The old
-- shared `stock` column is retired (left in place; pos_stock was seeded from it).
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS pos_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE store_products ADD COLUMN IF NOT EXISTS reseller_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE store_product_variants ADD COLUMN IF NOT EXISTS pos_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE store_product_variants ADD COLUMN IF NOT EXISTS reseller_stock INTEGER NOT NULL DEFAULT 0;

-- HR: Employee directory / 201 file. Sensitive (salaries + gov IDs); the whole
-- /api/employees module is gated to admin/superadmin/hr.
CREATE TABLE IF NOT EXISTS employees (
  id SERIAL PRIMARY KEY,
  employee_code TEXT,
  first_name TEXT NOT NULL,
  middle_name TEXT,
  last_name TEXT NOT NULL,
  suffix TEXT,
  photo_url TEXT,
  position TEXT,
  department TEXT,
  employment_type TEXT,            -- regular, probationary, contractual, project, piece_rate, seasonal
  date_hired DATE,
  date_regularized DATE,
  date_separated DATE,
  status TEXT NOT NULL DEFAULT 'active',   -- active, inactive, separated
  pay_type TEXT,                   -- monthly, semi_monthly, daily, hourly, piece_rate
  rate NUMERIC,                    -- amount, meaning depends on pay_type
  sss_no TEXT,
  philhealth_no TEXT,
  pagibig_no TEXT,
  tin TEXT,
  birthdate DATE,
  gender TEXT,
  civil_status TEXT,
  mobile TEXT,
  email TEXT,
  address TEXT,
  region TEXT,
  province TEXT,
  city TEXT,
  barangay TEXT,
  emergency_name TEXT,
  emergency_relation TEXT,
  emergency_contact TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);
