// Stage + display metadata shared across the UI.
export const STAGES = [
  { key: 'inquiry',        label: 'Inquiry',            emoji: '📋', owner: 'admin',          color: 'bg-slate-100 text-slate-700 border-slate-300' },
  { key: 'quotation',      label: 'Quotation',          emoji: '💬', owner: 'admin',          color: 'bg-violet-100 text-violet-700 border-violet-300' },
  { key: 'confirmed',      label: 'Confirmed',          emoji: '✅', owner: 'admin',          color: 'bg-blue-100 text-blue-700 border-blue-300' },
  { key: 'layout_pattern', label: 'Layout / Pattern',   emoji: '📐', owner: 'graphic_artist', color: 'bg-indigo-100 text-indigo-700 border-indigo-300' },
  { key: 'purchasing',     label: 'Purchasing',         emoji: '🛒', owner: 'purchasing',     color: 'bg-amber-100 text-amber-700 border-amber-300' },
  { key: 'printing',       label: 'Printing',           emoji: '🖨️', owner: 'printing',       color: 'bg-orange-100 text-orange-700 border-orange-300' },
  { key: 'cutting_sewing', label: 'Cutting & Sewing',   emoji: '✂️', owner: 'cutting_sewing', color: 'bg-pink-100 text-pink-700 border-pink-300' },
  { key: 'qa',             label: 'Quality Check',      emoji: '🔍', owner: 'qa',             color: 'bg-teal-100 text-teal-700 border-teal-300' },
  { key: 'ready',          label: 'Ready',              emoji: '📦', owner: 'admin',          color: 'bg-lime-100 text-lime-700 border-lime-300' },
  { key: 'delivered',      label: 'Delivered',          emoji: '🎉', owner: 'admin',          color: 'bg-green-100 text-green-700 border-green-300' },
  { key: 'for_payment',    label: 'For Payment',        emoji: '🧾', owner: 'finance',        color: 'bg-yellow-100 text-yellow-800 border-yellow-300' },
  { key: 'paid',           label: 'Paid',               emoji: '💰', owner: 'finance',        color: 'bg-emerald-200 text-emerald-900 border-emerald-400' },
];

export const STAGE_MAP = Object.fromEntries(STAGES.map((s) => [s.key, s]));
export const STAGE_KEYS = STAGES.map((s) => s.key);

export function nextStageKey(key) {
  const i = STAGE_KEYS.indexOf(key);
  return i >= 0 && i < STAGE_KEYS.length - 1 ? STAGE_KEYS[i + 1] : null;
}

export function prevStageKey(key) {
  const i = STAGE_KEYS.indexOf(key);
  return i > 0 ? STAGE_KEYS[i - 1] : null;
}

// Configurable navigation tabs (visibility controlled per role in User Management).
export const TABS = [
  { key: 'dashboard', label: 'Dashboard', icon: '📊', to: '/dashboard' },
  { key: 'projects',  label: 'Projects',  icon: '📁', to: '/projects' },
  { key: 'calendar',  label: 'Calendar',  icon: '📅', to: '/calendar' },
  { key: 'customers', label: 'Customers', icon: '👥', to: '/customers' },
  { key: 'reports',   label: 'Reports',   icon: '📈', to: '/reports' },
  { key: 'payments',  label: 'Payments',  icon: '💳', to: '/payments' },
  { key: 'finance',   label: 'Finance',   icon: '💵', to: '/finance' },
  { key: 'inventory', label: 'Inventory', icon: '📦', to: '/inventory' },
  { key: 'store',     label: 'Point of Sale', icon: '🛒', to: '/store' },
  { key: 'resellers', label: 'Resellers', icon: '🤝', to: '/resellers' },
  { key: 'employees', label: 'Employees', icon: '🧑‍🏭', to: '/employees' },
  { key: 'tasks',     label: 'Tasks',     icon: '🔔', to: '/tasks' },
];

// HR — employee directory / 201 enums.
export const EMPLOYMENT_TYPES = [
  { key: 'regular', label: 'Regular' },
  { key: 'probationary', label: 'Probationary' },
  { key: 'contractual', label: 'Contractual' },
  { key: 'project', label: 'Project-based' },
  { key: 'piece_rate', label: 'Piece-rate' },
  { key: 'seasonal', label: 'Seasonal' },
];
export const EMPLOYMENT_TYPE_LABEL = Object.fromEntries(EMPLOYMENT_TYPES.map((t) => [t.key, t.label]));
export const PAY_TYPES = [
  { key: 'monthly', label: 'Monthly' },
  { key: 'semi_monthly', label: 'Semi-monthly' },
  { key: 'daily', label: 'Daily' },
  { key: 'hourly', label: 'Hourly' },
  { key: 'piece_rate', label: 'Per piece' },
];
export const PAY_TYPE_LABEL = Object.fromEntries(PAY_TYPES.map((t) => [t.key, t.label]));
export const EMPLOYEE_STATUSES = ['active', 'inactive', 'separated'];
export const CIVIL_STATUSES = ['Single', 'Married', 'Widowed', 'Separated', 'Divorced'];

// Inventory.
export const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];

// Normalize a free-text size / variant name (e.g. "SMALL", "2XL", "Small -")
// to a canonical inventory size token (S, XXL, …). Used to map POS size
// variants onto inventory per-size stock.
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
export function canonSize(name) {
  if (!name) return '';
  const k = String(name).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return SIZE_ALIASES[k] || SIZE_ALIASES[k.replace(/\s+/g, '')] || k;
}
// Raw-material categories (2027 restructure). Finished goods stay in the
// Uniforms group; the business lineup is carried by PRODUCT_LINES below.
const RAW_CATEGORIES = [
  'Accessories', 'Fabric', 'Printing Materials', 'Embroidery Materials',
  'Packaging Materials', 'Office Materials', 'Maintenance / Tools',
];
// Finished-goods categories ARE the business lineups (2026 restructure). All
// size-tracked. The old product_line tag is retired for finished goods.
const UNIFORM_CATEGORIES = ['MCGI Cares Uniforms', 'Committee Uniforms', "RTW's", 'Samples'];
export const INVENTORY_CATEGORIES = [...RAW_CATEGORIES, ...UNIFORM_CATEGORIES];

// Product lines (business lineups) — orthogonal to category/group. A finished
// good belongs to a line; raw materials can stay Unassigned (shared).
export const PRODUCT_LINES = ['MCGI Cares Uniform', 'Committee Uniforms', "RTW's", 'Samples'];

// Inventory is organised into two top-level groups (tabs). Each groups several
// categories; the item list + category chips are scoped to the active group.
export const INVENTORY_GROUPS = [
  { key: 'raw', label: 'Raw Materials', icon: '🧵', sizes: false, categories: RAW_CATEGORIES },
  { key: 'uniforms', label: 'Uniforms', icon: '👕', sizes: true, categories: UNIFORM_CATEGORIES },
];
// Categories that track stock by size (only the Uniforms group).
export const SIZED_CATEGORIES = INVENTORY_GROUPS.filter((g) => g.sizes).flatMap((g) => g.categories);

// Expense categories (garments manufacturing) + a color per category for charts.
export const EXPENSE_CATEGORIES = [
  'Fabric & Materials', 'Labor & Wages', 'Utilities', 'Rent', 'Equipment & Machine',
  'Delivery & Transport', 'Supplies', 'Marketing', 'Taxes & Fees', 'Miscellaneous',
];
export const EXPENSE_CATEGORY_COLORS = {
  'Fabric & Materials': '#F5A623', 'Labor & Wages': '#1B2A4A', 'Utilities': '#3B82F6',
  'Rent': '#8B5CF6', 'Equipment & Machine': '#EC4899', 'Delivery & Transport': '#14B8A6',
  'Supplies': '#F97316', 'Marketing': '#EF4444', 'Taxes & Fees': '#64748B', 'Miscellaneous': '#A3A3A3',
};
// Fixed color for known categories; deterministic HSL hue for custom ones.
export function expenseColor(category) {
  if (EXPENSE_CATEGORY_COLORS[category]) return EXPENSE_CATEGORY_COLORS[category];
  let h = 0;
  for (let i = 0; i < (category || '').length; i++) h = (h * 31 + category.charCodeAt(i)) % 360;
  return `hsl(${h}, 62%, 52%)`;
}

// Payment methods (PH context).
export const PAYMENT_METHODS = [
  { key: 'cash', label: 'Cash' },
  { key: 'gcash', label: 'GCash' },
  { key: 'bank_transfer', label: 'Bank Transfer' },
  { key: 'other', label: 'Other' },
];
export const PAYMENT_METHOD_LABEL = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.key, m.label]));

export const CATEGORIES = [
  { key: 'sportswear', label: 'Sportswear' },
  { key: 'activewear', label: 'Activewear' },
  { key: 'corporate', label: 'Corporate Uniform' },
  { key: 'school', label: 'School Uniform' },
];
export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]));

export const ROLE_LABELS = {
  superadmin: 'Superadmin',
  admin: 'Admin',
  hr: 'HR',
  purchasing: 'Purchasing',
  printing: 'Printing',
  cutting_sewing: 'Cutting & Sewing',
  qa: 'Quality Check',
  finance: 'Finance',
  graphic_artist: 'Graphic Artist',
  marketing: 'Marketing',
};

// Currency formatting (PHP).
export function peso(n) {
  if (n === null || n === undefined || n === '') return '—';
  return '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Whole-day difference between target date and today. Negative = overdue.
export function daysLeft(targetDate) {
  if (!targetDate) return null;
  const target = new Date(targetDate + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

export function daysLeftLabel(targetDate) {
  const d = daysLeft(targetDate);
  if (d === null) return { text: '—', overdue: false, soon: false };
  if (d < 0) return { text: `${Math.abs(d)}d overdue`, overdue: true, soon: false };
  if (d === 0) return { text: 'Due today', overdue: false, soon: true };
  if (d <= 3) return { text: `${d}d left`, overdue: false, soon: true };
  return { text: `${d}d left`, overdue: false, soon: false };
}

export function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(d) {
  if (!d) return '—';
  // SQLite stores UTC without timezone marker; treat as UTC.
  const iso = d.includes('T') ? d : d.replace(' ', 'T') + 'Z';
  return new Date(iso).toLocaleString('en-PH', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}
