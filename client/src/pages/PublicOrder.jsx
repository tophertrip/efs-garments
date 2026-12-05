import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { peso } from '../constants';

// ---------------------------------------------------------------------------
// Public, login-free order form served at /order. Lists only products that
// staff flagged as orderable, each backed by live inventory stock. Submissions
// land as pending orders for staff to review (no stock is deducted here).
// ---------------------------------------------------------------------------
export default function PublicOrder() {
  const [products, setProducts] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [cart, setCart] = useState([]); // [{ key, product_id, variant_id, name, unit_price, quantity, available }]
  const [form, setForm] = useState({ customer_name: '', contact: '', area: '', notes: '', website: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null); // order id on success

  async function load() {
    try {
      const data = await api.get('/public/catalog');
      setProducts(data.products || []);
    } catch (e) { setLoadError(e.message); }
  }
  useEffect(() => { load(); }, []);

  const total = useMemo(() => cart.reduce((a, l) => a + l.unit_price * l.quantity, 0), [cart]);
  const cartQty = useMemo(() => cart.reduce((a, l) => a + l.quantity, 0), [cart]);

  function addToCart(p, { variantId, size } = {}, qty = 1) {
    const variant = variantId ? p.variants.find((v) => v.id === Number(variantId)) : null;
    const unit = variant ? variant.price : p.price;
    // Per-size availability for size-tracked uniforms; else product-level.
    const sizeAvail = size ? (p.sizes || []).find((s) => s.size === size)?.available ?? 0 : p.available;
    const name = size ? `${p.name} — ${size}` : (variant ? `${p.name} — ${variant.name}` : p.name);
    const key = `${p.id}:${variantId || 0}:${size || ''}`;
    setCart((c) => {
      const existing = c.find((l) => l.key === key);
      const want = (existing ? existing.quantity : 0) + qty;
      const capped = Math.min(want, sizeAvail);
      if (existing) return c.map((l) => (l.key === key ? { ...l, quantity: capped } : l));
      return [...c, { key, product_id: p.id, variant_id: variant ? variant.id : null, size: size || null, name, unit_price: unit || 0, quantity: capped, available: sizeAvail }];
    });
  }
  function setQty(key, qty) {
    setCart((c) => c.map((l) => (l.key === key ? { ...l, quantity: Math.max(1, Math.min(Number(qty) || 1, l.available)) } : l)));
  }
  function removeLine(key) { setCart((c) => c.filter((l) => l.key !== key)); }

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!form.customer_name.trim()) { setError('Please enter your name.'); return; }
    if (!form.contact.trim()) { setError('Please enter a contact number.'); return; }
    if (!cart.length) { setError('Your cart is empty — add at least one item.'); return; }
    setSubmitting(true);
    try {
      const res = await api.post('/public/orders', {
        customer_name: form.customer_name, contact: form.contact, area: form.area, notes: form.notes, website: form.website,
        items: cart.map((l) => ({ product_id: l.product_id, variant_id: l.variant_id, size: l.size, quantity: l.quantity })),
      });
      setDone(res.id);
    } catch (e) {
      setError(e.message);
      load(); // refresh stock in case something sold out
    } finally { setSubmitting(false); }
  }

  // ---- Success screen ----
  if (done) {
    return (
      <Shell>
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-8 text-center max-w-lg mx-auto">
          <div className="text-5xl mb-3">✅</div>
          <h2 className="text-xl font-extrabold text-navy">Order received!</h2>
          <p className="text-gray-500 mt-2">Thank you, {form.customer_name}. Your order <b>#{done}</b> has been submitted and our team will contact you at <b>{form.contact}</b> to confirm details and payment.</p>
          <button onClick={() => { setDone(null); setCart([]); setForm({ customer_name: '', contact: '', area: '', notes: '', website: '' }); load(); }}
            className="mt-6 inline-block bg-navy text-white font-semibold rounded-xl px-5 py-2.5 hover:opacity-90">Place another order</button>
        </div>
      </Shell>
    );
  }

  if (loadError) return <Shell><div className="text-center text-gray-500 py-16">Could not load the order form. Please try again later.</div></Shell>;
  if (products === null) return <Shell><div className="text-center text-gray-400 py-16">Loading products…</div></Shell>;

  const byCategory = {};
  products.forEach((p) => { (byCategory[p.category || 'Other'] = byCategory[p.category || 'Other'] || []).push(p); });

  return (
    <Shell>
      {products.length === 0 ? (
        <div className="bg-white rounded-2xl border border-gray-100 p-10 text-center text-gray-500 max-w-lg mx-auto">
          No products are available for ordering right now. Please check back soon.
        </div>
      ) : (
        <div className="grid lg:grid-cols-[1fr_360px] gap-6 items-start">
          {/* Catalog */}
          <div className="space-y-6">
            {Object.entries(byCategory).map(([cat, items]) => (
              <div key={cat}>
                <h3 className="text-sm font-bold text-navy uppercase tracking-wide mb-2">{cat}</h3>
                <div className="grid sm:grid-cols-2 gap-3">
                  {items.map((p) => <ProductCard key={p.id} product={p} onAdd={addToCart} />)}
                </div>
              </div>
            ))}
          </div>

          {/* Cart + checkout */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 lg:sticky lg:top-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-extrabold text-navy">🛒 Your Order</h3>
              <span className="text-xs text-gray-400">{cartQty} item{cartQty !== 1 ? 's' : ''}</span>
            </div>
            {cart.length === 0 ? (
              <p className="text-sm text-gray-400 py-6 text-center">Your cart is empty. Add products from the list.</p>
            ) : (
              <div className="space-y-2 mb-3">
                {cart.map((l) => (
                  <div key={l.key} className="flex items-center gap-2 text-sm">
                    <div className="flex-1 min-w-0">
                      <div className="text-navy truncate">{l.name}</div>
                      <div className="text-xs text-gray-400">{peso(l.unit_price)} each</div>
                    </div>
                    <input type="number" min="1" max={l.available} value={l.quantity}
                      onChange={(e) => setQty(l.key, e.target.value)}
                      className="w-14 text-right border border-gray-200 rounded px-1.5 py-1" />
                    <div className="w-20 text-right font-semibold text-navy whitespace-nowrap">{peso(l.unit_price * l.quantity)}</div>
                    <button onClick={() => removeLine(l.key)} className="text-red-400 hover:text-red-600 text-xs">✕</button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-between font-extrabold text-navy text-lg border-t border-gray-100 pt-2 mb-4">
              <span>Total</span><span>{peso(total)}</span>
            </div>

            <form onSubmit={submit} className="space-y-2">
              {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
              {/* Honeypot (hidden from humans, catches bots) */}
              <input type="text" tabIndex={-1} autoComplete="off" value={form.website}
                onChange={(e) => setForm({ ...form, website: e.target.value })}
                className="hidden" aria-hidden="true" />
              <PField label="Your name" required><PInput value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} placeholder="Full name" /></PField>
              <PField label="Contact number" required><PInput value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="e.g. 0917 555 0101" /></PField>
              <PField label="Delivery area"><PInput value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="City / province" /></PField>
              <PField label="Notes (optional)"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" placeholder="Any special instructions" /></PField>
              <button type="submit" disabled={submitting || cart.length === 0}
                className="w-full bg-gold text-navy font-bold rounded-xl py-3 mt-1 hover:opacity-90 disabled:opacity-50">
                {submitting ? 'Submitting…' : 'Place Order'}
              </button>
              <p className="text-[11px] text-gray-400 text-center">No payment now — we'll contact you to confirm.</p>
            </form>
          </div>
        </div>
      )}
    </Shell>
  );
}

function ProductCard({ product: p, onAdd }) {
  const [variantId, setVariantId] = useState('');
  const [size, setSize] = useState('');
  const [qty, setQty] = useState(1);
  const bySize = p.tracks_size;
  const out = p.available <= 0;
  // Max selectable qty = chosen size's stock (size-tracked) else product stock.
  const sizeAvail = bySize ? ((p.sizes || []).find((s) => s.size === size)?.available ?? 0) : p.available;
  const price = variantId ? (p.variants.find((v) => v.id === Number(variantId))?.price ?? p.price) : p.price;
  const needsChoice = (bySize && !size) || (!bySize && p.variants.length > 0 && !variantId);
  const cap = (bySize ? (size ? sizeAvail : 1) : p.available) || 1;
  return (
    <div className={`bg-white rounded-xl border border-gray-100 p-3 flex flex-col ${out ? 'opacity-60' : ''}`}>
      <div className="flex-1">
        <div className="font-semibold text-navy leading-snug">{p.name}</div>
        {p.description && <div className="text-xs text-gray-400 mt-0.5 line-clamp-2">{p.description}</div>}
        <div className="mt-1 text-lg font-extrabold text-navy">{price != null ? peso(price) : '—'}</div>
        <div className={`text-xs mt-0.5 ${out ? 'text-red-500 font-semibold' : 'text-emerald-600'}`}>
          {out ? 'Out of stock' : (bySize ? `${p.available} available${size ? ` · ${sizeAvail} in ${size}` : ''}` : `${p.available} available`)}
        </div>
      </div>
      {!out && (
        <div className="mt-2 space-y-2">
          {bySize && (
            <select value={size} onChange={(e) => { setSize(e.target.value); setQty(1); }}
              className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
              <option value="">Choose size…</option>
              {(p.sizes || []).map((s) => <option key={s.size} value={s.size}>{s.size} · {s.available} in stock</option>)}
            </select>
          )}
          {!bySize && p.variants.length > 0 && (
            <select value={variantId} onChange={(e) => setVariantId(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm">
              <option value="">Choose option…</option>
              {p.variants.map((v) => <option key={v.id} value={v.id}>{v.name}{v.price != null ? ` · ${peso(v.price)}` : ''}</option>)}
            </select>
          )}
          <div className="flex items-center gap-2">
            <input type="number" min="1" max={cap} value={qty}
              onChange={(e) => setQty(Math.max(1, Math.min(Number(e.target.value) || 1, cap)))}
              className="w-16 text-right border border-gray-200 rounded-lg px-2 py-1.5 text-sm" />
            <button type="button" disabled={needsChoice}
              onClick={() => onAdd(p, { variantId, size: size || null }, qty)}
              className="flex-1 bg-navy text-white text-sm font-semibold rounded-lg py-1.5 hover:opacity-90 disabled:opacity-40">
              Add
            </button>
          </div>
          {needsChoice && <div className="text-[11px] text-gray-400">{bySize ? 'Select a size first' : 'Select an option first'}</div>}
        </div>
      )}
    </div>
  );
}

// Standalone page chrome (no app Layout — this is public).
function Shell({ children }) {
  return (
    <div className="min-h-screen bg-cloud">
      <header className="bg-navy text-white">
        <div className="max-w-5xl mx-auto px-4 py-5 flex items-center gap-3">
          <div className="h-11 w-11 rounded-xl bg-gold text-navy font-extrabold flex items-center justify-center text-lg">EFS</div>
          <div>
            <div className="text-lg font-extrabold leading-tight">EFS Garments Manufacturing</div>
            <div className="text-xs text-white/70">Online Order Form</div>
          </div>
        </div>
      </header>
      <main className="max-w-5xl mx-auto px-4 py-6">{children}</main>
      <footer className="max-w-5xl mx-auto px-4 py-8 text-center text-xs text-gray-400">
        EFS Garments Manufacturing · Orders are reviewed and confirmed by our team.
      </footer>
    </div>
  );
}

function PField({ label, required, children }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-gray-500 mb-0.5">{label}{required && <span className="text-red-400"> *</span>}</span>
      {children}
    </label>
  );
}
function PInput(props) {
  return <input {...props} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />;
}
