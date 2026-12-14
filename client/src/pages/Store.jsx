import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { peso, fmtDate, fmtDateTime, PAYMENT_METHODS, PAYMENT_METHOD_LABEL, SIZED_CATEGORIES, canonSize } from '../constants';
import { useAuth } from '../auth';
import { Card, Spinner, Button, Modal, Field, Input, Textarea, Select, ConfirmDialog , PageHeader } from '../components';
import CategoryManager from '../CategoryManager';

const UOMS = ['pcs', 'box', 'pack', 'dozen', 'set', 'pair', 'kg', 'g', 'liter', 'meter', 'yard', 'roll'];

function StatusBadge({ status }) {
  const active = status !== 'inactive';
  return (
    <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${active ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-200 text-gray-500'}`}>
      {active ? 'Active' : 'Inactive'}
    </span>
  );
}

// ===========================================================================
// POS — checkout (modern tile layout, live inventory stock)
// ===========================================================================

// Display name — for inventory-linked products, show the inventory item's name
// (e.g. "MCGI Cares Blue Collar Honeycomb") instead of the POS product name.
function dispName(p) { return p.stock?.item_name || p.name; }
// Stock available for a product (+ optional size), or null when not tracked.
function stockAvail(p, size) {
  if (!p.stock) return null;
  if (p.stock.tracks_size) return size ? (p.stock.by_size?.[size] ?? 0) : p.stock.total;
  return p.stock.total;
}
// Small coloured stock pill.
function StockPill({ n, className = '' }) {
  if (n == null) return null;
  const tone = n <= 0 ? 'bg-red-100 text-red-700' : n <= 10 ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700';
  const label = n <= 0 ? 'Out' : `${n} left`;
  return <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${tone} ${className}`}>{label}</span>;
}
// Square product thumbnail — photo if available, else initials placeholder.
function Thumb({ src, name }) {
  const initials = (name || '?').replace(/[^A-Za-z0-9 ]/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '•';
  if (src) return <img src={src} alt="" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} />;
  return <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-navy to-navy-light text-white font-extrabold text-lg">{initials}</div>;
}

function POS({ stores, products, onSold }) {
  const activeStores = stores.filter((s) => s.is_active);
  const [storeId, setStoreId] = useState(activeStores[0]?.id ? String(activeStores[0].id) : '');
  const [search, setSearch] = useState('');
  const [cat, setCat] = useState('');
  const [cart, setCart] = useState([]); // { key, product_id, variant_id, size, name, sku, unit_price, qty, discount, max }
  const [picking, setPicking] = useState(null); // product whose variant/size picker is open
  const [customer, setCustomer] = useState('');
  const [method, setMethod] = useState('cash');
  const [orderDiscount, setOrderDiscount] = useState('');
  const [discountNote, setDiscountNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [lastSaleId, setLastSaleId] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);

  // Changing store resets the cart (prices differ per store).
  function pickStore(v) { setStoreId(v); setCart([]); setDone(''); setOrderDiscount(''); setDiscountNote(''); }

  const active = useMemo(() => products.filter((p) => (p.status || 'active') !== 'inactive'), [products]);
  const categories = useMemo(() => [...new Set(active.map((p) => p.category).filter(Boolean))].sort(), [active]);
  const shown = active.filter((p) => {
    if (cat && p.category !== cat) return false;
    if (!search) return true;
    return `${p.name} ${p.stock?.item_name || ''} ${p.sku || ''} ${p.category || ''}`.toLowerCase().includes(search.toLowerCase());
  });

  const priceFor = (p) => p.prices?.[storeId];
  const variantPrice = (p, v) => (v.price != null ? v.price : priceFor(p));
  // Effective price list for tile display.
  function priceRange(p) {
    if (p.uniform) return [p.uniform.srp, p.uniform.srp];
    if (p.variants?.length) {
      const vals = p.variants.map((v) => variantPrice(p, v)).filter((x) => x != null);
      if (!vals.length) return [null, null];
      return [Math.min(...vals), Math.max(...vals)];
    }
    const pr = priceFor(p);
    return [pr, pr];
  }
  function priceLabel(p) {
    const [lo, hi] = priceRange(p);
    if (lo == null) return 'no price';
    return lo === hi ? peso(lo) : `${peso(lo)}–${peso(hi)}`;
  }
  // Does a tap on this tile need a size/variant picker?
  const needsPicker = (p) => (p.variants?.length > 0) || (p.uniform?.tracks_size);
  const tileStock = (p) => (p.stock ? p.stock.total : (p.uniform ? p.uniform.stock : null));

  function pushLine({ product_id, variant_id, size, name, sku, unit_price, max }) {
    if (unit_price == null) { setError('That item has no price set.'); return; }
    setError(''); setDone('');
    const key = `${product_id}:${variant_id || ''}:${size || ''}`;
    setCart((c) => {
      const i = c.findIndex((l) => l.key === key);
      if (i >= 0) {
        const n = [...c];
        const cap = max == null ? Infinity : max;
        n[i] = { ...n[i], qty: Math.min(n[i].qty + 1, cap) };
        return n;
      }
      return [...c, { key, product_id, variant_id: variant_id || null, size: size || null, name, sku: sku || null, unit_price, qty: 1, discount: 0, max: max == null ? null : max }];
    });
  }

  // Tap a product tile.
  function onTileClick(p) {
    if (needsPicker(p)) { setPicking(p); return; }
    // Simple product (optionally stock-tracked, non-sized).
    const avail = stockAvail(p, null);
    if (avail != null && avail <= 0) { setError(`${dispName(p)} is out of stock.`); return; }
    pushLine({ product_id: p.id, name: dispName(p), sku: p.sku, unit_price: priceFor(p) ?? p.uniform?.srp, max: avail });
  }
  // Pick a variant (and its mapped size) from the picker.
  function pickVariant(p, v) {
    const size = p.stock?.tracks_size ? canonSize(v.name) : null;
    const avail = stockAvail(p, size);
    if (avail != null && avail <= 0) return;
    pushLine({ product_id: p.id, variant_id: v.id, size, name: `${dispName(p)} — ${v.name}`, sku: v.sku || p.sku, unit_price: variantPrice(p, v), max: avail });
  }
  // Pick a size for a legacy SRP uniform.
  function pickUniformSize(p, size) {
    const avail = p.uniform?.stock_by_size?.[size] ?? 0;
    if (avail <= 0) return;
    pushLine({ product_id: p.id, size, name: `${dispName(p)} — ${size}`, sku: p.sku, unit_price: p.uniform.srp, max: avail });
  }

  function setQty(idx, qty) {
    setCart((c) => c.map((l, i) => {
      if (i !== idx) return l;
      const cap = l.max == null ? Infinity : l.max;
      return { ...l, qty: Math.max(1, Math.min(Math.round(qty) || 1, cap)) };
    }));
  }
  const setDisc = (idx, v) => setCart((c) => c.map((l, i) => (i === idx ? { ...l, discount: Math.max(0, Number(v) || 0) } : l)));
  const removeLine = (idx) => setCart((c) => c.filter((_, i) => i !== idx));

  const subtotal = cart.reduce((a, l) => a + l.qty * l.unit_price, 0);
  const lineDisc = cart.reduce((a, l) => a + (Number(l.discount) || 0), 0);
  const discTotal = lineDisc + (Number(orderDiscount) || 0);
  const total = Math.max(0, subtotal - discTotal);
  const cartCount = cart.reduce((a, l) => a + l.qty, 0);

  async function checkout() {
    if (!storeId) { setError('Select a store first'); return; }
    if (!cart.length) { setError('Add at least one product'); return; }
    setBusy(true); setError('');
    try {
      const res = await api.post('/store/sales', {
        store_id: Number(storeId), customer_name: customer || null, payment_method: method,
        order_discount: Number(orderDiscount) || 0, discount_note: discountNote || null,
        items: cart.map((l) => ({ product_id: l.product_id, variant_id: l.variant_id || null, size: l.size || null, qty: Number(l.qty), unit_price: l.unit_price, discount: Number(l.discount) || 0 })),
      });
      setCart([]); setCustomer(''); setOrderDiscount(''); setDiscountNote('');
      setDone(`Sale #${res.id} completed — ${peso(res.total)}. It's now in the sales report.`);
      setLastSaleId(res.id);
      onSold?.();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  if (activeStores.length === 0) {
    return <Card className="p-8 text-center text-gray-500">No active stores yet. Add one in the <b>Products</b> tab → Manage Stores.</Card>;
  }

  return (
    <div className="grid lg:grid-cols-5 gap-4 items-start">
      {/* Catalog */}
      <div className="lg:col-span-3 space-y-3">
        <div className="flex gap-2 flex-wrap items-end">
          <label className="block">
            <span className="block text-xs font-semibold text-gray-500 mb-1">Store</span>
            <Select value={storeId} onChange={(e) => pickStore(e.target.value)}>
              {activeStores.map((s) => <option key={s.id} value={s.id}>{s.name}{s.location ? ` · ${s.location}` : ''}</option>)}
            </Select>
          </label>
          <label className="block flex-1 min-w-[180px]">
            <span className="block text-xs font-semibold text-gray-500 mb-1">Search</span>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="🔍 Name, SKU, category…" />
          </label>
        </div>

        {/* Category chips */}
        {categories.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {['', ...categories].map((c) => (
              <button key={c || 'all'} onClick={() => setCat(c)}
                className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition ${cat === c ? 'bg-navy text-white border-navy' : 'bg-white text-gray-600 border-gray-300 hover:border-navy'}`}>
                {c || 'All'}
              </button>
            ))}
          </div>
        )}

        {/* Product grid */}
        {shown.length === 0 ? (
          <Card className="p-10 text-center text-gray-400 text-sm">No products found.</Card>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {shown.map((p) => {
              const img = p.stock?.image_url || null;
              const stk = tileStock(p);
              const out = stk != null && stk <= 0;
              const multi = needsPicker(p);
              return (
                <button key={p.id} onClick={() => onTileClick(p)} disabled={out}
                  className={`group text-left rounded-2xl border bg-white overflow-hidden transition shadow-sm ${out ? 'opacity-55 cursor-not-allowed border-gray-200' : 'border-gray-200 hover:border-gold hover:shadow-md active:scale-[.98]'}`}>
                  <div className="relative aspect-square bg-cloud">
                    <Thumb src={img} name={dispName(p)} />
                    {stk != null && <StockPill n={stk} className="absolute top-1.5 right-1.5 shadow-sm" />}
                    {multi && !out && <span className="absolute bottom-1.5 left-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white/90 text-navy shadow-sm">Choose size</span>}
                  </div>
                  <div className="p-2.5">
                    <div className="font-semibold text-navy text-sm leading-tight line-clamp-2 min-h-[2.4em]">{dispName(p)}</div>
                    <div className="mt-1 flex items-center justify-between gap-1">
                      <span className="font-bold text-navy text-sm">{priceLabel(p)}</span>
                      {p.category && <span className="text-[10px] text-gray-400 truncate">{p.category}</span>}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Cart */}
      <div className="lg:col-span-2 lg:sticky lg:top-4">
        <Card className="p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-navy">🧾 Current Sale</h2>
            {cartCount > 0 && <span className="text-xs font-semibold text-gray-400">{cartCount} item{cartCount !== 1 ? 's' : ''}</span>}
          </div>
          {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2 mb-2">{error}</div>}
          {done && (
            <div className="bg-green-50 text-green-700 text-sm rounded-lg px-3 py-2 mb-2">
              <div>{done}</div>
              {lastSaleId && (
                <button type="button" onClick={() => setShowReceipt(true)} className="mt-1 font-semibold text-navy hover:text-gold underline">
                  🧾 View / Print receipt
                </button>
              )}
            </div>
          )}
          {cart.length === 0 ? (
            <div className="text-gray-400 text-sm py-10 text-center">
              <div className="text-3xl mb-2">🛒</div>
              Tap a product to add it here.
            </div>
          ) : (
            <div className="space-y-2 mb-3 max-h-[46vh] overflow-y-auto pr-0.5">
              {cart.map((l, i) => (
                <div key={l.key} className="border border-gray-100 rounded-xl p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-navy text-sm leading-tight">{l.name}</span>
                    <button onClick={() => removeLine(i)} className="text-gray-300 hover:text-red-500 shrink-0 text-sm">✕</button>
                  </div>
                  <div className="flex items-center gap-2 mt-2">
                    {/* Qty stepper */}
                    <div className="inline-flex items-center rounded-lg border border-gray-200 overflow-hidden">
                      <button onClick={() => setQty(i, l.qty - 1)} className="w-7 h-7 text-navy hover:bg-cloud font-bold">−</button>
                      <input type="number" min="1" value={l.qty} onChange={(e) => setQty(i, Number(e.target.value))}
                        className="w-10 h-7 text-center text-sm border-x border-gray-200 focus:outline-none" />
                      <button onClick={() => setQty(i, l.qty + 1)} disabled={l.max != null && l.qty >= l.max}
                        className="w-7 h-7 text-navy hover:bg-cloud font-bold disabled:opacity-30">+</button>
                    </div>
                    <span className="text-xs text-gray-400">× {peso(l.unit_price)}</span>
                    {l.max != null && l.qty >= l.max && <span className="text-[10px] text-amber-600 font-semibold">max</span>}
                    <span className="ml-auto font-bold text-navy text-sm">{peso(Math.max(0, l.qty * l.unit_price - (Number(l.discount) || 0)))}</span>
                  </div>
                  <div className="flex items-center gap-1 mt-1.5">
                    <span className="text-[11px] text-gray-400">Disc ₱</span>
                    <input type="number" min="0" value={l.discount} onChange={(e) => setDisc(i, e.target.value)}
                      className="w-16 rounded border border-gray-200 px-1.5 py-0.5 text-xs" />
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1.5 text-sm border-t border-gray-100 pt-2">
            <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{peso(subtotal)}</span></div>
            {lineDisc > 0 && <div className="flex justify-between text-gray-400 text-xs"><span>Line discounts</span><span>− {peso(lineDisc)}</span></div>}
            <div className="flex items-center justify-between gap-2">
              <span className="text-gray-600">Discount ₱</span>
              <input type="number" min="0" step="0.01" value={orderDiscount} onChange={(e) => setOrderDiscount(e.target.value)} placeholder="0.00"
                className="w-28 rounded border border-gray-300 px-2 py-1 text-right" />
            </div>
            <input value={discountNote} onChange={(e) => setDiscountNote(e.target.value)} placeholder="Discount detail / reason (optional)"
              className="w-full rounded border border-gray-300 px-2 py-1 text-xs" />
            <div className="flex justify-between font-extrabold text-navy text-lg pt-1"><span>Total</span><span>{peso(total)}</span></div>
          </div>

          <div className="grid grid-cols-2 gap-2 mt-3">
            <Field label="Customer"><Input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Optional" /></Field>
            <Field label="Payment">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {PAYMENT_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
              </Select>
            </Field>
          </div>
          <Button variant="gold" className="w-full mt-3" disabled={busy || !cart.length} onClick={checkout}>
            {busy ? 'Processing…' : `Complete Sale · ${peso(total)}`}
          </Button>
        </Card>
      </div>

      {/* Variant / size picker */}
      {picking && (
        <VariantPicker
          product={picking} storeId={storeId}
          onPickVariant={(v) => pickVariant(picking, v)}
          onPickUniformSize={(s) => pickUniformSize(picking, s)}
          onClose={() => setPicking(null)} />
      )}

      {showReceipt && lastSaleId && <Receipt id={lastSaleId} onClose={() => setShowReceipt(false)} />}
    </div>
  );
}

// Size / variant chooser. Stays open so several sizes can be added quickly.
function VariantPicker({ product: p, storeId, onPickVariant, onPickUniformSize, onClose }) {
  const [added, setAdded] = useState({}); // key -> count
  const bump = (k) => setAdded((a) => ({ ...a, [k]: (a[k] || 0) + 1 }));
  const priceFor = (prod) => prod.prices?.[storeId];
  const variantPrice = (prod, v) => (v.price != null ? v.price : priceFor(prod));

  // Legacy SRP uniform with sizes.
  const uniformSizes = p.uniform?.tracks_size ? Object.entries(p.uniform.stock_by_size || {}) : null;

  return (
    <Modal title={p.stock?.item_name || p.name} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-xs text-gray-500">
          {p.stock ? 'Live stock shown per size — tap to add.' : 'Tap a size to add. (Made to order — no stock limit.)'}
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {uniformSizes
            ? uniformSizes.map(([sz, q]) => (
                <button key={sz} onClick={() => { if (q > 0) { onPickUniformSize(sz); bump(sz); } }} disabled={q <= 0}
                  className={`rounded-xl border p-3 text-center transition ${q <= 0 ? 'opacity-40 cursor-not-allowed border-gray-200' : 'border-gray-200 hover:border-gold hover:shadow-sm'}`}>
                  <div className="font-bold text-navy">{sz}</div>
                  <div className="text-xs text-gray-500">{peso(p.uniform.srp)}</div>
                  <div className="mt-1"><StockPill n={q} /></div>
                  {added[sz] > 0 && <div className="text-[10px] text-emerald-600 font-semibold mt-1">✓ {added[sz]} added</div>}
                </button>
              ))
            : (p.variants || []).map((v) => {
                const size = p.stock?.tracks_size ? canonSize(v.name) : null;
                const avail = p.stock ? (p.stock.tracks_size ? (p.stock.by_size?.[size] ?? 0) : p.stock.total) : null;
                const price = variantPrice(p, v);
                const disabled = price == null || (avail != null && avail <= 0);
                return (
                  <button key={v.id} onClick={() => { if (!disabled) { onPickVariant(v); bump(v.id); } }} disabled={disabled}
                    className={`rounded-xl border p-3 text-center transition ${disabled ? 'opacity-40 cursor-not-allowed border-gray-200' : 'border-gray-200 hover:border-gold hover:shadow-sm'}`}>
                    <div className="font-bold text-navy text-sm leading-tight">{v.name}</div>
                    <div className="text-xs text-gray-500">{price == null ? 'no price' : peso(price)}</div>
                    {avail != null && <div className="mt-1"><StockPill n={avail} /></div>}
                    {added[v.id] > 0 && <div className="text-[10px] text-emerald-600 font-semibold mt-1">✓ {added[v.id]} added</div>}
                  </button>
                );
              })}
        </div>
        <div className="flex justify-end pt-1"><Button variant="gold" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}

// ===========================================================================
// SALES — POS sales report
// ===========================================================================
function Receipt({ id, onClose }) {
  const [sale, setSale] = useState(null);
  useEffect(() => { api.get(`/store/sales/${id}`).then(setSale).catch(() => {}); }, [id]);

  function printReceipt() {
    document.body.classList.add('printing-receipt');
    const cleanup = () => {
      document.body.classList.remove('printing-receipt');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
  }

  return (
    <Modal title={`Receipt — Sale #${id}`} onClose={onClose}>
      {!sale ? <Spinner /> : (
        <div className="space-y-4">
          <div className="receipt-print text-sm text-gray-800">
            {/* Header */}
            <div className="text-center border-b border-dashed border-gray-300 pb-3 mb-3">
              <div className="text-lg font-extrabold text-navy tracking-wide">EFS GARMENTS MANUFACTURING</div>
              <div className="text-xs text-gray-500">{sale.store_name}</div>
              <div className="mt-2 inline-block text-[10px] font-bold uppercase tracking-wider text-gray-500 border border-gray-300 rounded px-2 py-0.5">
                Non-Official Receipt
              </div>
            </div>

            {/* Meta */}
            <div className="flex justify-between text-gray-600 text-xs mb-1">
              <span>Receipt #{sale.id}</span>
              <span>{fmtDateTime(sale.sold_at)}</span>
            </div>
            <div className="flex justify-between text-gray-600 text-xs mb-1">
              <span>Payment: {PAYMENT_METHOD_LABEL[sale.payment_method] || sale.payment_method}</span>
              {sale.customer_name && <span>Customer: <b>{sale.customer_name}</b></span>}
            </div>

            {/* Items */}
            <table className="w-full mt-2">
              <thead><tr className="text-left text-gray-400 text-xs border-b border-gray-200"><th className="py-1">Item</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="text-right">Total</th></tr></thead>
              <tbody>
                {sale.items.map((it) => (
                  <tr key={it.id} className="border-b border-gray-100">
                    <td className="py-1.5">{it.name}{it.discount > 0 && <span className="text-xs text-red-500"> (−{peso(it.discount)})</span>}</td>
                    <td className="text-right align-top">{it.qty}</td>
                    <td className="text-right align-top">{peso(it.unit_price)}</td>
                    <td className="text-right font-semibold align-top">{peso(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Totals */}
            <div className="space-y-1 border-t border-gray-200 pt-2 mt-2">
              <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{peso(sale.subtotal)}</span></div>
              <div className="flex justify-between text-gray-600"><span>Discount{sale.discount_note ? ` — ${sale.discount_note}` : ''}</span><span>− {peso(sale.discount)}</span></div>
              <div className="flex justify-between font-extrabold text-navy text-base border-t border-gray-200 pt-1"><span>TOTAL</span><span>{peso(sale.total)}</span></div>
            </div>

            <div className="text-xs text-gray-400 mt-2">Sold by {sale.sold_by_name || '—'}</div>

            {/* Footer / disclaimer */}
            <div className="text-center mt-4 pt-3 border-t border-dashed border-gray-300">
              <div className="text-xs font-semibold text-gray-600">Thank you for your purchase!</div>
              <div className="text-[10px] text-gray-400 mt-1">
                This is NOT an official receipt and is not valid for tax or BIR purposes.
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 no-print">
            <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
            <Button type="button" variant="gold" onClick={printReceipt}>🖨️ Print / Save as PDF</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function SalesReport({ stores, refreshKey }) {
  const { isAdmin } = useAuth();
  const [summary, setSummary] = useState(null);
  const [rows, setRows] = useState([]);
  const [f, setF] = useState({ from: '', to: '', store_id: '' });
  const [loading, setLoading] = useState(true);
  const [receipt, setReceipt] = useState(null);
  const [editSale, setEditSale] = useState(null);
  const [delSale, setDelSale] = useState(null);
  const [delBusy, setDelBusy] = useState(false);
  const [showDaily, setShowDaily] = useState(false);

  async function confirmDelete() {
    setDelBusy(true);
    try { await api.del(`/store/sales/${delSale.id}`); setDelSale(null); await load(); }
    finally { setDelBusy(false); }
  }

  async function load() {
    setLoading(true);
    const params = new URLSearchParams();
    Object.entries(f).forEach(([k, v]) => { if (v) params.set(k, v); });
    const [s, list] = await Promise.all([api.get('/store/sales/summary'), api.get(`/store/sales?${params}`)]);
    setSummary(s); setRows(list); setLoading(false);
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [f, refreshKey]);

  function exportCsv() {
    const headers = ['Date', 'Store', 'Customer', 'Items', 'Subtotal', 'Discount', 'Total', 'Payment', 'Cashier'];
    const lines = rows.map((r) => [fmtDateTime(r.sold_at), r.store_name || '', r.customer_name || '', r.item_count, r.subtotal, r.discount, r.total, PAYMENT_METHOD_LABEL[r.payment_method] || r.payment_method, r.sold_by_name || '']);
    const csv = [headers, ...lines].map((row) => row.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = `efs-pos-sales-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  if (loading) return <Spinner />;

  const Kpi = ({ label, value, sub, tone }) => (
    <div className={`rounded-2xl p-4 text-white bg-gradient-to-br ${tone}`}>
      <div className="text-xs font-medium opacity-80">{label}</div>
      <div className="text-2xl font-extrabold mt-1">{value}</div>
      {sub && <div className="text-xs opacity-80 mt-0.5">{sub}</div>}
    </div>
  );

  // Aggregates for the currently-filtered transactions (respects from/to/store).
  const rangeCount = rows.length;
  const rangeTotal = rows.reduce((a, r) => a + (r.total || 0), 0);
  const rangeDiscount = rows.reduce((a, r) => a + (r.discount || 0), 0);
  const rangeItems = rows.reduce((a, r) => a + (r.item_count || 0), 0);
  const rangeAvg = rangeCount ? rangeTotal / rangeCount : 0;
  const storeName = f.store_id ? (stores.find((s) => String(s.id) === String(f.store_id))?.name || '') : '';
  const rangeLabel = (f.from || f.to) ? `${f.from || 'start'} → ${f.to || 'today'}` : 'All dates';

  // Group the filtered transactions by their (local) day.
  const localDay = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const daily = (() => {
    const m = {};
    rows.forEach((r) => {
      const day = localDay(r.sold_at); if (!day) return;
      (m[day] = m[day] || { day, count: 0, total: 0, discount: 0 });
      m[day].count += 1; m[day].total += (r.total || 0); m[day].discount += (r.discount || 0);
    });
    return Object.values(m).sort((a, b) => b.day.localeCompare(a.day));
  })();
  function exportDaily() {
    const headers = ['Date', 'Transactions', 'Discount', 'Total'];
    const lines = daily.map((d) => [d.day, d.count, d.discount, d.total]);
    const csv = [headers, ...lines].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = `efs-pos-daily-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Kpi label="Total Sales" value={peso(summary.total)} sub={`${summary.count} transaction${summary.count !== 1 ? 's' : ''}`} tone="from-navy to-navy-light" />
        <Kpi label="Sales Today" value={peso(summary.today)} sub={`${summary.todayCount} today`} tone="from-emerald-500 to-emerald-600" />
        <Kpi label="This Month" value={peso(summary.thisMonth)} tone="from-gold to-gold-dark" />
        <Kpi label="Avg Sale" value={peso(summary.count ? summary.total / summary.count : 0)} tone="from-violet-500 to-violet-600" />
      </div>

      {summary.byStore.length > 0 && (
        <Card className="p-4 mb-6">
          <h3 className="font-bold text-navy mb-2 text-sm">Sales by Store</h3>
          <div className="space-y-1">
            {summary.byStore.map((s) => (
              <div key={s.store || 'none'} className="flex justify-between text-sm border-b border-gray-50 py-1">
                <span className="text-gray-600">{s.store || '—'} <span className="text-gray-400">({s.count})</span></span>
                <span className="font-semibold text-navy">{peso(s.total)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <h3 className="text-lg font-bold text-navy">Transactions</h3>
        <Button variant="outline" onClick={exportCsv} disabled={!rows.length}>⬇ Export CSV</Button>
      </div>
      <Card className="p-4 mb-3">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">From</span><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">To</span><Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Store</span>
            <Select value={f.store_id} onChange={(e) => setF({ ...f, store_id: e.target.value })}>
              <option value="">All stores</option>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select></label>
        </div>
      </Card>

      {/* Summary for the selected date range (mirrors the filters above) */}
      <Card className="p-4 mb-3">
        <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
          <h4 className="font-bold text-navy text-sm">Summary · {rangeLabel}{storeName ? ` · ${storeName}` : ''}</h4>
          <button onClick={() => setShowDaily((v) => !v)} className="text-xs font-semibold text-navy hover:underline">
            {showDaily ? 'Hide daily sales' : '📅 Show daily sales'}
          </button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl bg-cloud p-3"><div className="text-xs text-gray-500">Transactions</div><div className="text-xl font-extrabold text-navy">{rangeCount}</div><div className="text-[11px] text-gray-400">{rangeItems} item{rangeItems !== 1 ? 's' : ''}</div></div>
          <div className="rounded-xl bg-cloud p-3"><div className="text-xs text-gray-500">Total Sales</div><div className="text-xl font-extrabold text-navy">{peso(rangeTotal)}</div></div>
          <div className="rounded-xl bg-cloud p-3"><div className="text-xs text-gray-500">Discounts</div><div className="text-xl font-extrabold text-red-600">{rangeDiscount > 0 ? '− ' : ''}{peso(rangeDiscount)}</div></div>
          <div className="rounded-xl bg-cloud p-3"><div className="text-xs text-gray-500">Avg / Sale</div><div className="text-xl font-extrabold text-navy">{peso(rangeAvg)}</div></div>
        </div>

        {showDaily && (
          <div className="mt-4">
            <div className="flex items-center justify-between mb-2">
              <h5 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Daily Sales · {daily.length} day{daily.length !== 1 ? 's' : ''}</h5>
              <button onClick={exportDaily} disabled={!daily.length} className="text-xs text-navy hover:underline disabled:opacity-40">⬇ Export daily CSV</button>
            </div>
            <div className="overflow-x-auto border border-gray-100 rounded-lg max-h-72 overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="bg-cloud text-left sticky top-0"><tr>{['Date', 'Transactions', 'Discount', 'Total'].map((h) => <th key={h} className="px-3 py-2 font-semibold text-navy whitespace-nowrap">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {daily.length === 0 && <tr><td colSpan={4} className="text-center text-gray-400 py-6">No sales in this range.</td></tr>}
                  {daily.map((d) => (
                    <tr key={d.day} className="hover:bg-cloud">
                      <td className="px-3 py-2 whitespace-nowrap font-medium text-navy">{fmtDate(d.day)}</td>
                      <td className="px-3 py-2 text-gray-600">{d.count}</td>
                      <td className="px-3 py-2 text-gray-500">{d.discount > 0 ? `− ${peso(d.discount)}` : '—'}</td>
                      <td className="px-3 py-2 font-semibold text-navy whitespace-nowrap">{peso(d.total)}</td>
                    </tr>
                  ))}
                </tbody>
                {daily.length > 0 && (
                  <tfoot><tr className="border-t-2 border-gray-200 font-bold text-navy"><td className="px-3 py-2">Total</td><td className="px-3 py-2">{rangeCount}</td><td className="px-3 py-2">{rangeDiscount > 0 ? `− ${peso(rangeDiscount)}` : '—'}</td><td className="px-3 py-2 whitespace-nowrap">{peso(rangeTotal)}</td></tr></tfoot>
                )}
              </table>
            </div>
          </div>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-navy text-white text-left">
              <tr>{['Date', 'Store', 'Customer', 'Items', 'Discount', 'Total', 'Payment', 'Cashier', ''].map((h) => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.length === 0 && <tr><td colSpan={9} className="text-center text-gray-400 py-10">No sales yet.</td></tr>}
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-cloud">
                  <td className="px-4 py-3 whitespace-nowrap">{fmtDateTime(r.sold_at)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{r.store_name || '—'}</td>
                  <td className="px-4 py-3 text-gray-600">{r.customer_name || '—'}</td>
                  <td className="px-4 py-3 text-gray-500">{r.item_count}</td>
                  <td className="px-4 py-3 text-gray-500">{r.discount > 0 ? `− ${peso(r.discount)}` : '—'}</td>
                  <td className="px-4 py-3 font-semibold text-navy whitespace-nowrap">{peso(r.total)}</td>
                  <td className="px-4 py-3 text-gray-500">{PAYMENT_METHOD_LABEL[r.payment_method] || r.payment_method}</td>
                  <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{r.sold_by_name || '—'}</td>
                  <td className="px-2 py-3 text-right whitespace-nowrap">
                    <button onClick={() => setReceipt(r.id)} className="text-xs text-navy hover:underline">View</button>
                    {isAdmin && <button onClick={() => setEditSale(r)} className="text-xs text-navy hover:underline ml-2">Edit</button>}
                    {isAdmin && <button onClick={() => setDelSale(r)} className="text-xs text-red-600 hover:underline ml-2">Delete</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {receipt && <Receipt id={receipt} onClose={() => setReceipt(null)} />}
      {editSale && <SaleEditModal sale={editSale} onClose={() => setEditSale(null)} onSaved={load} />}
      {delSale && (
        <ConfirmDialog title={`Delete Sale #${delSale.id}?`} message={`${peso(delSale.total)} · ${delSale.store_name || ''} · ${fmtDateTime(delSale.sold_at)}. This permanently removes the sale from the report. This cannot be undone.`}
          confirmLabel="Delete sale" busy={delBusy} onConfirm={confirmDelete} onClose={() => setDelSale(null)} />
      )}
    </div>
  );
}

// Admin-only sale edit — customer, payment, order-level discount + detail.
function SaleEditModal({ sale, onClose, onSaved }) {
  const [form, setForm] = useState({
    customer_name: sale.customer_name || '',
    payment_method: sale.payment_method || 'cash',
    order_discount: sale.order_discount ?? '',
    discount_note: sale.discount_note || '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const lineDisc = Math.max(0, (Number(sale.discount) || 0) - (Number(sale.order_discount) || 0));
  const newTotal = Math.max(0, (Number(sale.subtotal) || 0) - lineDisc - (Number(form.order_discount) || 0));

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.put(`/store/sales/${sale.id}`, { ...form, order_discount: Number(form.order_discount) || 0 });
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Edit Sale #${sale.id}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <div className="text-xs text-gray-500">Subtotal {peso(sale.subtotal)}{lineDisc > 0 ? ` · line discounts − ${peso(lineDisc)}` : ''}</div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Customer"><Input value={form.customer_name} onChange={(e) => set('customer_name', e.target.value)} placeholder="Walk-in" /></Field>
          <Field label="Payment">
            <Select value={form.payment_method} onChange={(e) => set('payment_method', e.target.value)}>
              {PAYMENT_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Discount ₱"><Input type="number" min="0" step="0.01" value={form.order_discount} onChange={(e) => set('order_discount', e.target.value)} placeholder="0.00" /></Field>
        <Field label="Discount detail / reason"><Input value={form.discount_note} onChange={(e) => set('discount_note', e.target.value)} placeholder="e.g. Loyalty discount" /></Field>
        <div className="flex items-center justify-between border-t border-gray-100 pt-2">
          <span className="text-sm text-gray-500">New total</span>
          <span className="font-extrabold text-navy text-lg">{peso(newTotal)}</span>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</Button></div>
      </form>
    </Modal>
  );
}

// ===========================================================================
// PRODUCT MANAGEMENT (stores + products)
// ===========================================================================
function StoresModal({ stores, onChanged, onClose }) {
  const [draft, setDraft] = useState({ name: '', location: '', is_active: true });
  const [editId, setEditId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function add(e) {
    e.preventDefault();
    if (!draft.name.trim()) { setError('Store name is required'); return; }
    setBusy(true); setError('');
    try { await api.post('/stores', draft); setDraft({ name: '', location: '', is_active: true }); await onChanged(); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function saveEdit(id) {
    try { await api.put(`/stores/${id}`, editForm); setEditId(null); await onChanged(); }
    catch (e) { setError(e.message); }
  }
  async function toggleActive(s) { await api.put(`/stores/${s.id}`, { ...s, is_active: !s.is_active }); await onChanged(); }
  async function remove(id) { await api.del(`/stores/${id}`); await onChanged(); }

  return (
    <Modal title="Manage Stores" onClose={onClose}>
      <div className="space-y-4">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <form onSubmit={add} className="flex gap-2 items-end">
          <Field label="New store"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Store name" /></Field>
          <Field label="Location"><Input value={draft.location} onChange={(e) => setDraft({ ...draft, location: e.target.value })} placeholder="e.g. Cebu" /></Field>
          <Button variant="gold" disabled={busy}>Add</Button>
        </form>
        <div className="divide-y divide-gray-100 border border-gray-100 rounded-xl overflow-hidden">
          {stores.length === 0 && <div className="text-center text-gray-400 py-6 text-sm">No stores yet — add one above.</div>}
          {stores.map((s) => (
            <div key={s.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              {editId === s.id ? (
                <>
                  <Input className="!py-1" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
                  <Input className="!py-1" value={editForm.location || ''} onChange={(e) => setEditForm({ ...editForm, location: e.target.value })} placeholder="Location" />
                  <button onClick={() => saveEdit(s.id)} className="text-xs font-semibold text-emerald-600 shrink-0">Save</button>
                  <button onClick={() => setEditId(null)} className="text-xs text-gray-400 shrink-0">Cancel</button>
                </>
              ) : (
                <>
                  <span className="font-semibold text-navy">{s.name}</span>
                  <span className="text-gray-400">{s.location || ''}</span>
                  <button onClick={() => toggleActive(s)} className="ml-auto shrink-0"><StatusBadge status={s.is_active ? 'active' : 'inactive'} /></button>
                  <button onClick={() => { setEditId(s.id); setEditForm({ name: s.name, location: s.location, is_active: s.is_active }); }} className="text-xs text-navy hover:underline shrink-0">✏️</button>
                  <button onClick={() => remove(s.id)} className="text-xs text-red-600 hover:underline shrink-0">🗑</button>
                </>
              )}
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-400">Click the status badge to toggle Active / Inactive. Deleting a store also removes its prices.</p>
        <div className="flex justify-end"><Button variant="ghost" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}

function ProductModal({ product, stores, onClose, onSaved }) {
  const editing = Boolean(product);
  // Single price shared across all stores. Seed from any existing per-store price.
  const initialPrice = (() => {
    const vals = Object.values(product?.prices || {}).filter((v) => v != null && v !== '');
    return vals.length ? vals[0] : '';
  })();
  const [form, setForm] = useState(() => ({
    sku: product?.sku || '', name: product?.name || '', category: product?.category || '',
    description: product?.description || '', uom: product?.uom || 'pcs', status: product?.status || 'active',
    price: initialPrice,
    inventory_item_id: product?.inventory_item_id || '',
    public_orderable: !!product?.public_orderable,
  }));
  const [variants, setVariants] = useState(() => (product?.variants || []).map((v) => ({ id: v.id, name: v.name, sku: v.sku || '', price: v.price ?? '' })));
  const [invItems, setInvItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { api.get('/inventory/items').then(setInvItems).catch(() => {}); }, []);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setVariant = (i, k, v) => setVariants((vs) => vs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const addVariant = () => setVariants((vs) => [...vs, { name: '', sku: '', price: '' }]);
  const removeVariant = (i) => setVariants((vs) => vs.filter((_, j) => j !== i));

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Item name is required'); return; }
    if (variants.some((v) => !v.name.trim())) { setError('Every variant needs a name'); return; }
    if (form.public_orderable && !form.inventory_item_id) { setError('Pick an inventory item to track stock before showing this on the public order form.'); return; }
    setBusy(true);
    try {
      // One price for every store.
      const priceVal = form.price === '' || form.price == null ? null : form.price;
      const prices = {};
      stores.forEach((s) => { prices[s.id] = priceVal; });
      const { price, ...rest } = form;
      const body = { ...rest, prices, inventory_item_id: form.inventory_item_id || null, variants };
      if (editing) await api.put(`/store/products/${product.id}`, body);
      else await api.post('/store/products', body);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title={editing ? 'Edit Item' : 'New Item'} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Item Code / SKU"><Input value={form.sku} onChange={(e) => set('sku', e.target.value)} placeholder="e.g. TS-001" /></Field>
          <Field label="Item Name" required><Input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Cotton Round-neck Tee" /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Category"><Input value={form.category} onChange={(e) => set('category', e.target.value)} placeholder="e.g. T-Shirts" /></Field>
          <Field label="Unit of Measure"><Select value={form.uom} onChange={(e) => set('uom', e.target.value)}>{UOMS.map((u) => <option key={u} value={u}>{u}</option>)}</Select></Field>
          <Field label="Status"><Select value={form.status} onChange={(e) => set('status', e.target.value)}><option value="active">Active</option><option value="inactive">Inactive</option></Select></Field>
        </div>
        <Field label="Description"><Textarea rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="Optional notes about the item" /></Field>
        <div>
          <div className="text-xs font-semibold text-gray-500 mb-1">Price <span className="font-normal text-gray-400">(same on all stores)</span></div>
          <div className="max-w-[200px]">
            <Input type="number" min="0" step="0.01" value={form.price ?? ''} onChange={(e) => set('price', e.target.value)} placeholder="₱0.00" />
          </div>
          <p className="text-[11px] text-gray-400 mt-1">This price applies to every store{stores.length > 1 ? ` (${stores.length} stores)` : ''}.</p>
        </div>
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-semibold text-gray-500">Variants <span className="font-normal text-gray-400">(optional — e.g. sizes, colors)</span></span>
            <button type="button" onClick={addVariant} className="text-xs font-semibold text-navy hover:underline">+ Add variant</button>
          </div>
          {variants.length === 0 ? (
            <p className="text-xs text-gray-400">No variants — this item sells as a single option.</p>
          ) : (
            <div className="space-y-2">
              <div className="hidden sm:grid grid-cols-[1fr_1fr_120px_28px] gap-2 text-[11px] text-gray-400 px-0.5">
                <span>Variant name</span><span>SKU (optional)</span><span>Price (optional)</span><span />
              </div>
              {variants.map((v, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_120px_28px] gap-2 items-center">
                  <Input value={v.name} onChange={(e) => setVariant(i, 'name', e.target.value)} placeholder="e.g. Small / Red" />
                  <Input value={v.sku} onChange={(e) => setVariant(i, 'sku', e.target.value)} placeholder="SKU" />
                  <Input type="number" min="0" step="0.01" value={v.price} onChange={(e) => setVariant(i, 'price', e.target.value)} placeholder="store price" />
                  <button type="button" onClick={() => removeVariant(i)} className="text-red-500 hover:text-red-600 text-sm">✕</button>
                </div>
              ))}
              <p className="text-[11px] text-gray-400">Leave price blank to use the item's per-store price above.</p>
            </div>
          )}
        </div>
        {/* Public online order form — link to live inventory + allow-to-order toggle */}
        <div className="rounded-lg border border-gray-200 bg-cloud/40 p-3">
          <div className="text-xs font-semibold text-gray-500 mb-2">🌐 Public order form</div>
          <Field label="Inventory item (stock source)">
            <Select value={form.inventory_item_id} onChange={(e) => set('inventory_item_id', e.target.value)}>
              <option value="">— Not tracked —</option>
              {invItems
                .filter((it) => it.sellable || SIZED_CATEGORIES.includes(it.category))
                .map((it) => <option key={it.id} value={it.id}>{it.name}{it.category ? ` · ${it.category}` : ''}</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-2 mt-2 text-sm text-navy">
            <input type="checkbox" checked={form.public_orderable} onChange={(e) => set('public_orderable', e.target.checked)} className="h-4 w-4" />
            Show this item on the public order form
          </label>
          <p className="text-[11px] text-gray-400 mt-1">
            Public buyers can only order up to the linked item's current stock. Uses the <b>Online</b> store price (or the highest set price). Leave unchecked to keep it hidden.
          </p>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>{busy ? 'Saving…' : 'Save item'}</Button></div>
      </form>
    </Modal>
  );
}

function Products({ products, stores, reload }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [status, setStatus] = useState('');
  const [showStores, setShowStores] = useState(false);
  const [showCats, setShowCats] = useState(false);
  const [addProduct, setAddProduct] = useState(false);
  const [editProduct, setEditProduct] = useState(null);
  const [delProduct, setDelProduct] = useState(null);
  const [delBusy, setDelBusy] = useState(false);

  async function confirmDelete() {
    setDelBusy(true);
    try { await api.del(`/store/products/${delProduct.id}`); setDelProduct(null); await reload(); }
    finally { setDelBusy(false); }
  }

  const activeStores = stores.filter((s) => s.is_active);
  const categories = [...new Set(products.map((p) => p.category).filter(Boolean))].sort();
  const shown = products.filter((p) => {
    if (cat && p.category !== cat) return false;
    if (status && (p.status || 'active') !== status) return false;
    if (q && !`${p.name} ${p.sku || ''} ${p.category || ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });

  return (
    <div>
      <div className="flex justify-end gap-2 flex-wrap mb-4">
        <Button variant="outline" onClick={() => setShowCats(true)}>🏷 Categories</Button>
        <Button variant="outline" onClick={() => setShowStores(true)}>🏬 Manage Stores</Button>
        <Button variant="gold" onClick={() => setAddProduct(true)}>+ Add Item</Button>
      </div>

      <Card className="p-4 mb-3">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Search</span><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, SKU, category…" /></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Category</span>
            <Select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</Select></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Status</span>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></Select></label>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-navy text-white text-left">
              <tr>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">SKU</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">Item</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">Category</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">UOM</th>
                <th className="px-4 py-3 font-semibold whitespace-nowrap">Status</th>
                {activeStores.map((s) => <th key={s.id} className="px-4 py-3 font-semibold whitespace-nowrap text-right">{s.name}</th>)}
                <th className="px-2 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.length === 0 && <tr><td colSpan={6 + activeStores.length} className="text-center text-gray-400 py-10">No items{products.length ? ' match your filters' : ' yet'}.</td></tr>}
              {shown.map((p) => (
                <tr key={p.id} className="hover:bg-cloud">
                  <td className="px-4 py-3 font-mono text-xs text-gray-500 whitespace-nowrap">{p.sku || '—'}</td>
                  <td className="px-4 py-3 font-semibold text-navy">
                    <button type="button" onClick={() => setEditProduct(p)} className="text-left text-navy hover:text-gold hover:underline" title="Click to edit">{p.name}</button>
                    {p.variants?.length > 0 && <span className="ml-2 text-[11px] font-semibold text-navy bg-cloud rounded-full px-2 py-0.5">{p.variants.length} variants</span>}
                    {p.description && <div className="text-xs font-normal text-gray-400 max-w-[240px] truncate" title={p.description}>{p.description}</div>}
                  </td>
                  <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{p.category || '—'}</td>
                  <td className="px-4 py-3 text-gray-500">{p.uom}</td>
                  <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                  {activeStores.map((s) => (
                    <td key={s.id} className="px-4 py-3 text-right whitespace-nowrap">{p.prices[s.id] != null ? <span className="font-semibold text-navy">{peso(p.prices[s.id])}</span> : <span className="text-gray-300">—</span>}</td>
                  ))}
                  <td className="px-2 py-3 whitespace-nowrap text-right">
                    <button onClick={() => setEditProduct(p)} className="text-xs text-navy hover:underline">✏️</button>
                    <button onClick={() => setDelProduct(p)} className="text-xs text-red-600 hover:underline ml-2">🗑</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {showCats && (
        <CategoryManager
          title="Manage Product Categories"
          subtitle="Rename updates every product with that category. Deleting clears it from those products."
          load={() => api.get('/store/categories').then((a) => a.map((s) => ({ id: s, label: s })))}
          onRename={(item, name) => api.put('/store/categories', { old: item.label, new: name })}
          onDelete={(item) => api.del(`/store/categories?name=${encodeURIComponent(item.label)}`)}
          onChanged={reload}
          onClose={() => setShowCats(false)}
        />
      )}
      {showStores && <StoresModal stores={stores} onChanged={reload} onClose={() => setShowStores(false)} />}
      {addProduct && <ProductModal stores={stores} onClose={() => setAddProduct(false)} onSaved={reload} />}
      {editProduct && <ProductModal product={editProduct} stores={stores} onClose={() => setEditProduct(null)} onSaved={reload} />}
      {delProduct && (
        <ConfirmDialog title={`Delete ${delProduct.name}?`} message="This removes the item and its store prices. This cannot be undone."
          confirmLabel="Delete item" busy={delBusy} onConfirm={confirmDelete} onClose={() => setDelProduct(null)} />
      )}
    </div>
  );
}

// ===========================================================================
export default function Store() {
  const { isAdmin } = useAuth();
  const [products, setProducts] = useState([]);
  const [stores, setStores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('pos');
  const [salesKey, setSalesKey] = useState(0); // bump to refresh sales after a sale

  async function reload() {
    const [p, s] = await Promise.all([api.get('/store/products'), api.get('/stores')]);
    setProducts(p); setStores(s);
  }
  useEffect(() => { (async () => { setLoading(true); await reload(); setLoading(false); })(); }, []);

  if (loading) return <Spinner />;

  const TABS = [
    { key: 'pos', label: '🛒 POS' },
    { key: 'sales', label: '📊 Sales' },
  ];
  if (isAdmin) TABS.push({ key: 'products', label: '📦 Products' });

  return (
    <div>
      <PageHeader title="Point of Sale" subtitle={`Ring sales, manage products & pricing across ${stores.length} store${stores.length !== 1 ? 's' : ''}`} />

      <div className="flex gap-1 bg-cloud rounded-lg p-1 mb-6 w-fit">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-4 py-1.5 rounded-md text-sm font-semibold transition ${tab === t.key ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-navy'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'pos' && <POS stores={stores} products={products} onSold={() => setSalesKey((k) => k + 1)} />}
      {tab === 'sales' && <SalesReport stores={stores} refreshKey={salesKey} />}
      {tab === 'products' && isAdmin && <Products products={products} stores={stores} reload={reload} />}
    </div>
  );
}
