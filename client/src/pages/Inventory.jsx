import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { SIZES, INVENTORY_CATEGORIES, INVENTORY_GROUPS, SIZED_CATEGORIES, PRODUCT_LINES, fmtDate, peso } from '../constants';
import { parseCsv, downloadText } from '../csv';
import { Card, Spinner, Button, Modal, Field, Input, Select, ConfirmDialog , PageHeader } from '../components';
import LowStockCard from '../LowStock';
import InventoryForms from './InventoryForms';

const canManageRoles = ['admin', 'superadmin', 'purchasing'];

// ---- Add / edit item modal -------------------------------------------------
function ItemModal({ item, defaultCategory, onClose, onSaved }) {
  const editing = Boolean(item);
  const [form, setForm] = useState(() => ({
    name: item?.name || '',
    category: item?.category || defaultCategory || INVENTORY_CATEGORIES[0],
    tracks_size: item ? !!item.tracks_size : false,
    unit: item?.unit || 'pcs',
    low_stock_threshold: item?.low_stock_threshold ?? 10,
    cost: item?.cost ?? '',
    sellable: item ? !!item.sellable : false,
    srp: item?.srp ?? '',
    image_url: item?.image_url || '',
    product_line: item?.product_line || '',
    warehouse_location: item?.warehouse_location || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const sized = SIZED_CATEGORIES.includes(form.category); // only Uniforms track sizes
  // Keep an item's existing (possibly legacy) category / line selectable so a
  // 2026 item isn't silently reset when it's opened after the restructure.
  const legacyCat = !!form.category && !INVENTORY_CATEGORIES.includes(form.category);
  const catOptions = legacyCat ? [form.category, ...INVENTORY_CATEGORIES] : INVENTORY_CATEGORIES;
  const legacyLine = !!form.product_line && !PRODUCT_LINES.includes(form.product_line);
  const lineOptions = legacyLine ? [form.product_line, ...PRODUCT_LINES] : PRODUCT_LINES;

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Name is required'); return; }
    setBusy(true);
    try {
      const payload = { ...form, tracks_size: sized ? form.tracks_size : false };
      if (editing) await api.put(`/inventory/items/${item.id}`, payload);
      else await api.post('/inventory/items', payload);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title={editing ? `Edit ${item.name}` : 'New Item'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <Field label="Item name" required><Input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Dri-fit fabric (Navy)" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category" required>
            <Select value={form.category} onChange={(e) => set('category', e.target.value)}>
              {catOptions.map((c) => <option key={c} value={c}>{c}{legacyCat && c === form.category ? ' (old — re-pick)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="Unit"><Input value={form.unit} onChange={(e) => set('unit', e.target.value)} placeholder="pcs, rolls, spools…" /></Field>
        </div>
        <Field label="Product line">
          <Select value={form.product_line} onChange={(e) => set('product_line', e.target.value)}>
            <option value="">— Unassigned (shared) —</option>
            {lineOptions.map((l) => <option key={l} value={l}>{l}{legacyLine && l === form.product_line ? ' (old — re-pick)' : ''}</option>)}
          </Select>
          <p className="text-[11px] text-gray-400 mt-1">Which business lineup this item belongs to. Leave Unassigned for shared raw materials.</p>
        </Field>
        <Field label="Warehouse location">
          <Input value={form.warehouse_location} onChange={(e) => set('warehouse_location', e.target.value)} placeholder="e.g. Rack A3 · Bin 12 · Main stockroom" />
          <p className="text-[11px] text-gray-400 mt-1">Where this item is physically stored (optional).</p>
        </Field>
        <Field label="Cost of Good — COG (₱ per unit)">
          <Input type="number" min="0" step="0.01" value={form.cost} onChange={(e) => set('cost', e.target.value)} placeholder="e.g. 120.00" />
          <p className="text-[11px] text-gray-400 mt-1">Base cost per unit. Used for stock valuation when no costed stock-in exists yet; a costed Log IN will override it with the weighted average.</p>
        </Field>
        <Field label="Item Photo Link">
          <Input type="url" value={form.image_url} onChange={(e) => set('image_url', e.target.value)} placeholder="https://res.cloudinary.com/…/photo.jpg" />
          <p className="text-[11px] text-gray-400 mt-1">Paste a hosted image link only (suggest site for photo upload <a href="https://cloudinary.com/" target="_blank" rel="noopener noreferrer" className="text-navy underline">https://cloudinary.com/</a>).</p>
          {form.image_url.trim() && (
            <img
              src={form.image_url.trim()}
              alt="Item preview"
              className="mt-2 h-28 w-28 object-cover rounded-lg border border-gray-200"
              onError={(e) => { e.currentTarget.style.display = 'none'; }}
              onLoad={(e) => { e.currentTarget.style.display = 'block'; }}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3 items-end">
          <Field label="Low-stock alert ≤"><Input type="number" min="0" value={form.low_stock_threshold} onChange={(e) => set('low_stock_threshold', e.target.value)} /></Field>
          {sized && (
            <label className="flex items-center gap-2 text-sm text-gray-700 pb-2">
              <input type="checkbox" className="h-4 w-4 accent-navy" checked={form.tracks_size} onChange={(e) => set('tracks_size', e.target.checked)} />
              Track by size (XS–XXXL)
            </label>
          )}
        </div>
        {/* Finished good (Uniform) — carries a selling price (SRP) */}
        <div className="rounded-lg border border-gray-200 bg-cloud/40 p-3">
          <label className="flex items-center gap-2 text-sm font-medium text-navy">
            <input type="checkbox" className="h-4 w-4 accent-navy" checked={form.sellable} onChange={(e) => set('sellable', e.target.checked)} />
            Finished good / Uniform — sold with a selling price
          </label>
          {form.sellable && (
            <div className="mt-2">
              <Field label="SRP — selling price (₱)">
                <Input type="number" min="0" step="0.01" value={form.srp} onChange={(e) => set('srp', e.target.value)} placeholder="e.g. 450.00" />
              </Field>
              <p className="text-[11px] text-gray-400 mt-1">Cost is tracked automatically (weighted average) from each stock-in purchase. Phase 2 will connect this uniform to POS, Reseller &amp; Online.</p>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

// ---- Log IN / OUT modal ----------------------------------------------------
function TxnModal({ type, items, projects, presetItemId, onClose, onSaved }) {
  const isOut = type === 'out';
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({
    item_id: presetItemId ? String(presetItemId) : '',
    size: '', qty: '', unit_cost: '', supplier: '', project_id: '', notes: '', txn_date: today,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const item = items.find((i) => String(i.id) === String(form.item_id));

  async function submit(e) {
    e.preventDefault();
    if (!form.item_id) { setError('Select an item'); return; }
    if (item?.tracks_size && !form.size) { setError('Select a size'); return; }
    if (!form.qty || Number(form.qty) <= 0) { setError('Enter a positive quantity'); return; }
    setBusy(true);
    try {
      await api.post('/inventory/txns', {
        item_id: Number(form.item_id), size: form.size || null, qty: Number(form.qty), type,
        unit_cost: !isOut && form.unit_cost !== '' ? Number(form.unit_cost) : null,
        supplier: isOut ? null : form.supplier, project_id: isOut && form.project_id ? Number(form.project_id) : null,
        notes: form.notes, txn_date: form.txn_date,
      });
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title={isOut ? 'Log OUT — consume stock' : 'Log IN — receive stock'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <Field label="Item" required>
          <Select value={form.item_id} onChange={(e) => set('item_id', e.target.value)}>
            <option value="">— Select item —</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.category})</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {item?.tracks_size && (
            <Field label="Size" required>
              <Select value={form.size} onChange={(e) => set('size', e.target.value)}>
                <option value="">— Size —</option>
                {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
          )}
          <Field label={`Quantity${item ? ` (${item.unit})` : ''}`} required>
            <Input type="number" min="1" value={form.qty} onChange={(e) => set('qty', e.target.value)} />
          </Field>
        </div>
        {!isOut && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Unit cost (₱)"><Input type="number" min="0" step="0.01" value={form.unit_cost} onChange={(e) => set('unit_cost', e.target.value)} placeholder="cost per unit" /></Field>
            <Field label="Supplier"><Input value={form.supplier} onChange={(e) => set('supplier', e.target.value)} placeholder="Where it came from" /></Field>
          </div>
        )}
        {isOut && (
          <Field label="For Job Order (optional)">
            <Select value={form.project_id} onChange={(e) => set('project_id', e.target.value)}>
              <option value="">— None —</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.job_order_number}{p.project_name ? ` · ${p.project_name}` : ''}</option>)}
            </Select>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date"><Input type="date" value={form.txn_date} onChange={(e) => set('txn_date', e.target.value)} /></Field>
          <Field label="Notes"><Input value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>{busy ? 'Saving…' : (isOut ? 'Log OUT' : 'Log IN')}</Button></div>
      </form>
    </Modal>
  );
}

// Reasons for a stock adjustment (physical count correction, loss, etc.).
const ADJUST_REASONS = [
  '📋 Physical count / recount',
  '💔 Damaged / defective',
  '❓ Lost / theft',
  '🎁 Sample / giveaway',
  '🔄 Found / data correction',
  '↩️ Return to supplier',
];

// ---- Adjust stock modal ----------------------------------------------------
// Set the actual counted quantity; the server computes the +/- correction.
function AdjustModal({ items, onClose, onSaved }) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ item_id: '', size: '', counted_qty: '', reason: ADJUST_REASONS[0], notes: '', txn_date: today });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const item = items.find((i) => String(i.id) === String(form.item_id));

  // Current on-hand for the chosen item (+ size when it tracks sizes).
  const current = !item ? null : item.tracks_size ? (form.size ? (item.sizes?.[form.size] || 0) : null) : (item.total || 0);
  const countedNum = form.counted_qty === '' ? null : Number(form.counted_qty);
  const delta = current == null || countedNum == null ? null : Math.round(countedNum) - current;

  async function submit(e) {
    e.preventDefault();
    if (!form.item_id) { setError('Select an item'); return; }
    if (item?.tracks_size && !form.size) { setError('Select a size'); return; }
    if (form.counted_qty === '' || Number(form.counted_qty) < 0) { setError('Enter the counted quantity (0 or more)'); return; }
    if (!form.reason) { setError('Pick a reason'); return; }
    setBusy(true);
    try {
      await api.post('/inventory/adjust', {
        item_id: Number(form.item_id), size: form.size || null,
        counted_qty: Number(form.counted_qty), reason: form.reason,
        notes: form.notes, txn_date: form.txn_date,
      });
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title="Adjust stock — correct on-hand" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <p className="text-xs text-gray-500">Enter the actual quantity you counted. The system records the difference as a correction — your ledger and valuation stay accurate.</p>
        <Field label="Item" required>
          <Select value={form.item_id} onChange={(e) => { set('item_id', e.target.value); set('size', ''); set('counted_qty', ''); }}>
            <option value="">— Select item —</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.category})</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {item?.tracks_size && (
            <Field label="Size" required>
              <Select value={form.size} onChange={(e) => set('size', e.target.value)}>
                <option value="">— Size —</option>
                {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            </Field>
          )}
          <Field label={`Counted quantity${item ? ` (${item.unit})` : ''}`} required>
            <Input type="number" min="0" step="1" value={form.counted_qty} onChange={(e) => set('counted_qty', e.target.value)} placeholder="actual on-hand" />
          </Field>
        </div>
        {item && current != null && (
          <div className="rounded-lg bg-cloud/60 px-3 py-2 text-sm flex items-center gap-4">
            <span className="text-gray-500">System now: <b className="text-navy">{current}</b></span>
            {delta != null && delta !== 0 && (
              <span className={delta > 0 ? 'text-emerald-700 font-semibold' : 'text-orange-700 font-semibold'}>
                {delta > 0 ? `Will add +${delta}` : `Will remove −${Math.abs(delta)}`}
              </span>
            )}
            {delta === 0 && <span className="text-gray-400">No change</span>}
          </div>
        )}
        <Field label="Reason" required>
          <Select value={form.reason} onChange={(e) => set('reason', e.target.value)}>
            {ADJUST_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date"><Input type="date" value={form.txn_date} onChange={(e) => set('txn_date', e.target.value)} /></Field>
          <Field label="Notes (optional)"><Input value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="e.g. counted by Ana" /></Field>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>{busy ? 'Saving…' : 'Save adjustment'}</Button></div>
      </form>
    </Modal>
  );
}

const TYPE_BADGE = { in: 'bg-emerald-100 text-emerald-700', out: 'bg-orange-100 text-orange-700' };

function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ---- Stock valuation summary ----------------------------------------------
function ValuationSummary({ valuation }) {
  const { totals, byCategory } = valuation;
  const hasUniforms = totals.uniforms_retail_value > 0 || totals.uniforms_cost_value > 0;
  const Stat = ({ label, value, sub, accent }) => (
    <div className="flex-1 min-w-[150px]">
      <div className="text-[11px] uppercase tracking-wide text-gray-400">{label}</div>
      <div className={`text-xl font-extrabold ${accent || 'text-navy'}`}>{peso(value)}</div>
      {sub && <div className="text-[11px] text-gray-400">{sub}</div>}
    </div>
  );
  return (
    <Card className="p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-bold text-navy">📊 Stock Valuation</h3>
        <span className="text-[11px] text-gray-400">Cost = weighted average of purchases</span>
      </div>
      <div className="flex flex-wrap gap-4">
        <Stat label="Total stock value (at cost)" value={totals.cost_value} />
        {hasUniforms && <Stat label="Uniforms — retail value (SRP)" value={totals.uniforms_retail_value} accent="text-emerald-700" />}
        {hasUniforms && <Stat label="Uniforms — projected margin" value={totals.uniforms_margin} accent="text-gold" sub={`Cost ${peso(totals.uniforms_cost_value)}`} />}
      </div>
      {byCategory.length > 0 && (
        <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-600">
          {byCategory.map((c) => (
            <span key={c.category}><span className="text-gray-400">{c.category}:</span> <b className="text-navy">{peso(c.cost_value)}</b> <span className="text-gray-400">({c.items})</span></span>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function Inventory() {
  const { user } = useAuth();
  const canManage = canManageRoles.includes(user.role);
  const [items, setItems] = useState([]);
  const [valuation, setValuation] = useState(null);
  const [txns, setTxns] = useState([]);
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('stock'); // 'stock' | 'forms'
  const [group, setGroup] = useState(INVENTORY_GROUPS[0].key); // top-level tab
  const [cat, setCat] = useState('');             // category sub-filter within the tab
  const [line, setLine] = useState('');           // product-line filter ('' = all, '__none' = unassigned)
  const [modal, setModal] = useState(null);        // 'in' | 'out' | 'item'
  const [editItem, setEditItem] = useState(null);
  const [delItem, setDelItem] = useState(null);
  const [delBusy, setDelBusy] = useState(false);
  const [tf, setTf] = useState({ from: '', to: '', item_id: '', type: '', category: '' });
  const fileRef = useRef(null);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState(null);

  function downloadTemplate() {
    downloadText('efs-inventory-template.csv',
      'name,category,unit,tracks_size,low_stock_threshold,size,stock\n' +
      'Dri-fit Fabric (Navy),Raw Materials,rolls,false,10,,25\n' +
      'Blank Round-neck Shirts,Blank Garments,pcs,true,20,M,60\n');
  }
  async function onImportFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true); setImportMsg(null);
    try {
      const rows = parseCsv(await file.text());
      if (!rows.length) throw new Error('No rows found in the file.');
      const res = await api.post('/inventory/import', { rows });
      const parts = [`${res.created} added`, `${res.updated} updated`];
      if (res.stockAdjusted) parts.push(`${res.stockAdjusted} stock adjusted`);
      if (res.skipped?.length) parts.push(`${res.skipped.length} skipped`);
      setImportMsg({ ok: true, text: parts.join(' · '), skipped: res.skipped || [] });
      refresh();
    } catch (err) {
      setImportMsg({ ok: false, text: err.message });
    } finally { setImporting(false); }
  }

  async function loadCore() {
    const [s, pr, val] = await Promise.all([api.get('/inventory/summary'), api.get('/projects'), api.get('/inventory/valuation')]);
    setItems(s); setProjects(pr); setValuation(val);
  }
  async function loadTxns() {
    const params = new URLSearchParams();
    Object.entries(tf).forEach(([k, v]) => { if (v) params.set(k, v); });
    setTxns(await api.get(`/inventory/txns?${params}`));
  }
  async function loadAll() { setLoading(true); await loadCore(); await loadTxns(); setLoading(false); }
  useEffect(() => { loadAll(); /* eslint-disable-next-line */ }, []);
  useEffect(() => { loadTxns(); /* eslint-disable-next-line */ }, [tf]);
  function refresh() { loadCore(); loadTxns(); }

  async function confirmDelete() {
    setDelBusy(true);
    try { await api.del(`/inventory/items/${delItem.id}`); setDelItem(null); refresh(); }
    finally { setDelBusy(false); }
  }

  const today = new Date().toISOString().slice(0, 10);
  function exportSummaryCsv() {
    const headers = ['Item', 'Category', 'Unit', 'Location', ...SIZES, 'Total', 'Low-stock threshold'];
    const rows = items.map((it) => [
      it.name, it.category, it.unit, it.warehouse_location || '',
      ...SIZES.map((s) => (it.tracks_size ? (it.sizes[s] || 0) : '')),
      it.total, it.low_stock_threshold,
    ]);
    downloadCsv(`efs-inventory-${today}.csv`, [headers, ...rows]);
  }
  function exportTxnsCsv() {
    const headers = ['Date', 'Type', 'Item', 'Category', 'Size', 'Qty', 'Supplier', 'Job Order', 'Notes', 'Recorded By'];
    const rows = txns.map((t) => [
      t.txn_date || '', t.type.toUpperCase(), t.item_name, t.category, t.size || '',
      (t.type === 'in' ? '+' : '-') + t.qty, t.supplier || '', t.job_order_number || '', t.notes || '', t.recorded_by_name || '',
    ]);
    downloadCsv(`efs-inventory-transactions-${today}.csv`, [headers, ...rows]);
  }

  if (loading) return <Spinner />;

  const activeGroup = INVENTORY_GROUPS.find((g) => g.key === group) || INVENTORY_GROUPS[0];
  const lineMatch = (i) => (!line ? true : line === '__none' ? !i.product_line : i.product_line === line);
  // After the 2026 restructure an item may still sit on an old category that no
  // group lists. Catch those under the Raw Materials tab as "Unsorted" so they
  // stay reachable to re-categorise (the chip empties as items are reassigned).
  const KNOWN_CATS = INVENTORY_GROUPS.flatMap((g) => g.categories);
  const isUnknownCat = (i) => !KNOWN_CATS.includes(i.category);
  const isRawGroup = activeGroup.key === 'raw';
  const belongsToGroup = (g, i) => g.categories.includes(i.category) || (g.key === 'raw' && !KNOWN_CATS.includes(i.category));
  const groupCount = (g) => items.filter((i) => belongsToGroup(g, i) && lineMatch(i)).length;
  const inGroup = items.filter((i) => belongsToGroup(activeGroup, i) && lineMatch(i));
  const hasUnsorted = isRawGroup && inGroup.some(isUnknownCat);
  const shown = !cat ? inGroup : cat === '__unsorted' ? inGroup.filter(isUnknownCat) : inGroup.filter((i) => i.category === cat);
  const lineCount = (l) => items.filter((i) => (l === '__none' ? !i.product_line : i.product_line === l)).length;
  const anyLine = items.some((i) => i.product_line); // hide the Lineup bar when nothing is tagged
  const showSizes = !!activeGroup.sizes; // sizes only matter on the Uniforms tab
  const cellCls = (stock, threshold) => (stock <= threshold ? 'text-red-600 font-bold' : 'text-gray-800');

  return (
    <div>
      <PageHeader title="Inventory" subtitle={`Stock on hand · ${items.length} item${items.length !== 1 ? 's' : ''}`} className="print:hidden">
        {view === 'stock' && (
          <div className="flex gap-2 flex-wrap">
            {canManage && <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onImportFile} />}
            {canManage && <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={importing}>{importing ? 'Importing…' : '⬆ Import CSV'}</Button>}
            <Button variant="outline" onClick={exportSummaryCsv} disabled={!items.length}>⬇ Export CSV</Button>
            <Button variant="outline" onClick={() => window.print()}>🖨️ Print / PDF</Button>
            <Button variant="outline" onClick={() => setModal('in')}>⬇ Log IN</Button>
            <Button variant="outline" onClick={() => setModal('out')}>⬆ Log OUT</Button>
            <Button variant="outline" onClick={() => setModal('adjust')}>⚖ Adjust</Button>
            {canManage && <Button variant="gold" onClick={() => setModal('item')}>+ New Item</Button>}
          </div>
        )}
      </PageHeader>

      {/* Stock / Forms tabs */}
      <div className="flex gap-1 bg-cloud rounded-lg p-1 mb-4 w-fit print:hidden">
        {[['stock', '📦 Stock'], ['forms', '📝 Forms']].map(([k, label]) => (
          <button key={k} onClick={() => setView(k)}
            className={`px-4 py-1.5 rounded-md text-sm font-semibold transition ${view === k ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-navy'}`}>
            {label}
          </button>
        ))}
      </div>

      {view === 'forms' ? <InventoryForms /> : (
      <>
      {importMsg && (
        <div className={`rounded-lg px-4 py-3 mb-4 text-sm print:hidden ${importMsg.ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
          <div className="flex items-center justify-between gap-2">
            <span>{importMsg.ok ? '✓ ' : '⚠ '}{importMsg.text}</span>
            <button onClick={() => setImportMsg(null)} className="text-xs opacity-60 hover:opacity-100">✕</button>
          </div>
          {importMsg.skipped?.length > 0 && (
            <ul className="mt-1 text-xs text-gray-500 list-disc pl-5 max-h-24 overflow-y-auto">
              {importMsg.skipped.slice(0, 20).map((s, i) => <li key={i}>Line {s.line}: {s.reason}</li>)}
            </ul>
          )}
          <button onClick={downloadTemplate} className="text-xs underline mt-1 opacity-70 hover:opacity-100">Download CSV template</button>
        </div>
      )}

      {/* Stock valuation summary (weighted-average cost + uniforms retail/margin) */}
      {valuation && <ValuationSummary valuation={valuation} />}

      {/* Low-stock summary */}
      <div className="mb-4">
        <LowStockCard items={items} showLink={false} limit={8} />
      </div>

      {/* Product-line (business lineup) filter — only shown while the optional
          lineup tag is actually in use (finished goods are organised by category
          now, so this stays hidden unless something is tagged). */}
      {anyLine && (
      <div className="flex flex-wrap items-center gap-2 mb-3 print:hidden">
        <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide mr-1">Lineup</span>
        {[{ k: '', label: 'All lines' }, ...PRODUCT_LINES.map((l) => ({ k: l, label: l })), { k: '__none', label: 'Unassigned' }].map((o) => (
          <button key={o.k || 'all'} onClick={() => setLine(o.k)}
            className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition ${line === o.k ? 'bg-gold text-navy border-gold' : 'bg-white text-gray-600 border-gray-300 hover:border-gold'}`}>
            {o.label}{o.k && <span className="ml-1 font-normal opacity-70">({lineCount(o.k)})</span>}
          </button>
        ))}
      </div>
      )}

      {/* Top-level group tabs */}
      <div className="flex gap-2 mb-3 border-b border-gray-200">
        {INVENTORY_GROUPS.map((g) => (
          <button key={g.key} onClick={() => { setGroup(g.key); setCat(''); }}
            className={`px-4 py-2 text-sm font-bold border-b-2 -mb-px transition ${group === g.key ? 'border-gold text-navy' : 'border-transparent text-gray-400 hover:text-navy'}`}>
            {g.icon} {g.label} <span className="text-xs font-normal text-gray-400">({groupCount(g)})</span>
          </button>
        ))}
      </div>

      {/* Category filter (within the active group) */}
      <div className="flex flex-wrap gap-2 mb-4 print:hidden">
        {['', ...activeGroup.categories].map((c) => (
          <button key={c || 'all'} onClick={() => setCat(c)}
            className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition ${cat === c ? 'bg-navy text-white border-navy' : 'bg-white text-gray-600 border-gray-300 hover:border-navy'}`}>
            {c || `All ${activeGroup.label}`}
          </button>
        ))}
        {hasUnsorted && (
          <button onClick={() => setCat('__unsorted')}
            className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition ${cat === '__unsorted' ? 'bg-amber-500 text-white border-amber-500' : 'bg-amber-50 text-amber-700 border-amber-300 hover:border-amber-500'}`}>
            ⚠ Unsorted ({inGroup.filter(isUnknownCat).length})
          </button>
        )}
      </div>

      {/* Summary table */}
      <Card className="overflow-hidden mb-8">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-navy text-white text-left">
              <tr>
                <th className="px-4 py-3 font-semibold">Item</th>
                <th className="px-3 py-3 font-semibold">Category</th>
                {showSizes && SIZES.map((s) => <th key={s} className="px-2 py-3 font-semibold text-center">{s}</th>)}
                <th className="px-3 py-3 font-semibold text-center">Total</th>
                {canManage && <th className="px-2 py-3 print:hidden" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.length === 0 && <tr><td colSpan={(showSizes ? SIZES.length : 0) + 4} className="text-center text-gray-400 py-10">No items{cat ? ' in this category' : ''}.</td></tr>}
              {shown.map((it) => (
                <tr key={it.id} className="hover:bg-cloud">
                  <td className="px-4 py-3 font-semibold text-navy whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      {it.image_url ? (
                        <img src={it.image_url} alt="" className="h-9 w-9 rounded-md object-cover border border-gray-200 flex-shrink-0 print:hidden" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                      ) : (
                        <span className="h-9 w-9 rounded-md bg-gray-100 text-gray-300 flex items-center justify-center text-xs flex-shrink-0 print:hidden">📦</span>
                      )}
                      <span>
                        {canManage
                          ? <button type="button" onClick={() => setEditItem(it)} className="text-left text-navy hover:text-gold hover:underline" title="Click to edit">{it.name}</button>
                          : it.name}
                        <span className="text-gray-400 font-normal text-xs"> · {it.unit}</span>
                        {it.product_line && <span className="ml-2 inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-cloud text-navy border border-gray-200 align-middle whitespace-nowrap">{it.product_line}</span>}
                        {it.warehouse_location && <span className="block text-[11px] font-normal text-gray-400 mt-0.5">📍 {it.warehouse_location}</span>}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-gray-600 whitespace-nowrap">{it.category}</td>
                  {showSizes && SIZES.map((s) => (
                    <td key={s} className="px-2 py-3 text-center">
                      {it.tracks_size ? <span className={cellCls(it.sizes[s] || 0, it.low_stock_threshold)}>{it.sizes[s] || 0}</span> : <span className="text-gray-300">—</span>}
                    </td>
                  ))}
                  <td className={`px-3 py-3 text-center font-bold ${it.total <= it.low_stock_threshold ? 'text-red-600' : 'text-navy'}`}>{it.total}</td>
                  {canManage && (
                    <td className="px-2 py-3 whitespace-nowrap text-right print:hidden">
                      <button onClick={() => setEditItem(it)} className="text-xs text-navy hover:underline">✏️</button>
                      <button onClick={() => setDelItem(it)} className="text-xs text-red-600 hover:underline ml-2">🗑</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-2 text-xs text-gray-400 border-t border-gray-100">Cells in <span className="text-red-600 font-semibold">red</span> are at/below the item's low-stock threshold.</div>
      </Card>

      {/* Transaction history */}
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <h2 className="text-lg font-bold text-navy">Transaction History</h2>
        <Button variant="outline" onClick={exportTxnsCsv} disabled={!txns.length} className="print:hidden">⬇ Export CSV</Button>
      </div>
      <Card className="p-4 mb-3 print:hidden">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">From</span><Input type="date" value={tf.from} onChange={(e) => setTf({ ...tf, from: e.target.value })} /></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">To</span><Input type="date" value={tf.to} onChange={(e) => setTf({ ...tf, to: e.target.value })} /></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Item</span>
            <Select value={tf.item_id} onChange={(e) => setTf({ ...tf, item_id: e.target.value })}>
              <option value="">All items</option>
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </Select></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Type</span>
            <Select value={tf.type} onChange={(e) => setTf({ ...tf, type: e.target.value })}>
              <option value="">All</option><option value="in">IN</option><option value="out">OUT</option>
            </Select></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Category</span>
            <Select value={tf.category} onChange={(e) => setTf({ ...tf, category: e.target.value })}>
              <option value="">All categories</option>
              {INVENTORY_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select></label>
        </div>
      </Card>
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-navy text-white text-left">
              <tr>{['Date', 'Type', 'Item', 'Size', 'Qty', 'Supplier / Job Order', 'Recorded By'].map((h) => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}{canManage && <th className="print:hidden" />}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {txns.length === 0 && <tr><td colSpan={8} className="text-center text-gray-400 py-10">No transactions match your filters.</td></tr>}
              {txns.map((t) => (
                <tr key={t.id} className="hover:bg-cloud">
                  <td className="px-4 py-3 whitespace-nowrap">{fmtDate(t.txn_date)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${TYPE_BADGE[t.type]}`}>{t.type.toUpperCase()}</span>
                    {t.reason && <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-700">⚖ ADJ</span>}
                  </td>
                  <td className="px-4 py-3">{t.item_name}<span className="text-gray-400 text-xs"> · {t.category}</span></td>
                  <td className="px-4 py-3">{t.size || '—'}</td>
                  <td className={`px-4 py-3 font-semibold ${t.type === 'in' ? 'text-emerald-700' : 'text-orange-700'}`}>{t.type === 'in' ? '+' : '−'}{t.qty}</td>
                  <td className="px-4 py-3 text-gray-600">{t.reason ? t.reason : (t.type === 'in' ? (t.supplier || '—') : (t.job_order_number || '—'))}</td>
                  <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{t.recorded_by_name || '—'}</td>
                  {canManage && <td className="px-2 py-3 text-right print:hidden"><button onClick={async () => { await api.del(`/inventory/txns/${t.id}`); refresh(); }} className="text-xs text-red-600 hover:underline">🗑</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      </>
      )}

      {modal === 'in' && <TxnModal type="in" items={items} projects={projects} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal === 'out' && <TxnModal type="out" items={items} projects={projects} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal === 'adjust' && <AdjustModal items={items} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal === 'item' && <ItemModal defaultCategory={activeGroup.categories[0]} onClose={() => setModal(null)} onSaved={refresh} />}
      {editItem && <ItemModal item={editItem} onClose={() => setEditItem(null)} onSaved={refresh} />}
      {delItem && (
        <ConfirmDialog title={`Delete ${delItem.name}?`} message="This removes the item and all its stock transactions. This cannot be undone."
          confirmLabel="Delete item" busy={delBusy} onConfirm={confirmDelete} onClose={() => setDelItem(null)} />
      )}
    </div>
  );
}
