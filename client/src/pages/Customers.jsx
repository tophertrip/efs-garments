import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { fmtDate, peso } from '../constants';
import { Card, Spinner, Button, Modal, Field, Input, Select, Empty, ConfirmDialog, StageBadge } from '../components';
import CategoryManager from '../CategoryManager';

const DEFAULT_SOURCES = ['Referral', 'Social Media'];
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const sourceBadge = {
  Referral: 'bg-green-100 text-green-700',
  'Social Media': 'bg-blue-100 text-blue-700',
  // legacy values (kept so old records still show a colored badge)
  facebook: 'bg-blue-100 text-blue-700',
  instagram: 'bg-pink-100 text-pink-700',
  referral: 'bg-green-100 text-green-700',
};
const badgeClass = (s) => sourceBadge[s] || 'bg-gray-100 text-gray-600';

const DEFAULT_TYPES = ['Company Non-Brethren', 'Company Brethren', 'Non-Brethren Projects', 'Brethren Projects', 'MCGI Committees'];
const typeBadge = {
  'Company Non-Brethren': 'bg-indigo-100 text-indigo-700',
  'Company Brethren': 'bg-teal-100 text-teal-700',
  'Non-Brethren Projects': 'bg-sky-100 text-sky-700',
  'Brethren Projects': 'bg-emerald-100 text-emerald-700',
  'MCGI Committees': 'bg-amber-100 text-amber-700',
};
const typeBadgeClass = (t) => typeBadge[t] || 'bg-gray-100 text-gray-600';

// Philippine regions in natural order (text sort would put "Region 10" before "Region 2").
const REGION_ORDER = [
  'Region 1', 'Region 2', 'Region 3', 'Region 4', 'Region 5', 'Region 6',
  'Region 7', 'Region 8', 'Region 9', 'Region 10', 'Region 11', 'Region 12',
  'NCR District 1', 'NCR District 2', 'NCR District 3', 'NCR District 4', 'NCR District 5', 'NCR District 6',
  'National Level', 'Abroad',
];
// Non-geographic region options always offered in addition to the PH regions.
const EXTRA_REGIONS = ['National Level', 'Abroad'];
const regionRank = (r) => { const i = REGION_ORDER.indexOf(r); return i === -1 ? 999 : i; };
const orderRegions = (list) => [...new Set(list)].sort((a, b) => regionRank(a) - regionRank(b) || a.localeCompare(b));

function CustomerModal({ customer, sources, types, areas, onAreaAdded, onClose, onSaved }) {
  const editing = Boolean(customer);
  const [form, setForm] = useState(() => ({
    company: customer?.company || '',
    name: customer?.name || '',
    contact: customer?.contact || '',
    messenger_name: customer?.messenger_name || '',
    source: customer?.source || 'Social Media',
    type: customer?.type || '',
    region: customer?.region || '',
    province: customer?.province || '',
  }));
  const [projects, setProjects] = useState(null);
  useEffect(() => {
    if (!customer?.id) { setProjects([]); return; }
    let alive = true;
    api.get(`/customers/${customer.id}/projects`).then((r) => { if (alive) setProjects(r); }).catch(() => { if (alive) setProjects([]); });
    return () => { alive = false; };
  }, [customer?.id]);
  const [creatingSource, setCreatingSource] = useState(false);
  const [newSource, setNewSource] = useState('');
  const [creatingType, setCreatingType] = useState(false);
  const [newType, setNewType] = useState('');
  const [addingPlace, setAddingPlace] = useState(false);
  const [newPlace, setNewPlace] = useState('');
  const [savingPlace, setSavingPlace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Make sure the current value is always selectable, plus all known sources.
  const sourceOptions = [...new Set([...(sources || DEFAULT_SOURCES), form.source].filter(Boolean))];
  const typeOptions = [...new Set([...(types || DEFAULT_TYPES), form.type].filter(Boolean))];

  // Region → province/city options, derived from the configurable areas list.
  const regions = orderRegions([...(areas || []).map((a) => a.region), ...EXTRA_REGIONS, form.region].filter(Boolean));
  const provinceOptions = [
    ...new Set((areas || []).filter((a) => a.region === form.region).map((a) => a.province)
      .concat(form.province && form.region ? [form.province] : [])),
  ].sort((a, b) => a.localeCompare(b));
  const provinceLabel = form.region === 'NCR' ? 'City / Municipality' : 'Province';

  function addSource() {
    const s = newSource.trim(); // keep case (e.g. "Social Media")
    if (!s) return;
    setForm({ ...form, source: s });
    setCreatingSource(false);
    setNewSource('');
  }

  function addType() {
    const t = newType.trim(); // keep case (e.g. "MCGI Committees")
    if (!t) return;
    setForm({ ...form, type: t });
    setCreatingType(false);
    setNewType('');
  }

  async function addPlace() {
    const name = newPlace.trim();
    if (!name || !form.region) return;
    setSavingPlace(true);
    try {
      await api.post('/areas', { region: form.region, province: name });
      setForm((f) => ({ ...f, province: name }));
      setAddingPlace(false); setNewPlace('');
      onAreaAdded?.(); // refresh the shared list so the new place appears everywhere
    } catch (e) { setError(e.message); } finally { setSavingPlace(false); }
  }

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Name is required'); return; }
    setBusy(true);
    try {
      if (editing) await api.put(`/customers/${customer.id}`, form);
      else await api.post('/customers', form);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title={editing ? 'Edit Customer' : 'New Customer'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
        <Field label="Company"><Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} placeholder="Organization / business name" /></Field>
        <Field label="Name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Contact person" /></Field>
        <Field label="Contact number"><Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></Field>
        <Field label="Messenger name"><Input value={form.messenger_name} onChange={(e) => setForm({ ...form, messenger_name: e.target.value })} /></Field>
        <Field label="Source">
          {!creatingSource ? (
            <div className="flex gap-2">
              <Select value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
                {sourceOptions.map((s) => <option key={s} value={s}>{cap(s)}</option>)}
              </Select>
              <Button type="button" variant="outline" onClick={() => setCreatingSource(true)} className="whitespace-nowrap">+ New</Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Input autoFocus placeholder="New source" value={newSource}
                onChange={(e) => setNewSource(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSource(); } }} />
              <Button type="button" variant="gold" onClick={addSource} className="whitespace-nowrap">Add</Button>
              <Button type="button" variant="ghost" onClick={() => { setCreatingSource(false); setNewSource(''); }}>Cancel</Button>
            </div>
          )}
        </Field>
        <Field label="Customer type">
          {!creatingType ? (
            <div className="flex gap-2">
              <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                <option value="">— Select —</option>
                {typeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
              <Button type="button" variant="outline" onClick={() => setCreatingType(true)} className="whitespace-nowrap">+ New</Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Input autoFocus placeholder="New type (e.g. MCGI Committees)" value={newType}
                onChange={(e) => setNewType(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addType(); } }} />
              <Button type="button" variant="gold" onClick={addType} className="whitespace-nowrap">Add</Button>
              <Button type="button" variant="ghost" onClick={() => { setCreatingType(false); setNewType(''); }}>Cancel</Button>
            </div>
          )}
        </Field>

        {/* Location: region → province/city (configurable PH geographic coverage) */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Region">
            <Select value={form.region} onChange={(e) => { setForm({ ...form, region: e.target.value, province: '' }); setAddingPlace(false); }}>
              <option value="">— Select —</option>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
          <Field label={provinceLabel}>
            {!addingPlace ? (
              <div className="flex gap-2">
                <Select value={form.province} disabled={!form.region}
                  onChange={(e) => setForm({ ...form, province: e.target.value })}>
                  <option value="">{form.region ? '— Select —' : 'Pick a region first'}</option>
                  {provinceOptions.map((p) => <option key={p} value={p}>{p}</option>)}
                </Select>
                <Button type="button" variant="outline" disabled={!form.region} title="Add a place to this region"
                  onClick={() => setAddingPlace(true)} className="whitespace-nowrap">+</Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Input autoFocus placeholder={`New ${provinceLabel.toLowerCase()}`} value={newPlace}
                  onChange={(e) => setNewPlace(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addPlace(); } }} />
                <Button type="button" variant="gold" disabled={savingPlace} onClick={addPlace} className="whitespace-nowrap">{savingPlace ? '…' : 'Add'}</Button>
                <Button type="button" variant="ghost" onClick={() => { setAddingPlace(false); setNewPlace(''); }}>✕</Button>
              </div>
            )}
          </Field>
        </div>

        {editing && (
          <div className="pt-1">
            <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">
              Projects / Job Orders{projects ? ` (${projects.length})` : ''}
            </div>
            {projects === null ? (
              <p className="text-sm text-gray-400">Loading…</p>
            ) : projects.length === 0 ? (
              <p className="text-sm text-gray-400">No projects yet for this customer.</p>
            ) : (
              <div className="rounded-lg border border-gray-100 divide-y divide-gray-100 max-h-56 overflow-y-auto">
                {projects.map((p) => (
                  <Link key={p.id} to={`/projects/${p.id}`}
                    className="flex items-center gap-2 px-3 py-2 hover:bg-cloud transition-colors">
                    <span className="font-bold text-navy whitespace-nowrap">{p.job_order_number}</span>
                    <span className="text-sm text-gray-600 truncate flex-1 min-w-0">{p.project_name || '—'}</span>
                    <StageBadge status={p.status} />
                    <span className="text-sm font-medium text-navy whitespace-nowrap">{peso(p.total_amount)}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2"><Button variant="ghost" type="button" onClick={onClose}>Cancel</Button><Button variant="gold" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}

export default function Customers() {
  const { isAdmin } = useAuth();
  const { id: routeId } = useParams();
  const navigate = useNavigate();
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [show, setShow] = useState(false);
  const [editCustomer, setEditCustomer] = useState(null);
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [view, setView] = useState('card'); // 'card' | 'list'
  const [showCats, setShowCats] = useState(false);
  const [managedSources, setManagedSources] = useState([]);
  const [managedTypes, setManagedTypes] = useState([]);
  const [areas, setAreas] = useState([]);
  const [regionFilter, setRegionFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [showTypes, setShowTypes] = useState(false);

  async function load() {
    setLoading(true);
    setCustomers(await api.get('/customers'));
    setLoading(false);
  }
  function loadSources() { api.get('/customer-sources').then(setManagedSources).catch(() => {}); }
  function loadTypes() { api.get('/customer-types').then(setManagedTypes).catch(() => {}); }
  function loadAreas() { api.get('/areas').then(setAreas).catch(() => {}); }
  useEffect(() => { load(); loadSources(); loadTypes(); loadAreas(); }, []);

  // Deep link: /customers/:id (e.g. from a project) opens that customer's detail.
  useEffect(() => {
    if (!routeId || !customers.length) return;
    const c = customers.find((x) => String(x.id) === String(routeId));
    if (c) setEditCustomer(c);
  }, [routeId, customers]);

  async function confirmDelete() {
    setDeleting(true);
    setDeleteError('');
    try {
      await api.del(`/customers/${toDelete.id}`);
      setToDelete(null);
      load();
    } catch (e) { setDeleteError(e.message); } finally { setDeleting(false); }
  }

  const allSources = useMemo(
    () => [...new Set([...(managedSources.length ? managedSources : DEFAULT_SOURCES), ...customers.map((c) => c.source).filter(Boolean)])],
    [customers, managedSources]
  );

  const allTypes = useMemo(
    () => [...new Set([...(managedTypes.length ? managedTypes : DEFAULT_TYPES), ...customers.map((c) => c.type).filter(Boolean)])],
    [customers, managedTypes]
  );

  // Regions available to filter by — from the configured areas plus any already on customers.
  const regionOptions = useMemo(
    () => orderRegions([...areas.map((a) => a.region), ...EXTRA_REGIONS, ...customers.map((c) => c.region).filter(Boolean)]),
    [areas, customers]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (sourceFilter && c.source !== sourceFilter) return false;
      if (typeFilter && c.type !== typeFilter) return false;
      if (regionFilter && c.region !== regionFilter) return false;
      if (!q) return true;
      return [c.company, c.name, c.contact, c.messenger_name, c.region, c.province, c.type].some((v) => (v || '').toLowerCase().includes(q));
    });
  }, [customers, search, sourceFilter, typeFilter, regionFilter]);

  function exportCsv() {
    const headers = ['Company', 'Contact Person', 'Contact', 'Messenger', 'Source', 'Type', 'Region', 'Province/City', 'Projects', 'Since'];
    const rows = filtered.map((c) => [
      c.company || '', c.name, c.contact || '', c.messenger_name || '', c.source || '', c.type || '', c.region || '', c.province || '', c.project_count, c.created_at,
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `efs-customers-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-navy">Customers</h1>
          <p className="text-gray-500 text-sm">
            {filtered.length} of {customers.length} customer{customers.length !== 1 ? 's' : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={exportCsv} disabled={!filtered.length}>⬇ Export CSV</Button>
          {isAdmin && <Button variant="outline" onClick={() => setShowCats(true)}>🏷 Sources</Button>}
          {isAdmin && <Button variant="outline" onClick={() => setShowTypes(true)}>👥 Types</Button>}
          <Button variant="gold" onClick={() => setShow(true)}>+ New Customer</Button>
        </div>
      </div>

      {showCats && (
        <CategoryManager
          title="Manage Customer Sources"
          subtitle="Rename updates all customers with that source. Deleting clears it from those customers."
          load={() => api.get('/customer-sources').then((a) => a.map((s) => ({ id: s, label: s })))}
          onAdd={(name) => api.post('/customer-sources', { name })}
          onRename={(item, name) => api.put('/customer-sources', { old: item.label, new: name })}
          onDelete={(item) => api.del(`/customer-sources?name=${encodeURIComponent(item.label)}`)}
          onChanged={() => { loadSources(); load(); }}
          onClose={() => setShowCats(false)}
        />
      )}

      {showTypes && (
        <CategoryManager
          title="Manage Customer Types"
          subtitle="Rename updates all customers with that type. Deleting clears it from those customers."
          load={() => api.get('/customer-types').then((a) => a.map((s) => ({ id: s, label: s })))}
          onAdd={(name) => api.post('/customer-types', { name })}
          onRename={(item, name) => api.put('/customer-types', { old: item.label, new: name })}
          onDelete={(item) => api.del(`/customer-types?name=${encodeURIComponent(item.label)}`)}
          onChanged={() => { loadTypes(); load(); }}
          onClose={() => setShowTypes(false)}
        />
      )}

      {/* Controls: search, source filter, view toggle */}
      <Card className="p-4 mb-4">
        <div className="flex flex-wrap gap-3 items-center">
          <Input
            className="flex-1 min-w-[180px]"
            placeholder="🔍 Search company, name, contact…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select className="max-w-[170px]" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
            <option value="">All sources</option>
            {allSources.map((s) => <option key={s} value={s}>{cap(s)}</option>)}
          </Select>
          <Select className="max-w-[170px]" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="">All types</option>
            {allTypes.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
          <Select className="max-w-[170px]" value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
            <option value="">All regions</option>
            {regionOptions.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
          <div className="flex gap-1 bg-cloud rounded-lg p-1 ml-auto">
            {[['card', '▦ Cards'], ['list', '☰ List']].map(([k, lbl]) => (
              <button key={k} onClick={() => setView(k)}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition ${
                  view === k ? 'bg-navy text-white' : 'text-gray-500 hover:text-navy'}`}>
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {loading ? <Spinner /> : filtered.length === 0 ? (
        <Card className="p-8"><Empty>No customers match your filters.</Empty></Card>
      ) : view === 'card' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((c) => (
            <Card key={c.id} className="p-5">
              <div className="flex items-start justify-between">
                <div className="min-w-0">
                  {c.company && <div className="font-bold text-navy truncate">🏢 {c.company}</div>}
                  <div className={c.company ? 'text-sm text-gray-700 truncate' : 'font-bold text-navy truncate'}>
                    {c.company ? `👤 ${c.name}` : c.name}
                  </div>
                  {c.messenger_name && <div className="text-xs text-gray-500">💬 {c.messenger_name}</div>}
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  {c.type && <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${typeBadgeClass(c.type)}`}>{c.type}</span>}
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badgeClass(c.source)}`}>{cap(c.source)}</span>
                </div>
              </div>
              <div className="mt-3 text-sm text-gray-600">{c.contact || 'No contact info'}</div>
              {(c.region || c.province) && (
                <div className="mt-1 text-xs text-gray-500">📍 {[c.province, c.region].filter(Boolean).join(', ')}</div>
              )}
              <div className="mt-4 flex items-center justify-between text-sm">
                <span className="font-semibold text-navy">{c.project_count} project{c.project_count !== 1 ? 's' : ''}</span>
                <span className="text-xs text-gray-400">since {fmtDate(c.created_at)}</span>
              </div>
              <div className="mt-3 pt-3 border-t border-gray-100 flex justify-end gap-4">
                <button onClick={() => setEditCustomer(c)} className="text-xs font-medium text-navy hover:underline">✏️ Edit</button>
                {isAdmin && (
                  <button onClick={() => { setDeleteError(''); setToDelete(c); }} className="text-xs font-medium text-red-600 hover:text-red-700">🗑 Delete</button>
                )}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-navy text-white text-left">
                <tr>
                  {['Company', 'Contact Person', 'Contact #', 'Source', 'Type', 'Location', 'Projects', ''].map((h) => (
                    <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-cloud">
                    <td className="px-4 py-3 font-semibold text-navy">{c.company || <span className="text-gray-400 font-normal">—</span>}</td>
                    <td className="px-4 py-3">{c.name}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{c.contact || '—'}</td>
                    <td className="px-4 py-3"><span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badgeClass(c.source)}`}>{cap(c.source)}</span></td>
                    <td className="px-4 py-3">{c.type ? <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${typeBadgeClass(c.type)}`}>{c.type}</span> : <span className="text-gray-400">—</span>}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-600">{c.region ? `${c.region}${c.province ? ` · ${c.province}` : ''}` : <span className="text-gray-400">—</span>}</td>
                    <td className="px-4 py-3">{c.project_count}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <button onClick={() => setEditCustomer(c)} className="text-xs font-medium text-navy hover:underline">✏️ Edit</button>
                      {isAdmin && (
                        <button onClick={() => { setDeleteError(''); setToDelete(c); }} className="text-xs font-medium text-red-600 hover:text-red-700 ml-3">🗑 Delete</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {show && <CustomerModal sources={allSources} types={allTypes} areas={areas} onAreaAdded={loadAreas} onClose={() => setShow(false)} onSaved={load} />}
      {editCustomer && <CustomerModal customer={editCustomer} sources={allSources} types={allTypes} areas={areas} onAreaAdded={loadAreas} onClose={() => { setEditCustomer(null); if (routeId) navigate('/customers', { replace: true }); }} onSaved={load} />}
      {toDelete && (
        <ConfirmDialog
          title={`Delete ${toDelete.company || toDelete.name}?`}
          message={`This permanently removes the customer record${toDelete.company ? ` (${toDelete.name})` : ''}. This cannot be undone.`}
          confirmLabel="Delete customer"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => setToDelete(null)}
        />
      )}
    </div>
  );
}
