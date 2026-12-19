import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { Card, Spinner, Input } from './components';

// Editable stock grid for ONE sales channel (POS or Reseller). Each product
// with variants shows one editable on-hand per variant; product-level otherwise.
// Counts may go negative. Saves immediately on blur / Enter via POST /store/stock.

const varField = (channel) => (channel === 'reseller' ? 'reseller_stock' : 'pos_stock');
const prodField = (channel) => (channel === 'reseller' ? 'reseller_on_hand' : 'pos_on_hand');

function Pill({ n }) {
  if (n == null || Number.isNaN(n)) return <span className="text-gray-300">—</span>;
  const cls = n < 0 ? 'bg-red-100 text-red-700' : n === 0 ? 'bg-gray-100 text-gray-500' : 'bg-emerald-100 text-emerald-700';
  return <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${cls}`}>{n < 0 ? n : n === 0 ? 'Out' : n}</span>;
}

export default function StockEditor({ channel }) {
  const vf = varField(channel);
  const pf = prodField(channel);
  const label = channel === 'reseller' ? 'Reseller' : 'POS';

  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [vals, setVals] = useState({});     // key (v<id>/p<id>) -> input string
  const [status, setStatus] = useState({}); // key -> 'saving' | 'saved' | 'error'

  async function load() {
    setLoading(true);
    const p = await api.get('/store/products');
    setProducts(p);
    const v = {};
    p.forEach((prod) => {
      if (prod.variants?.length) prod.variants.forEach((va) => { v[`v${va.id}`] = String(va[vf] ?? 0); });
      else v[`p${prod.id}`] = String(prod[pf] ?? 0);
    });
    setVals(v);
    setLoading(false);
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [channel]);

  const dispName = (p) => p.inv_link?.item_name || p.name;

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return products;
    return products.filter((p) => {
      if (dispName(p).toLowerCase().includes(needle)) return true;
      return (p.variants || []).some((v) => v.name.toLowerCase().includes(needle));
    });
  }, [products, q]);

  async function save(key, body) {
    const raw = vals[key];
    if (raw === '' || raw == null) return;
    const value = Math.round(Number(raw));
    if (!Number.isFinite(value)) { setStatus((s) => ({ ...s, [key]: 'error' })); return; }
    setStatus((s) => ({ ...s, [key]: 'saving' }));
    try {
      await api.post('/store/stock', { channel, value, ...body });
      // reflect saved value locally so product totals refresh
      setProducts((ps) => ps.map((p) => {
        if (body.variant_id) return { ...p, variants: (p.variants || []).map((v) => v.id === body.variant_id ? { ...v, [vf]: value } : v) };
        if (body.product_id && p.id === body.product_id) return { ...p, [pf]: value };
        return p;
      }));
      setStatus((s) => ({ ...s, [key]: 'saved' }));
      setTimeout(() => setStatus((s) => { const c = { ...s }; delete c[key]; return c; }), 1200);
    } catch (e) {
      setStatus((s) => ({ ...s, [key]: 'error' }));
    }
  }

  const StatusMark = ({ k }) => {
    const st = status[k];
    if (st === 'saving') return <span className="text-[11px] text-gray-400 ml-2">saving…</span>;
    if (st === 'saved') return <span className="text-[11px] text-emerald-600 ml-2">✓ saved</span>;
    if (st === 'error') return <span className="text-[11px] text-red-600 ml-2">failed</span>;
    return null;
  };

  const StockInput = ({ k, body }) => (
    <span className="inline-flex items-center">
      <Input
        type="number" step="1"
        className="w-24 text-right"
        value={vals[k] ?? ''}
        onChange={(e) => setVals((v) => ({ ...v, [k]: e.target.value }))}
        onBlur={() => save(k, body)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
      />
      <StatusMark k={k} />
    </span>
  );

  if (loading) return <Spinner />;

  const totalOf = (p) => p.variants?.length
    ? p.variants.reduce((a, v) => a + (Number(v[vf]) || 0), 0)
    : (Number(p[pf]) || 0);

  return (
    <div>
      <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
        <p className="text-sm text-gray-500">
          Set the on-hand count for <b className="text-navy">{label}</b>. Edits save as you leave each box. Counts can go negative.
        </p>
        <Input placeholder="🔍 Search products…" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-navy text-white text-left">
              <tr>
                <th className="px-4 py-3 font-semibold">Product</th>
                <th className="px-3 py-3 font-semibold">Size / Variant</th>
                <th className="px-3 py-3 font-semibold text-right">{label} on-hand</th>
                <th className="px-3 py-3 font-semibold text-center">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.length === 0 && <tr><td colSpan={4} className="text-center text-gray-400 py-10">No products{q ? ' match your search' : ''}.</td></tr>}
              {shown.map((p) => {
                const hasVars = !!p.variants?.length;
                const total = totalOf(p);
                if (!hasVars) {
                  return (
                    <tr key={p.id} className="hover:bg-cloud">
                      <td className="px-4 py-2 font-semibold text-navy">
                        {dispName(p)}{p.status === 'inactive' && <span className="ml-2 text-[10px] text-gray-400">(inactive)</span>}
                      </td>
                      <td className="px-3 py-2 text-gray-300">—</td>
                      <td className="px-3 py-2 text-right"><StockInput k={`p${p.id}`} body={{ product_id: p.id }} /></td>
                      <td className="px-3 py-2 text-center"><Pill n={total} /></td>
                    </tr>
                  );
                }
                return p.variants.map((v, idx) => (
                  <tr key={v.id} className="hover:bg-cloud">
                    <td className="px-4 py-2 font-semibold text-navy">
                      {idx === 0 ? (<>{dispName(p)}{p.status === 'inactive' && <span className="ml-2 text-[10px] text-gray-400">(inactive)</span>}</>) : <span className="text-transparent">·</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-600">{v.name}</td>
                    <td className="px-3 py-2 text-right"><StockInput k={`v${v.id}`} body={{ variant_id: v.id }} /></td>
                    <td className="px-3 py-2 text-center">{idx === 0 ? <Pill n={total} /> : null}</td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
