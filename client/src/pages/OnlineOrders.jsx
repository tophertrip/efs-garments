import { useEffect, useState } from 'react';
import { api } from '../api';
import { peso, fmtDateTime } from '../constants';
import { Card, Spinner, Button, Modal, Empty, ConfirmDialog } from '../components';

const STATUS = {
  pending: { label: 'Pending', cls: 'bg-amber-100 text-amber-800 border-amber-300' },
  confirmed: { label: 'Confirmed', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  cancelled: { label: 'Cancelled', cls: 'bg-gray-100 text-gray-500 border-gray-300' },
};
const FILTERS = [['pending', 'Pending'], ['confirmed', 'Confirmed'], ['cancelled', 'Cancelled'], ['', 'All']];

function Badge({ status }) {
  const s = STATUS[status] || STATUS.pending;
  return <span className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full border ${s.cls}`}>{s.label}</span>;
}

export default function OnlineOrders() {
  const [filter, setFilter] = useState('pending');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);

  async function load() {
    try {
      const q = filter ? `?status=${filter}` : '';
      setData(await api.get(`/public-orders${q}`));
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { setData(null); load(); }, [filter]);

  return (
    <div>
      <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
        <div>
          <h1 className="text-2xl font-extrabold text-navy">Online Orders</h1>
          <p className="text-sm text-gray-500">Orders submitted through your public order form. Confirm to deduct stock from inventory.</p>
        </div>
        <a href="/order" target="_blank" rel="noreferrer" className="text-sm font-semibold text-navy border border-gray-200 rounded-lg px-3 py-2 hover:bg-cloud">🌐 View public form ↗</a>
      </div>

      <div className="flex gap-1.5 mb-4 flex-wrap">
        {FILTERS.map(([key, label]) => (
          <button key={key} onClick={() => setFilter(key)}
            className={`text-sm px-3 py-1.5 rounded-lg font-medium ${filter === key ? 'bg-navy text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-cloud'}`}>
            {label}{key === 'pending' && data?.pendingCount ? ` (${data.pendingCount})` : ''}
          </button>
        ))}
      </div>

      {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2 mb-3">{error}</div>}
      {data === null ? <Spinner /> : data.orders.length === 0 ? (
        <Empty>No {filter || ''} orders.</Empty>
      ) : (
        <div className="space-y-2">
          {data.orders.map((o) => (
            <Card key={o.id} className="p-3 flex items-center gap-3 cursor-pointer hover:border-gold" >
              <button onClick={() => setOpenId(o.id)} className="flex-1 flex items-center gap-3 text-left min-w-0">
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-navy truncate">#{o.id} · {o.customer_name}</div>
                  <div className="text-xs text-gray-400 truncate">{o.contact}{o.area ? ` · ${o.area}` : ''} · {fmtDateTime(o.created_at)}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-bold text-navy">{peso(o.total_amount)}</div>
                  <div className="text-xs text-gray-400">{o.pieces} pc{o.pieces !== 1 ? 's' : ''}</div>
                </div>
                <Badge status={o.status} />
              </button>
            </Card>
          ))}
        </div>
      )}

      {openId && <OrderDetail id={openId} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}

function OrderDetail({ id, onClose, onChanged }) {
  const [order, setOrder] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function load() {
    try { setOrder(await api.get(`/public-orders/${id}`)); } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); }, [id]);

  async function act(fn) {
    setBusy(true); setError('');
    try { await fn(); await onChanged(); } catch (e) { setError(e.message); setBusy(false); return false; }
    setBusy(false); return true;
  }

  async function doConfirm() {
    const ok = await act(() => api.post(`/public-orders/${id}/confirm`));
    if (ok) { setConfirming(false); onClose(); }
  }
  async function doCancel() {
    const ok = await act(() => api.post(`/public-orders/${id}/cancel`));
    if (ok) { setCancelling(false); onClose(); }
  }
  async function doDelete() {
    const ok = await act(() => api.del(`/public-orders/${id}`));
    if (ok) { setDeleting(false); onClose(); }
  }

  return (
    <Modal title={order ? `Online Order #${order.id}` : 'Online Order'} onClose={onClose} wide>
      {!order ? <Spinner /> : (
        <div className="space-y-4">
          {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
          <div className="flex items-center justify-between">
            <Badge status={order.status} />
            <span className="text-xs text-gray-400">{fmtDateTime(order.created_at)}</span>
          </div>

          <div className="grid sm:grid-cols-2 gap-3 text-sm">
            <div><div className="text-xs text-gray-400">Customer</div><div className="font-semibold text-navy">{order.customer_name}</div></div>
            <div><div className="text-xs text-gray-400">Contact</div><div className="text-navy">{order.contact || '—'}</div></div>
            <div><div className="text-xs text-gray-400">Delivery area</div><div className="text-navy">{order.area || '—'}</div></div>
            <div><div className="text-xs text-gray-400">Notes</div><div className="text-navy">{order.notes || '—'}</div></div>
          </div>

          <div>
            <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Items</div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-gray-400 text-xs"><th className="py-1">Item</th><th className="py-1 text-right">Qty</th><th className="py-1 text-right">Unit</th><th className="py-1 text-right">Total</th></tr></thead>
              <tbody className="divide-y divide-gray-100">
                {order.items.map((it) => (
                  <tr key={it.id}>
                    <td className="py-1.5 text-navy">{it.description}</td>
                    <td className="py-1.5 text-right">{it.quantity}</td>
                    <td className="py-1.5 text-right">{peso(it.unit_price)}</td>
                    <td className="py-1.5 text-right font-medium text-navy">{peso(it.line_total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="border-t-2 border-gray-200 font-extrabold text-navy"><td className="py-2" colSpan={3}>Total</td><td className="py-2 text-right">{peso(order.total_amount)}</td></tr></tfoot>
            </table>
          </div>

          {order.status === 'pending' && (
            <div className="flex flex-wrap gap-2 justify-end border-t border-gray-100 pt-3">
              <Button variant="ghost" onClick={() => setDeleting(true)}>Delete</Button>
              <Button variant="outline" onClick={() => setCancelling(true)}>Cancel order</Button>
              <Button variant="gold" onClick={() => setConfirming(true)}>✅ Confirm &amp; deduct stock</Button>
            </div>
          )}
          {order.status !== 'pending' && (
            <div className="flex justify-end border-t border-gray-100 pt-3">
              <Button variant="ghost" onClick={() => setDeleting(true)}>Delete</Button>
            </div>
          )}
        </div>
      )}

      {confirming && (
        <ConfirmDialog title="Confirm this order?" confirmLabel="Confirm & deduct stock" busy={busy} error={error}
          message="This marks the order confirmed and writes an inventory OUT transaction for each item, reducing your stock on hand."
          onConfirm={doConfirm} onClose={() => setConfirming(false)} />
      )}
      {cancelling && (
        <ConfirmDialog title="Cancel this order?" confirmLabel="Cancel order" busy={busy} error={error}
          message="The order is marked cancelled. No stock is changed. The reserved stock is released back to availability."
          onConfirm={doCancel} onClose={() => setCancelling(false)} />
      )}
      {deleting && (
        <ConfirmDialog title="Delete this order?" confirmLabel="Delete" busy={busy} error={error}
          message="This permanently removes the order and its items. This cannot be undone."
          onConfirm={doDelete} onClose={() => setDeleting(false)} />
      )}
    </Modal>
  );
}
