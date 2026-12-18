import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { SIZES, fmtDate, fmtDateTime } from '../constants';
import { Card, Spinner, Button, Modal, Field, Input, Textarea, Select, ConfirmDialog, Empty } from '../components';

const canManageRoles = ['admin', 'superadmin', 'purchasing'];

const TYPE_META = {
  request: { label: 'Request', verb: 'issues stock OUT', icon: '📤', num: 'REQ' },
  return: { label: 'Return', verb: 'brings stock IN', icon: '📥', num: 'RET' },
};
const STATUS_META = {
  pending: { label: 'Pending', cls: 'bg-amber-100 text-amber-700' },
  approved: { label: 'Approved', cls: 'bg-emerald-100 text-emerald-700' },
  rejected: { label: 'Rejected', cls: 'bg-gray-200 text-gray-500' },
};
const StatusBadge = ({ status }) => {
  const s = STATUS_META[status] || { label: status, cls: 'bg-gray-100 text-gray-600' };
  return <span className={`inline-block text-xs font-bold px-2 py-0.5 rounded-full ${s.cls}`}>{s.label}</span>;
};

// Availability for an item (+ size), from the inventory summary.
function availOf(item, size) {
  if (!item) return null;
  if (item.tracks_size) return size ? (item.sizes?.[size] || 0) : item.total;
  return item.total;
}

// ---------------------------------------------------------------------------
// Create / edit modal
// ---------------------------------------------------------------------------
function FormModal({ form, type, items, onClose, onSaved }) {
  const editing = Boolean(form);
  const ftype = form?.form_type || type;
  const meta = TYPE_META[ftype];
  const [head, setHead] = useState(() => ({
    committee: form?.committee || '',
    requested_by: form?.requested_by || '',
    purpose: form?.purpose || '',
    notes: form?.notes || '',
    form_date: form?.form_date ? String(form.form_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
  }));
  const [lines, setLines] = useState(() =>
    (form?.items || []).map((it) => ({ item_id: String(it.item_id), size: it.size || '', qty: it.qty, notes: it.notes || '' }))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const setH = (k, v) => setHead((f) => ({ ...f, [k]: v }));
  const toFloor = ['pos', 'reseller'].includes((head.committee || '').trim().toLowerCase());

  const itemById = useMemo(() => Object.fromEntries(items.map((i) => [String(i.id), i])), [items]);
  const addLine = () => setLines((l) => [...l, { item_id: '', size: '', qty: 1, notes: '' }]);
  const setLine = (i, k, v) => setLines((l) => l.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const removeLine = (i) => setLines((l) => l.filter((_, j) => j !== i));

  async function submit(e) {
    e.preventDefault();
    const clean = lines.filter((l) => l.item_id && Number(l.qty) > 0);
    if (!clean.length) { setError('Add at least one item with a quantity.'); return; }
    for (const l of clean) {
      const it = itemById[l.item_id];
      if (it?.tracks_size && !l.size) { setError(`Select a size for ${it.name}.`); return; }
    }
    setBusy(true); setError('');
    try {
      const payload = {
        form_type: ftype,
        committee: head.committee, requested_by: head.requested_by, purpose: head.purpose,
        notes: head.notes, form_date: head.form_date,
        items: clean.map((l) => ({ item_id: Number(l.item_id), size: l.size || null, qty: Number(l.qty), notes: l.notes })),
      };
      if (editing) await api.put(`/inventory/forms/${form.id}`, payload);
      else await api.post('/inventory/forms', payload);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title={editing ? `Edit ${meta.label} ${form.form_number}` : `New ${meta.label} Form`} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <div className="text-xs text-gray-500 bg-cloud rounded-lg px-3 py-2">
          {meta.icon} A <b>{meta.label}</b> {meta.verb} once an admin approves it. Nothing moves while it's pending.
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Committee / Department">
            <Input list="dept-options" value={head.committee} onChange={(e) => setH('committee', e.target.value)} placeholder="e.g. Chorale, Records" />
            <datalist id="dept-options"><option value="POS" /><option value="Reseller" /></datalist>
          </Field>
          <Field label="Requested by (person)"><Input value={head.requested_by} onChange={(e) => setH('requested_by', e.target.value)} placeholder="Name" /></Field>
          <Field label="Date"><Input type="date" value={head.form_date} onChange={(e) => setH('form_date', e.target.value)} /></Field>
        </div>
        {toFloor && (
          <div className="text-xs text-navy bg-gold/10 border border-gold/30 rounded-lg px-3 py-2">
            🛒 Department is <b>{head.committee.trim()}</b> — on approval, each approved {ftype === 'return' ? 'returned item will be pulled back OUT of' : 'item will be added INTO'} the POS &amp; Reseller sales stock (matched to the linked store product &amp; size). Approval is blocked if any item isn't linked to a store product.
          </div>
        )}
        <Field label="Purpose"><Input value={head.purpose} onChange={(e) => setH('purpose', e.target.value)} placeholder={ftype === 'return' ? 'Reason for return' : 'What the items are for'} /></Field>

        {/* Line items */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Items</span>
            <Button type="button" variant="outline" className="py-1 px-2 text-xs" onClick={addLine}>+ Add item</Button>
          </div>
          {lines.length === 0 ? (
            <div className="text-center text-sm text-gray-400 border border-dashed border-gray-200 rounded-lg py-6">Add items with “+ Add item”.</div>
          ) : (
            <div className="space-y-2">
              {lines.map((l, i) => {
                const it = itemById[l.item_id];
                const avail = availOf(it, it?.tracks_size ? l.size : null);
                return (
                  <div key={i} className="border border-gray-100 rounded-lg p-2">
                    <div className="grid grid-cols-12 gap-2 items-center">
                      <div className="col-span-12 sm:col-span-5">
                        <Select value={l.item_id} onChange={(e) => setLine(i, 'item_id', e.target.value)}>
                          <option value="">— Select item —</option>
                          {items.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.category})</option>)}
                        </Select>
                      </div>
                      {it?.tracks_size ? (
                        <div className="col-span-5 sm:col-span-3">
                          <Select value={l.size} onChange={(e) => setLine(i, 'size', e.target.value)}>
                            <option value="">— Size —</option>
                            {SIZES.map((s) => <option key={s} value={s}>{s}{it.sizes?.[s] != null ? ` (${it.sizes[s]})` : ''}</option>)}
                          </Select>
                        </div>
                      ) : <div className="hidden sm:block sm:col-span-3" />}
                      <div className="col-span-4 sm:col-span-2">
                        <Input type="number" min="1" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} placeholder="Qty" className="!text-right" />
                      </div>
                      <div className="col-span-3 sm:col-span-2 text-right">
                        <button type="button" onClick={() => removeLine(i)} className="text-xs text-red-400 hover:text-red-600">✕ remove</button>
                      </div>
                    </div>
                    {it && (
                      <div className="mt-1 text-[11px] text-gray-400">
                        On hand{it.tracks_size && l.size ? ` (${l.size})` : ''}: <b className={avail != null && Number(l.qty) > avail && ftype === 'request' ? 'text-red-600' : 'text-navy'}>{avail ?? '—'}</b> {it.unit}
                        {ftype === 'request' && avail != null && Number(l.qty) > avail && <span className="text-red-500 font-semibold"> · exceeds stock</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <Field label="Notes (optional)"><Textarea rows={2} value={head.notes} onChange={(e) => setH('notes', e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="gold" disabled={busy}>{busy ? 'Saving…' : (editing ? 'Save changes' : 'Create (pending)')}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Detail modal — view, approve/reject, edit, delete, print
// ---------------------------------------------------------------------------
function DetailModal({ id, canManage, canApprove, onClose, onChanged, onEdit }) {
  const [f, setF] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);

  async function load() { try { setF(await api.get(`/inventory/forms/${id}`)); } catch (e) { setError(e.message); } }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);

  async function decide(action) {
    setBusy(true); setError('');
    try { await api.post(`/inventory/forms/${id}/${action}`, { decided_note: note || null }); await load(); onChanged?.(); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true);
    try { await api.del(`/inventory/forms/${id}`); onChanged?.(); onClose(); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  function printSlip() {
    document.body.classList.add('printing-doc');
    const cleanup = () => { document.body.classList.remove('printing-doc'); window.removeEventListener('afterprint', cleanup); };
    window.addEventListener('afterprint', cleanup);
    window.print();
  }

  if (!f) return <Modal title="Form" onClose={onClose}>{error ? <div className="text-red-600 text-sm">{error}</div> : <Spinner />}</Modal>;
  const meta = TYPE_META[f.form_type];

  return (
    <Modal title={`${meta.label} ${f.form_number}`} onClose={onClose} wide>
      <div className="space-y-4">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2 no-print">{error}</div>}

        {/* Printable document */}
        <div className="doc-print text-sm text-gray-800">
          <div className="flex items-start justify-between border-b-2 border-navy pb-3 mb-3">
            <div>
              <div className="text-lg font-extrabold text-navy tracking-wide">EFS GARMENTS MANUFACTURING</div>
              <div className="text-xs text-gray-500">Inventory {meta.label} Form</div>
            </div>
            <div className="text-right">
              <div className="text-xl font-extrabold text-navy">{f.form_number}</div>
              <div className="mt-1"><StatusBadge status={f.status} /></div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs mb-3">
            <div><span className="text-gray-400">Date:</span> <b>{fmtDate(f.form_date)}</b></div>
            <div><span className="text-gray-400">Type:</span> <b>{meta.label}</b> <span className="text-gray-400">({meta.verb})</span></div>
            <div><span className="text-gray-400">Committee / Dept:</span> <b>{f.committee || '—'}</b></div>
            <div><span className="text-gray-400">Requested by:</span> <b>{f.requested_by || '—'}</b></div>
            <div className="col-span-2"><span className="text-gray-400">Purpose:</span> <b>{f.purpose || '—'}</b></div>
          </div>
          {['pos', 'reseller'].includes((f.committee || '').trim().toLowerCase()) && (
            <div className="no-print text-xs text-navy bg-gold/10 border border-gold/30 rounded-lg px-3 py-2 mb-3">
              🛒 {f.status === 'pending' ? 'On approval, these items' : f.status === 'approved' ? 'These items were' : 'These items would be'} {f.form_type === 'return' ? 'pulled back OUT of' : 'added INTO'} the <b>{f.committee.trim()}</b> sales stock, matched to the linked store product &amp; size.
            </div>
          )}

          <table className="w-full text-sm border border-gray-200">
            <thead className="bg-cloud text-left">
              <tr>
                <th className="px-3 py-2 font-semibold">#</th>
                <th className="px-3 py-2 font-semibold">Item</th>
                <th className="px-3 py-2 font-semibold">Category</th>
                <th className="px-3 py-2 font-semibold text-center">Size</th>
                <th className="px-3 py-2 font-semibold text-right">Qty</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {f.items.map((it, idx) => (
                <tr key={it.id}>
                  <td className="px-3 py-2 text-gray-400">{idx + 1}</td>
                  <td className="px-3 py-2 font-medium text-navy">{it.item_name}{it.notes ? <span className="block text-[11px] font-normal text-gray-400">{it.notes}</span> : null}</td>
                  <td className="px-3 py-2 text-gray-500">{it.category || '—'}</td>
                  <td className="px-3 py-2 text-center">{it.size || '—'}</td>
                  <td className="px-3 py-2 text-right font-semibold">{it.qty} <span className="text-gray-400 font-normal">{it.unit}</span></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-cloud font-bold text-navy"><td className="px-3 py-2" colSpan={4}>Total</td><td className="px-3 py-2 text-right">{f.items.reduce((a, x) => a + x.qty, 0)}</td></tr>
            </tfoot>
          </table>

          {f.notes && <div className="mt-2 text-xs"><span className="text-gray-400">Notes:</span> {f.notes}</div>}
          {f.decided_note && <div className="mt-1 text-xs"><span className="text-gray-400">{f.status === 'rejected' ? 'Rejection note' : 'Approval note'}:</span> {f.decided_note}</div>}

          {/* Signatures */}
          <div className="grid grid-cols-2 gap-8 mt-8 text-xs">
            <div>
              <div className="border-t border-gray-400 pt-1">Requested / Prepared by</div>
              <div className="text-gray-500">{f.created_by_name || '—'}</div>
            </div>
            <div>
              <div className="border-t border-gray-400 pt-1">Approved by</div>
              <div className="text-gray-500">{f.approved_by_name ? `${f.approved_by_name} · ${fmtDateTime(f.approved_at)}` : '____________________'}</div>
            </div>
          </div>
        </div>

        {/* Approve / reject controls */}
        {f.status === 'pending' && canApprove && (
          <div className="no-print rounded-lg border border-gray-200 p-3 space-y-2">
            <Field label="Decision note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. released to Chorale head" /></Field>
            <div className="flex gap-2">
              <Button variant="gold" disabled={busy} onClick={() => decide('approve')}>✅ Approve & move stock</Button>
              <Button variant="outline" disabled={busy} onClick={() => decide('reject')}>✖ Reject</Button>
            </div>
            <p className="text-[11px] text-gray-400">
              Approving {f.form_type === 'request' ? 'deducts' : 'adds'} the listed stock{f.form_type === 'request' ? ' (blocked if any line exceeds what is on hand)' : ''}.
            </p>
          </div>
        )}

        {/* Footer actions */}
        <div className="no-print flex justify-between gap-2 pt-2 border-t border-gray-100">
          <div>
            {canApprove && <Button variant="ghost" className="text-red-600" onClick={() => setConfirmDel(true)}>🗑 Delete</Button>}
          </div>
          <div className="flex gap-2">
            {f.status === 'pending' && canManage && <Button variant="outline" onClick={() => { onEdit(f); onClose(); }}>✏️ Edit</Button>}
            <Button variant="outline" onClick={printSlip}>🖨️ Print</Button>
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
      </div>
      {confirmDel && (
        <ConfirmDialog
          title={`Delete ${f.form_number}?`}
          message={f.status === 'approved'
            ? `This form already moved stock. Deleting it will REVERSE that movement (${f.form_type === 'request' ? 'add the items back' : 'remove the returned items'}). This cannot be undone.`
            : 'This permanently removes the form. This cannot be undone.'}
          confirmLabel="Delete form" busy={busy} onConfirm={remove} onClose={() => setConfirmDel(false)} />
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------
export default function InventoryForms() {
  const { user } = useAuth();
  const canManage = canManageRoles.includes(user.role);
  const canApprove = ['admin', 'superadmin'].includes(user.role);

  const [type, setType] = useState('request');
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [create, setCreate] = useState(null); // 'request' | 'return'
  const [editForm, setEditForm] = useState(null);
  const [detailId, setDetailId] = useState(null);

  async function load() {
    const params = new URLSearchParams({ type });
    if (status) params.set('status', status);
    const [r, inv] = await Promise.all([api.get(`/inventory/forms?${params}`), api.get('/inventory/summary')]);
    setRows(r); setItems(inv);
  }
  async function loadAll() { setLoading(true); await load(); setLoading(false); }
  useEffect(() => { loadAll(); /* eslint-disable-next-line */ }, [type, status]);

  const meta = TYPE_META[type];
  const pendingCount = rows.filter((r) => r.status === 'pending').length;

  return (
    <div>
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <p className="text-sm text-gray-500">Approval-gated stock requests &amp; returns — stock moves only when an admin approves.</p>
        <div className="flex gap-2">
          {canManage && <Button variant="outline" onClick={() => setCreate('request')}>📤 New Request</Button>}
          {canManage && <Button variant="gold" onClick={() => setCreate('return')}>📥 New Return</Button>}
        </div>
      </div>

      {/* Type tabs */}
      <div className="flex gap-1 bg-cloud rounded-lg p-1 mb-4 w-fit">
        {['request', 'return'].map((t) => (
          <button key={t} onClick={() => setType(t)}
            className={`px-4 py-1.5 rounded-md text-sm font-semibold transition ${type === t ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-navy'}`}>
            {TYPE_META[t].icon} {TYPE_META[t].label}s
          </button>
        ))}
      </div>

      {/* Status filter */}
      <div className="flex flex-wrap gap-2 mb-4">
        {[['', 'All'], ['pending', `Pending${pendingCount && status === '' ? ` (${pendingCount})` : ''}`], ['approved', 'Approved'], ['rejected', 'Rejected']].map(([k, label]) => (
          <button key={k || 'all'} onClick={() => setStatus(k)}
            className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition ${status === k ? 'bg-navy text-white border-navy' : 'bg-white text-gray-600 border-gray-300 hover:border-navy'}`}>
            {label}
          </button>
        ))}
      </div>

      {loading ? <Spinner /> : rows.length === 0 ? (
        <Empty>No {meta.label.toLowerCase()} forms{status ? ` (${status})` : ''} yet.{canManage ? ` Create one with “${meta.icon} New ${meta.label}”.` : ''}</Empty>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-navy text-white text-left">
                <tr>
                  {['Form #', 'Date', 'Committee / Dept', 'Requested by', 'Items', 'Status', 'Prepared by', ''].map((h) => (
                    <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-cloud cursor-pointer" onClick={() => setDetailId(r.id)}>
                    <td className="px-4 py-3 font-bold text-navy whitespace-nowrap">{r.form_number}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-500">{fmtDate(r.form_date)}</td>
                    <td className="px-4 py-3 text-gray-700">{r.committee || '—'}</td>
                    <td className="px-4 py-3 text-gray-700">{r.requested_by || '—'}</td>
                    <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{r.item_count} line{r.item_count !== 1 ? 's' : ''} · {r.qty_total} pcs</td>
                    <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                    <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{r.created_by_name || '—'}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap"><button className="text-xs text-navy hover:underline" onClick={(e) => { e.stopPropagation(); setDetailId(r.id); }}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {create && <FormModal type={create} items={items} onClose={() => setCreate(null)} onSaved={loadAll} />}
      {editForm && <FormModal form={editForm} items={items} onClose={() => setEditForm(null)} onSaved={loadAll} />}
      {detailId && (
        <DetailModal id={detailId} canManage={canManage} canApprove={canApprove}
          onClose={() => setDetailId(null)} onChanged={loadAll} onEdit={(f) => setEditForm(f)} />
      )}
    </div>
  );
}
