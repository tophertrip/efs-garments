import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { peso, fmtDate, PAYMENT_METHODS, PAYMENT_METHOD_LABEL } from '../constants';
import { Card, Spinner, Button, Modal, Field, Input, Textarea, Select, Empty, ConfirmDialog } from '../components';

// Receipt links must point to Google Drive.
function isDriveUrl(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'drive.google.com' || h === 'docs.google.com';
  } catch { return false; }
}

// Region ordering (natural, matching the Customers module) + non-geographic options.
const REGION_ORDER = [
  'Region 1', 'Region 2', 'Region 3', 'Region 4', 'Region 5', 'Region 6',
  'Region 7', 'Region 8', 'Region 9', 'Region 10', 'Region 11', 'Region 12',
  'NCR District 1', 'NCR District 2', 'NCR District 3', 'NCR District 4', 'NCR District 5', 'NCR District 6',
  'National Level', 'Abroad',
];
const EXTRA_REGIONS = ['National Level', 'Abroad'];
const regionRank = (r) => { const i = REGION_ORDER.indexOf(r); return i === -1 ? 999 : i; };
const orderRegions = (list) => [...new Set(list)].sort((a, b) => regionRank(a) - regionRank(b) || a.localeCompare(b));

const ORDER_STATUS = {
  pending: { label: 'Pending', cls: 'bg-amber-100 text-amber-700' },
  fulfilled: { label: 'Fulfilled', cls: 'bg-emerald-100 text-emerald-700' },
  cancelled: { label: 'Cancelled', cls: 'bg-gray-100 text-gray-500' },
};
const OrderStatusBadge = ({ status }) => {
  const s = ORDER_STATUS[status] || { label: status, cls: 'bg-gray-100 text-gray-600' };
  return <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${s.cls}`}>{s.label}</span>;
};
// Payment state derived from the running balance.
function PayBadge({ total, paid }) {
  const t = Number(total) || 0, p = Number(paid) || 0;
  if (t > 0 && p >= t) return <span className="text-xs font-semibold text-emerald-700">Paid</span>;
  if (p > 0) return <span className="text-xs font-semibold text-amber-600">Partial</span>;
  return <span className="text-xs font-semibold text-red-500">Unpaid</span>;
}

// ---------------------------------------------------------------------------
// Reseller add / edit modal (Directory)
// ---------------------------------------------------------------------------
function ResellerModal({ reseller, areas, onClose, onSaved }) {
  const editing = Boolean(reseller);
  const [form, setForm] = useState(() => ({
    name: reseller?.name || '',
    company: reseller?.company || '',
    contact: reseller?.contact || '',
    messenger_name: reseller?.messenger_name || '',
    region: reseller?.region || '',
    province: reseller?.province || '',
    commission_rate: reseller?.commission_rate ?? '',
    status: reseller?.status || 'active',
    notes: reseller?.notes || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const regions = orderRegions([...(areas || []).map((a) => a.region), ...EXTRA_REGIONS, form.region].filter(Boolean));
  const provinceOptions = [...new Set((areas || []).filter((a) => a.region === form.region).map((a) => a.province)
    .concat(form.province ? [form.province] : []))].sort((a, b) => a.localeCompare(b));

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Name is required'); return; }
    setBusy(true);
    try {
      const payload = { ...form, commission_rate: form.commission_rate === '' ? 0 : Number(form.commission_rate) };
      if (editing) await api.put(`/resellers/${reseller.id}`, payload);
      else await api.post('/resellers', payload);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title={editing ? 'Edit Reseller' : 'New Reseller'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <Field label="Name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Reseller / contact person" /></Field>
        <Field label="Business / Company"><Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Contact number"><Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></Field>
          <Field label="Messenger name"><Input value={form.messenger_name} onChange={(e) => setForm({ ...form, messenger_name: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Region">
            <Select value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value, province: '' })}>
              <option value="">— Select —</option>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
          <Field label="Province / City">
            <Select value={form.province} disabled={!form.region} onChange={(e) => setForm({ ...form, province: e.target.value })}>
              <option value="">{form.region ? '— Select —' : 'Pick a region first'}</option>
              {provinceOptions.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Commission %">
            <Input type="number" step="0.01" min="0" max="100" value={form.commission_rate}
              onChange={(e) => setForm({ ...form, commission_rate: e.target.value })} placeholder="0" />
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </Field>
        </div>
        <Field label="Notes"><Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" type="button" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Order add / edit modal
// ---------------------------------------------------------------------------
const blankItem = () => ({ description: '', quantity: 1, unit_price: '', discount: 0, product_id: null, size: null });

// POS-style searchable product picker: type to filter, click a row to add it.
function ProductPicker({ options, onPick }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState('');
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? options.filter((o) => o.label.toLowerCase().includes(s)) : options;
    return list.slice(0, 60);
  }, [q, options]);
  return (
    <div className="relative">
      <Input value={q} placeholder="🔍 Search a product to add…"
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {added && <div className="text-xs text-emerald-600 mt-1">Added {added}</div>}
      {open && results.length > 0 && (
        <div className="absolute z-30 left-0 right-0 mt-1 max-h-72 overflow-y-auto bg-white border border-gray-200 rounded-lg shadow-lg">
          {results.map((o) => (
            <button type="button" key={o.label} onMouseDown={(e) => e.preventDefault()}
              onClick={() => { onPick(o); setAdded(o.label); }}
              className="w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-cloud border-b border-gray-50 last:border-0">
              <span className="text-sm text-navy truncate">{o.label}</span>
              <span className="text-sm font-semibold text-navy whitespace-nowrap">{o.price != null ? peso(o.price) : '—'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function OrderModal({ order, resellers, defaultResellerId, onClose, onSaved }) {
  const editing = Boolean(order);
  const [form, setForm] = useState(() => ({
    reseller_id: order?.reseller_id || defaultResellerId || '',
    order_date: order?.order_date || new Date().toISOString().slice(0, 10),
    status: order?.status || 'pending',
    notes: order?.notes || '',
  }));
  const [orderDiscount, setOrderDiscount] = useState(order?.order_discount ?? 0);
  const [deliveryCharge, setDeliveryCharge] = useState(order?.delivery_charge ?? 0);
  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(editing);
  const [products, setProducts] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // POS catalog — reseller items can pick the same products at the same price.
  useEffect(() => { api.get('/store/products').then(setProducts).catch(() => {}); }, []);
  const productOptions = useMemo(() => {
    const priceOf = (prices) => { const v = Object.values(prices || {}).find((x) => x != null); return v != null ? Number(v) : null; };
    const opts = [];
    products.forEach((p) => {
      if (p.uniform) {
        // Sellable uniform → SRP price, drawn from live stock (per size).
        const u = p.uniform;
        if (u.tracks_size) {
          Object.entries(u.stock_by_size || {}).forEach(([sz, q]) => opts.push({ label: `${p.name} — ${sz} (${q} in stock)`, desc: `${p.name} — ${sz}`, price: u.srp, product_id: p.id, size: sz }));
        } else if (u.stock > 0) {
          opts.push({ label: `${p.name} (${u.stock} in stock)`, desc: p.name, price: u.srp, product_id: p.id, size: null });
        }
        return;
      }
      const base = priceOf(p.prices);
      if (p.variants?.length) p.variants.forEach((v) => opts.push({ label: `${p.name} — ${v.name}`, desc: `${p.name} — ${v.name}`, price: v.price != null ? Number(v.price) : base, product_id: p.id, size: null }));
      else opts.push({ label: p.name, desc: p.name, price: base, product_id: p.id, size: null });
    });
    return opts;
  }, [products]);
  // Load the full order (with items) when editing.
  useEffect(() => {
    if (!editing) return;
    api.get(`/reseller-orders/${order.id}`).then((full) => {
      setForm((f) => ({ ...f, reseller_id: full.reseller_id, order_date: full.order_date || f.order_date,
        status: full.status, notes: full.notes || '' }));
      setOrderDiscount(full.order_discount || 0);
      setDeliveryCharge(full.delivery_charge || 0);
      if (full.items?.length) {
        setItems(full.items.map((it) => ({ description: it.description || '', quantity: it.quantity, unit_price: it.unit_price, discount: it.discount, product_id: it.product_id || null, size: it.size || null })));
      } else if (Number(full.total_amount) > 0) {
        // Legacy order with no line items — seed one row so the total is preserved.
        const q = Number(full.quantity) || 1;
        setItems([{ description: full.description || '', quantity: q, unit_price: +(Number(full.total_amount) / q).toFixed(2), discount: 0 }]);
      }
      setLoadingItems(false);
    }).catch((e) => { setError(e.message); setLoadingItems(false); });
  }, [editing, order?.id]);

  const lineTotal = (it) => Math.max(0, (Number(it.quantity) || 0) * (Number(it.unit_price) || 0) - (Number(it.discount) || 0));
  const subtotal = items.reduce((a, it) => a + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0), 0);
  const lineDisc = items.reduce((a, it) => a + (Number(it.discount) || 0), 0);
  const total = Math.max(0, subtotal - lineDisc - (Number(orderDiscount) || 0)) + (Number(deliveryCharge) || 0);

  const setItem = (i, field, val) => setItems((arr) => arr.map((it, idx) => (idx === i ? { ...it, [field]: val } : it)));
  const addItem = () => setItems((arr) => [...arr, blankItem()]);
  const removeItem = (i) => setItems((arr) => arr.filter((_, idx) => idx !== i));
  // Add a product chosen from the searchable picker; bump qty if it is already in the list.
  const addProductLine = (o) => setItems((arr) => {
    const i = arr.findIndex((it) => it.product_id != null && it.product_id === o.product_id && (it.size || null) === (o.size || null));
    if (i >= 0) return arr.map((it, idx) => (idx === i ? { ...it, quantity: (Number(it.quantity) || 0) + 1 } : it));
    return [...arr, { description: o.desc || o.label, quantity: 1, unit_price: o.price ?? '', discount: 0, product_id: o.product_id ?? null, size: o.size ?? null }];
  });

  async function submit(e) {
    e.preventDefault();
    if (!form.reseller_id) { setError('Please choose a reseller'); return; }
    const clean = items.filter((it) => (it.description || '').trim() || Number(it.quantity) || Number(it.unit_price));
    if (!clean.length) { setError('Add at least one item'); return; }
    setBusy(true); setError('');
    try {
      const payload = {
        ...form,
        reseller_id: Number(form.reseller_id),
        order_discount: Number(orderDiscount) || 0,
        delivery_charge: Number(deliveryCharge) || 0,
        items: clean.map((it) => ({ description: it.description, quantity: Number(it.quantity) || 0, unit_price: Number(it.unit_price) || 0, discount: Number(it.discount) || 0, product_id: it.product_id || null, size: it.size || null })),
      };
      if (editing) await api.put(`/reseller-orders/${order.id}`, payload);
      else await api.post('/reseller-orders', payload);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title={editing ? 'Edit Order' : 'New Reseller Order'} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Reseller" required>
            <Select value={form.reseller_id} onChange={(e) => setForm({ ...form, reseller_id: e.target.value })}>
              <option value="">— Select —</option>
              {resellers.map((r) => <option key={r.id} value={r.id}>{r.company ? `${r.company} — ${r.name}` : r.name}</option>)}
            </Select>
          </Field>
          <Field label="Order date"><Input type="date" value={form.order_date || ''} onChange={(e) => setForm({ ...form, order_date: e.target.value })} /></Field>
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {Object.entries(ORDER_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>
        </div>

        {/* POS-style line-item editor: search a product to add, then fine-tune each row */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Items</div>
            <Button type="button" variant="outline" className="py-1 px-2 text-xs" onClick={addItem}>+ Add custom item</Button>
          </div>
          {loadingItems ? <Spinner /> : (
            <div className="space-y-2">
              {/* Searchable product picker (POS-style) */}
              <ProductPicker options={productOptions} onPick={addProductLine} />

              {items.length === 0 ? (
                <div className="text-center text-sm text-gray-400 border border-dashed border-gray-200 rounded-lg py-6">
                  Search a product above to add it, or use “+ Add custom item”.
                </div>
              ) : (
                <>
                  <div className="hidden sm:grid grid-cols-12 gap-2 text-[11px] uppercase tracking-wide text-gray-400 px-1">
                    <div className="col-span-5">Description</div>
                    <div className="col-span-2 text-right">Qty</div>
                    <div className="col-span-2 text-right">Unit ₱</div>
                    <div className="col-span-2 text-right">Disc ₱</div>
                    <div className="col-span-1 text-right">Total</div>
                  </div>
                  {items.map((it, i) => (
                    <div key={i} className="border border-gray-100 rounded-lg p-2">
                      <div className="grid grid-cols-12 gap-2 items-center">
                        <Input className="col-span-12 sm:col-span-5" placeholder="Item description" value={it.description} onChange={(e) => setItem(i, 'description', e.target.value)} />
                        <Input className="col-span-3 sm:col-span-2 !text-right" type="number" min="0" placeholder="Qty" value={it.quantity} onChange={(e) => setItem(i, 'quantity', e.target.value)} />
                        <Input className="col-span-3 sm:col-span-2 !text-right" type="number" min="0" step="0.01" placeholder="Unit" value={it.unit_price} onChange={(e) => setItem(i, 'unit_price', e.target.value)} />
                        <Input className="col-span-3 sm:col-span-2 !text-right" type="number" min="0" step="0.01" placeholder="Disc" value={it.discount} onChange={(e) => setItem(i, 'discount', e.target.value)} />
                        <div className="col-span-2 sm:col-span-1 text-right text-sm font-semibold text-navy whitespace-nowrap">{peso(lineTotal(it))}</div>
                      </div>
                      <div className="text-right mt-1">
                        <button type="button" onClick={() => removeItem(i)} className="text-[11px] text-red-400 hover:text-red-600">✕ remove item</button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        {/* Totals */}
        <div className="flex justify-end">
          <div className="w-full sm:w-72 text-sm space-y-1.5 bg-cloud rounded-xl p-3">
            <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{peso(subtotal)}</span></div>
            {lineDisc > 0 && <div className="flex justify-between text-gray-400 text-xs"><span>Line discounts</span><span>− {peso(lineDisc)}</span></div>}
            <div className="flex items-center justify-between gap-2">
              <span className="text-gray-600">Order discount</span>
              <input type="number" min="0" step="0.01" value={orderDiscount} onChange={(e) => setOrderDiscount(e.target.value)}
                className="w-24 text-right border border-gray-200 rounded px-2 py-1" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-gray-600">Delivery charge</span>
              <input type="number" min="0" step="0.01" value={deliveryCharge} onChange={(e) => setDeliveryCharge(e.target.value)}
                className="w-24 text-right border border-gray-200 rounded px-2 py-1" />
            </div>
            <div className="flex justify-between font-extrabold text-navy text-base border-t border-gray-200 pt-1"><span>Total</span><span>{peso(total)}</span></div>
          </div>
        </div>

        <Field label="Order notes"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" type="button" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Order detail modal — payments list + add payment + edit/delete
// ---------------------------------------------------------------------------
function OrderDetailModal({ orderId, isAdmin, onClose, onChanged, onEdit }) {
  const [order, setOrder] = useState(null);
  const [adding, setAdding] = useState(false);
  const [pay, setPay] = useState({ amount: '', method: 'cash', reference: '', receipt_url: '', paid_on: new Date().toISOString().slice(0, 10) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);

  async function load() {
    try { setOrder(await api.get(`/reseller-orders/${orderId}`)); } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); }, [orderId]);

  async function addPayment(e) {
    e.preventDefault();
    if (!pay.amount || Number(pay.amount) <= 0) { setError('Enter a positive amount'); return; }
    const receipt = (pay.receipt_url || '').trim();
    if (receipt && !isDriveUrl(receipt)) { setError('Receipt link must be a Google Drive link (drive.google.com or docs.google.com).'); return; }
    setBusy(true); setError('');
    try {
      await api.post(`/reseller-orders/${orderId}/payments`, { ...pay, receipt_url: receipt, amount: Number(pay.amount) });
      setAdding(false); setPay({ amount: '', method: 'cash', reference: '', receipt_url: '', paid_on: new Date().toISOString().slice(0, 10) });
      await load(); onChanged?.();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function removeOrder() {
    setBusy(true);
    try { await api.del(`/reseller-orders/${orderId}`); onChanged?.(); onClose(); }
    catch (e) { setError(e.message); setBusy(false); }
  }

  if (!order) return <Modal title="Order" onClose={onClose}><Spinner /></Modal>;

  return (
    <Modal title={`Order · ${order.reseller_company || order.reseller_name}`} onClose={onClose} wide>
      <div className="space-y-4">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <div className="flex items-center gap-2 flex-wrap text-sm">
          <OrderStatusBadge status={order.status} />
          <span className="text-gray-400">· {fmtDate(order.order_date)}</span>
          {order.quantity ? <span className="text-gray-400">· {order.quantity} pcs</span> : null}
        </div>
        {order.description && <p className="text-sm text-gray-700 bg-cloud rounded-lg p-3 whitespace-pre-wrap">{order.description}</p>}

        {order.items?.length > 0 && (
          <div className="overflow-x-auto border border-gray-100 rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-cloud text-left text-gray-600">
                <tr>
                  <th className="px-3 py-2 font-semibold">Item</th>
                  <th className="px-3 py-2 font-semibold text-right">Qty</th>
                  <th className="px-3 py-2 font-semibold text-right">Unit</th>
                  <th className="px-3 py-2 font-semibold text-right">Disc</th>
                  <th className="px-3 py-2 font-semibold text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {order.items.map((it) => (
                  <tr key={it.id}>
                    <td className="px-3 py-2">{it.description || '—'}</td>
                    <td className="px-3 py-2 text-right">{it.quantity}</td>
                    <td className="px-3 py-2 text-right">{peso(it.unit_price)}</td>
                    <td className="px-3 py-2 text-right text-red-500">{it.discount > 0 ? `− ${peso(it.discount)}` : '—'}</td>
                    <td className="px-3 py-2 text-right font-semibold text-navy">{peso(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
              {(Number(order.order_discount) > 0 || Number(order.delivery_charge) > 0) && (
                <tfoot>
                  {Number(order.order_discount) > 0 && (
                    <tr className="text-gray-500"><td className="px-3 py-2" colSpan={4}>Order discount</td><td className="px-3 py-2 text-right text-red-500">− {peso(order.order_discount)}</td></tr>
                  )}
                  {Number(order.delivery_charge) > 0 && (
                    <tr className="text-gray-500"><td className="px-3 py-2" colSpan={4}>🚚 Delivery charge</td><td className="px-3 py-2 text-right text-navy">+ {peso(order.delivery_charge)}</td></tr>
                  )}
                </tfoot>
              )}
            </table>
          </div>
        )}

        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl p-3 bg-cloud"><div className="text-xs text-gray-400 uppercase">Total</div><div className="text-lg font-bold text-navy">{peso(order.total_amount)}</div></div>
          <div className="rounded-xl p-3 bg-emerald-50 border border-emerald-200"><div className="text-xs text-emerald-700 uppercase">Paid</div><div className="text-lg font-bold text-emerald-800">{peso(order.total_paid)}</div></div>
          <div className={`rounded-xl p-3 ${order.balance > 0 ? 'bg-red-50 border border-red-200' : 'bg-gray-50 border border-gray-200'}`}><div className={`text-xs uppercase ${order.balance > 0 ? 'text-red-600' : 'text-gray-400'}`}>Balance</div><div className={`text-lg font-bold ${order.balance > 0 ? 'text-red-600' : 'text-gray-500'}`}>{peso(order.balance > 0 ? order.balance : 0)}</div></div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Payments</div>
            {order.status !== 'cancelled' && order.balance > 0 && !adding && (
              <Button variant="gold" className="py-1.5 px-3 text-xs" onClick={() => setAdding(true)}>+ Add Payment</Button>
            )}
          </div>
          {adding && (
            <form onSubmit={addPayment} className="rounded-lg border border-gray-200 p-3 mb-2 grid grid-cols-2 gap-2">
              <Field label="Amount (₱)"><Input autoFocus type="number" step="0.01" min="0" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
              <Field label="Date"><Input type="date" value={pay.paid_on} onChange={(e) => setPay({ ...pay, paid_on: e.target.value })} /></Field>
              <Field label="Method">
                <Select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                  {PAYMENT_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                </Select>
              </Field>
              <Field label="Reference"><Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field>
              <div className="col-span-2">
                <Field label="Receipt link (Google Drive only)">
                  <Input type="url" value={pay.receipt_url} onChange={(e) => setPay({ ...pay, receipt_url: e.target.value })} placeholder="https://drive.google.com/…" />
                </Field>
              </div>
              <div className="col-span-2 flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
                <Button variant="gold" disabled={busy}>Save Payment</Button>
              </div>
            </form>
          )}
          {order.payments.length === 0 ? (
            <p className="text-sm text-gray-400">No payments recorded yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {order.payments.map((p) => (
                <li key={p.id} className="flex items-center justify-between py-2 text-sm">
                  <div>
                    <span className="font-semibold text-emerald-700">{peso(p.amount)}</span>
                    <span className="text-gray-500"> · {PAYMENT_METHOD_LABEL[p.method] || p.method}</span>
                    {p.reference && <span className="text-gray-400"> · {p.reference}</span>}
                    {p.receipt_url && <a href={p.receipt_url} target="_blank" rel="noreferrer" className="text-navy font-medium hover:underline ml-1">· 🧾 Receipt</a>}
                  </div>
                  <span className="text-xs text-gray-400">{fmtDate(p.paid_on)}{p.recorded_by_name ? ` · ${p.recorded_by_name}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex justify-between gap-2 pt-2 border-t border-gray-100">
          {isAdmin ? (
            <Button variant="ghost" className="text-red-600" onClick={() => setConfirmDel(true)}>🗑 Delete order</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => { onEdit(order); onClose(); }}>✏️ Edit</Button>
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
      </div>
      {confirmDel && (
        <ConfirmDialog title="Delete this order?" message="This removes the order and its payments. This cannot be undone."
          confirmLabel="Delete order" busy={busy} onConfirm={removeOrder} onClose={() => setConfirmDel(false)} />
      )}
    </Modal>
  );
}

// ===========================================================================
// MAIN PAGE
// ===========================================================================
export default function Resellers() {
  const { isAdmin } = useAuth();
  const [tab, setTab] = useState('dashboard');
  const [resellers, setResellers] = useState([]);
  const [orders, setOrders] = useState([]);
  const [summary, setSummary] = useState(null);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);

  // modals
  const [showReseller, setShowReseller] = useState(false);
  const [editReseller, setEditReseller] = useState(null);
  const [delReseller, setDelReseller] = useState(null);
  const [showOrder, setShowOrder] = useState(false);
  const [editOrder, setEditOrder] = useState(null);
  const [detailOrderId, setDetailOrderId] = useState(null);

  // directory filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [regionFilter, setRegionFilter] = useState('');
  // orders filters
  const [ordReseller, setOrdReseller] = useState('');
  const [ordStatus, setOrdStatus] = useState('');

  function loadResellers() { return api.get('/resellers').then(setResellers).catch(() => {}); }
  function loadOrders() { return api.get('/reseller-orders').then(setOrders).catch(() => {}); }
  function loadSummary() { return api.get('/resellers/dashboard').then(setSummary).catch(() => {}); }
  function loadAreas() { api.get('/areas').then(setAreas).catch(() => {}); }
  function reloadAll() { loadResellers(); loadOrders(); loadSummary(); }

  useEffect(() => {
    Promise.all([loadResellers(), loadOrders(), loadSummary()]).finally(() => setLoading(false));
    loadAreas();
  }, []);

  const regionOptions = useMemo(
    () => orderRegions([...resellers.map((r) => r.region).filter(Boolean)]),
    [resellers]
  );

  const filteredResellers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return resellers.filter((r) => {
      if (statusFilter && r.status !== statusFilter) return false;
      if (regionFilter && r.region !== regionFilter) return false;
      if (!q) return true;
      return [r.name, r.company, r.contact, r.messenger_name, r.region, r.province].some((v) => (v || '').toLowerCase().includes(q));
    });
  }, [resellers, search, statusFilter, regionFilter]);

  const filteredOrders = useMemo(() => orders.filter((o) => {
    if (ordReseller && String(o.reseller_id) !== String(ordReseller)) return false;
    if (ordStatus && o.status !== ordStatus) return false;
    return true;
  }), [orders, ordReseller, ordStatus]);

  if (loading) return <Spinner />;

  const TABS = [
    { key: 'dashboard', label: '📊 Dashboard Summary' },
    { key: 'orders', label: '🧾 Orders / Payments' },
    { key: 'directory', label: '🤝 Resellers Directory' },
  ];

  return (
    <div>
      <div className="flex items-center justify-between mb-5 flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-navy">Resellers</h1>
          <p className="text-gray-500 text-sm">{resellers.length} reseller{resellers.length !== 1 ? 's' : ''} · {orders.length} order{orders.length !== 1 ? 's' : ''}</p>
        </div>
        <div className="flex gap-2">
          {tab === 'directory' && <Button variant="gold" onClick={() => setShowReseller(true)}>+ New Reseller</Button>}
          {tab === 'orders' && <Button variant="gold" onClick={() => { setEditOrder(null); setShowOrder(true); }} disabled={!resellers.length}>+ New Order</Button>}
        </div>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 mb-6 bg-gray-100 rounded-xl p-1 w-full sm:w-auto sm:inline-flex overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-4 py-2 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${tab === t.key ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-navy'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'dashboard' && <DashboardTab summary={summary} onOpenOrder={setDetailOrderId} />}

      {tab === 'orders' && (
        <OrdersTab orders={filteredOrders} resellers={resellers}
          ordReseller={ordReseller} setOrdReseller={setOrdReseller} ordStatus={ordStatus} setOrdStatus={setOrdStatus}
          onOpen={setDetailOrderId} />
      )}

      {tab === 'directory' && (
        <DirectoryTab resellers={filteredResellers} isAdmin={isAdmin}
          search={search} setSearch={setSearch} statusFilter={statusFilter} setStatusFilter={setStatusFilter}
          regionFilter={regionFilter} setRegionFilter={setRegionFilter} regionOptions={regionOptions}
          onEdit={(r) => setEditReseller(r)} onDelete={(r) => setDelReseller(r)}
          onViewOrders={(r) => { setOrdReseller(String(r.id)); setTab('orders'); }} />
      )}

      {/* Modals */}
      {(showReseller || editReseller) && (
        <ResellerModal reseller={editReseller} areas={areas}
          onClose={() => { setShowReseller(false); setEditReseller(null); }}
          onSaved={reloadAll} />
      )}
      {(showOrder || editOrder) && (
        <OrderModal order={editOrder} resellers={resellers} defaultResellerId={ordReseller}
          onClose={() => { setShowOrder(false); setEditOrder(null); }}
          onSaved={reloadAll} />
      )}
      {detailOrderId && (
        <OrderDetailModal orderId={detailOrderId} isAdmin={isAdmin}
          onClose={() => setDetailOrderId(null)} onChanged={reloadAll}
          onEdit={(o) => setEditOrder(o)} />
      )}
      {delReseller && (
        <ConfirmDialog title={`Delete ${delReseller.name}?`}
          message={`This permanently removes the reseller${delReseller.order_count ? ` and their ${delReseller.order_count} order(s) with all payments` : ''}. This cannot be undone.`}
          confirmLabel="Delete reseller"
          onConfirm={async () => { await api.del(`/resellers/${delReseller.id}`); setDelReseller(null); reloadAll(); }}
          onClose={() => setDelReseller(null)} />
      )}
    </div>
  );
}

// --- Tab 1: Dashboard ------------------------------------------------------
function Kpi({ label, value, tone = 'light' }) {
  const tones = {
    navy: 'bg-navy text-white', gold: 'bg-gold text-navy',
    green: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
    red: 'bg-red-50 text-red-700 border border-red-200',
    light: 'bg-white border border-gray-200 text-navy',
  };
  return (
    <div className={`rounded-xl p-5 ${tones[tone]}`}>
      <div className="text-2xl md:text-3xl font-extrabold">{value}</div>
      <div className="text-sm font-medium opacity-90 mt-1">{label}</div>
    </div>
  );
}

function DashboardTab({ summary, onOpenOrder }) {
  if (!summary) return <Empty>No data yet.</Empty>;
  const { resellers: rc, orders: ot, topResellers, recentOrders } = summary;
  const num = (n) => Number(n || 0).toLocaleString();
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <Kpi label="Active Resellers" value={`${num(rc.active)} / ${num(rc.total)}`} tone="navy" />
        <Kpi label="Total Orders" value={num(ot.count)} tone="light" />
        <Kpi label="Total Sales" value={peso(ot.totalSales)} tone="gold" />
        <Kpi label="Collected" value={peso(ot.totalPaid)} tone="green" />
        <Kpi label="Outstanding" value={peso(ot.outstanding)} tone="red" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="p-5">
          <h2 className="font-bold text-navy mb-4">🏆 Top Resellers by Sales</h2>
          {!topResellers.length ? <p className="text-sm text-gray-400">No sales yet.</p> : (
            <div className="space-y-2">
              {topResellers.map((r, i) => (
                <div key={r.id} className="flex items-center justify-between text-sm border-b border-gray-50 pb-2">
                  <span className="text-gray-700 font-medium truncate"><span className="text-gray-400 mr-1">{i + 1}.</span>{r.company || r.name}</span>
                  <span className="whitespace-nowrap"><span className="font-semibold text-navy">{peso(r.sales)}</span>
                    {r.balance > 0 && <span className="text-red-500 text-xs"> · {peso(r.balance)} due</span>}
                    <span className="text-gray-400 text-xs"> · {r.orders} ord</span></span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="font-bold text-navy mb-4">🕑 Recent Orders</h2>
          {!recentOrders.length ? <p className="text-sm text-gray-400">No orders yet.</p> : (
            <div className="divide-y divide-gray-50">
              {recentOrders.map((o) => (
                <button key={o.id} onClick={() => onOpenOrder(o.id)} className="w-full flex items-center justify-between py-2 text-sm text-left hover:bg-cloud rounded px-1">
                  <span className="truncate flex-1 min-w-0">
                    <span className="text-gray-700">{o.reseller_name}</span>
                    <span className="text-gray-400"> · {fmtDate(o.order_date)}</span>
                  </span>
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <PayBadge total={o.total_amount} paid={o.total_paid} />
                    <span className="font-semibold text-navy">{peso(o.total_amount)}</span>
                    <OrderStatusBadge status={o.status} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

// --- Tab 2: Orders / Payments ----------------------------------------------
function OrdersTab({ orders, resellers, ordReseller, setOrdReseller, ordStatus, setOrdStatus, onOpen }) {
  const totals = orders.reduce((a, o) => {
    a.total += Number(o.total_amount) || 0; a.paid += Number(o.total_paid) || 0; return a;
  }, { total: 0, paid: 0 });
  return (
    <div>
      <Card className="p-4 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select value={ordReseller} onChange={(e) => setOrdReseller(e.target.value)}>
            <option value="">All resellers</option>
            {resellers.map((r) => <option key={r.id} value={r.id}>{r.company ? `${r.company} — ${r.name}` : r.name}</option>)}
          </Select>
          <Select value={ordStatus} onChange={(e) => setOrdStatus(e.target.value)}>
            <option value="">All statuses</option>
            {Object.entries(ORDER_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
        </div>
      </Card>

      {orders.length === 0 ? <Empty>No orders match. Create one with “+ New Order”.</Empty> : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-navy text-white text-left">
                <tr>
                  <th className="px-4 py-3 font-semibold">Reseller</th>
                  <th className="px-4 py-3 font-semibold">Date</th>
                  <th className="px-4 py-3 font-semibold">Description</th>
                  <th className="px-4 py-3 font-semibold text-right">Total</th>
                  <th className="px-4 py-3 font-semibold text-right">Paid</th>
                  <th className="px-4 py-3 font-semibold text-right">Balance</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {orders.map((o) => (
                  <tr key={o.id} className="hover:bg-cloud cursor-pointer" onClick={() => onOpen(o.id)}>
                    <td className="px-4 py-3 font-medium text-navy whitespace-nowrap">{o.reseller_company || o.reseller_name}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{fmtDate(o.order_date)}</td>
                    <td className="px-4 py-3 max-w-[220px] truncate text-gray-600">{o.description || '—'}</td>
                    <td className="px-4 py-3 text-right font-medium text-navy whitespace-nowrap">{peso(o.total_amount)}</td>
                    <td className="px-4 py-3 text-right text-emerald-700 whitespace-nowrap">{peso(o.total_paid)}</td>
                    <td className={`px-4 py-3 text-right whitespace-nowrap font-medium ${o.balance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{peso(o.balance > 0 ? o.balance : 0)}</td>
                    <td className="px-4 py-3"><OrderStatusBadge status={o.status} /></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-cloud font-bold text-navy">
                  <td className="px-4 py-3" colSpan={3}>Totals ({orders.length})</td>
                  <td className="px-4 py-3 text-right">{peso(totals.total)}</td>
                  <td className="px-4 py-3 text-right text-emerald-700">{peso(totals.paid)}</td>
                  <td className="px-4 py-3 text-right text-red-600">{peso(Math.max(totals.total - totals.paid, 0))}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

// --- Tab 3: Directory ------------------------------------------------------
function DirectoryTab({ resellers, isAdmin, search, setSearch, statusFilter, setStatusFilter, regionFilter, setRegionFilter, regionOptions, onEdit, onDelete, onViewOrders }) {
  const [view, setView] = useState(() => localStorage.getItem('efs_resellers_view') || 'cards');
  const setViewPersist = (v) => { setView(v); localStorage.setItem('efs_resellers_view', v); };
  return (
    <div>
      <Card className="p-4 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input placeholder="🔍 Search name, company, contact…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
          <Select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
            <option value="">All regions</option>
            {regionOptions.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </div>
      </Card>

      {/* View toggle: cards ⇆ rows/table */}
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <span className="text-xs text-gray-400">{resellers.length} reseller{resellers.length !== 1 ? 's' : ''}</span>
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-sm">
          <button onClick={() => setViewPersist('cards')}
            className={`px-3 py-1.5 font-medium ${view === 'cards' ? 'bg-navy text-white' : 'bg-white text-gray-500 hover:bg-cloud'}`}>▦ Cards</button>
          <button onClick={() => setViewPersist('table')}
            className={`px-3 py-1.5 font-medium border-l border-gray-200 ${view === 'table' ? 'bg-navy text-white' : 'bg-white text-gray-500 hover:bg-cloud'}`}>☰ Rows</button>
        </div>
      </div>

      {resellers.length === 0 ? <Empty>No resellers yet. Add one with “+ New Reseller”.</Empty> : view === 'table' ? (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-navy text-white text-left">
                <tr>
                  {['Reseller', 'Contact', 'Location', 'Status', 'Orders', 'Sales', 'Balance', ''].map((h) => (
                    <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {resellers.map((r) => (
                  <tr key={r.id} className="hover:bg-cloud">
                    <td className="px-4 py-3">
                      <button onClick={() => onViewOrders(r)} className="font-semibold text-navy hover:underline text-left" title="View orders">{r.company || r.name}</button>
                      {r.company && <div className="text-xs text-gray-500">{r.name}</div>}
                    </td>
                    <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                      {r.contact || <span className="text-gray-300">—</span>}
                      {r.messenger_name && <div className="text-xs text-gray-400">💬 {r.messenger_name}</div>}
                    </td>
                    <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{[r.province, r.region].filter(Boolean).join(', ') || <span className="text-gray-300">—</span>}</td>
                    <td className="px-4 py-3">
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${r.status === 'active' ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'}`}>{r.status === 'active' ? 'Active' : 'Inactive'}</span>
                    </td>
                    <td className="px-4 py-3 text-center font-bold text-navy">{r.order_count}</td>
                    <td className="px-4 py-3 whitespace-nowrap font-medium text-navy">{peso(r.total_sales)}</td>
                    <td className={`px-4 py-3 whitespace-nowrap font-medium ${r.balance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{peso(r.balance > 0 ? r.balance : 0)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <button onClick={() => onViewOrders(r)} className="text-xs font-medium text-navy hover:underline">🧾</button>
                      <button onClick={() => onEdit(r)} className="text-xs font-medium text-navy hover:underline ml-2">✏️</button>
                      {isAdmin && <button onClick={() => onDelete(r)} className="text-xs font-medium text-red-600 hover:text-red-700 ml-2">🗑</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {resellers.map((r) => (
            <Card key={r.id} className="p-5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-navy truncate">{r.company || r.name}</div>
                  {r.company && <div className="text-sm text-gray-500 truncate">{r.name}</div>}
                </div>
                <span className={`shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full ${r.status === 'active' ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-500'}`}>
                  {r.status === 'active' ? 'Active' : 'Inactive'}
                </span>
              </div>
              <div className="mt-3 space-y-1 text-sm text-gray-600">
                {r.contact && <div>📞 {r.contact}</div>}
                {r.messenger_name && <div>💬 {r.messenger_name}</div>}
                {(r.region || r.province) && <div>📍 {[r.province, r.region].filter(Boolean).join(', ')}</div>}
                {Number(r.commission_rate) > 0 && <div>💸 {Number(r.commission_rate)}% commission</div>}
              </div>
              <div className="mt-3 pt-3 border-t border-gray-100 grid grid-cols-3 gap-2 text-center">
                <div><div className="text-xs text-gray-400">Orders</div><div className="font-bold text-navy">{r.order_count}</div></div>
                <div><div className="text-xs text-gray-400">Sales</div><div className="font-bold text-navy text-sm">{peso(r.total_sales)}</div></div>
                <div><div className="text-xs text-gray-400">Balance</div><div className={`font-bold text-sm ${r.balance > 0 ? 'text-red-600' : 'text-gray-400'}`}>{peso(r.balance > 0 ? r.balance : 0)}</div></div>
              </div>
              {r.notes && <div className="mt-3 text-xs text-gray-500 bg-cloud rounded-lg p-2 whitespace-pre-wrap">{r.notes}</div>}
              <div className="mt-3 flex items-center gap-3">
                <button onClick={() => onViewOrders(r)} className="text-xs font-medium text-navy hover:underline">🧾 Orders</button>
                <button onClick={() => onEdit(r)} className="text-xs font-medium text-navy hover:underline">✏️ Edit</button>
                {isAdmin && <button onClick={() => onDelete(r)} className="text-xs font-medium text-red-600 hover:text-red-700 ml-auto">🗑 Delete</button>}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
