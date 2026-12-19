import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import {
  peso, fmtDate, EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABEL, PAY_TYPES, PAY_TYPE_LABEL,
  EMPLOYEE_STATUSES, CIVIL_STATUSES,
} from '../constants';
import { Card, Spinner, Button, Modal, Field, Input, Textarea, Select, ConfirmDialog, PageHeader } from '../components';

const STATUS_TONE = {
  active: 'bg-emerald-100 text-emerald-700',
  inactive: 'bg-gray-200 text-gray-500',
  separated: 'bg-red-100 text-red-700',
};
function StatusBadge({ status }) {
  const s = status || 'active';
  return <span className={`text-xs font-bold px-2 py-0.5 rounded-full capitalize ${STATUS_TONE[s] || 'bg-gray-200 text-gray-600'}`}>{s}</span>;
}
function Avatar({ src, name }) {
  const initials = (name || '?').replace(/[^A-Za-z0-9 ]/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '•';
  return (
    <div className="h-9 w-9 rounded-full overflow-hidden bg-navy-light flex-shrink-0">
      {src ? <img src={src} alt="" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
        : <div className="h-full w-full flex items-center justify-center text-white text-xs font-bold">{initials}</div>}
    </div>
  );
}
const payUnit = (t) => ({ monthly: '/mo', semi_monthly: '/cutoff', daily: '/day', hourly: '/hr', piece_rate: '/pc' }[t] || '');

function Section({ title, children }) {
  return (
    <div className="pt-1">
      <div className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-2">{title}</div>
      {children}
    </div>
  );
}

function EmployeeModal({ emp, departments, onClose, onSaved }) {
  const editing = Boolean(emp);
  const [f, setF] = useState(() => ({
    employee_code: emp?.employee_code || '', first_name: emp?.first_name || '', middle_name: emp?.middle_name || '',
    last_name: emp?.last_name || '', suffix: emp?.suffix || '', photo_url: emp?.photo_url || '',
    position: emp?.position || '', department: emp?.department || '', employment_type: emp?.employment_type || '',
    status: emp?.status || 'active',
    date_hired: emp?.date_hired ? String(emp.date_hired).slice(0, 10) : '',
    date_regularized: emp?.date_regularized ? String(emp.date_regularized).slice(0, 10) : '',
    date_separated: emp?.date_separated ? String(emp.date_separated).slice(0, 10) : '',
    pay_type: emp?.pay_type || '', rate: emp?.rate ?? '',
    sss_no: emp?.sss_no || '', philhealth_no: emp?.philhealth_no || '', pagibig_no: emp?.pagibig_no || '', tin: emp?.tin || '',
    birthdate: emp?.birthdate ? String(emp.birthdate).slice(0, 10) : '', gender: emp?.gender || '', civil_status: emp?.civil_status || '',
    mobile: emp?.mobile || '', email: emp?.email || '', address: emp?.address || '',
    region: emp?.region || '', province: emp?.province || '', city: emp?.city || '', barangay: emp?.barangay || '',
    emergency_name: emp?.emergency_name || '', emergency_relation: emp?.emergency_relation || '', emergency_contact: emp?.emergency_contact || '',
    notes: emp?.notes || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));

  async function submit(e) {
    e.preventDefault();
    if (!f.first_name.trim() || !f.last_name.trim()) { setError('First name and last name are required.'); return; }
    setBusy(true); setError('');
    try {
      if (editing) await api.put(`/employees/${emp.id}`, f);
      else await api.post('/employees', f);
      onSaved(); onClose();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title={editing ? `Edit — ${emp.first_name} ${emp.last_name}` : 'New Employee'} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}

        <Section title="Personal">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label="First name" required><Input value={f.first_name} onChange={(e) => set('first_name', e.target.value)} /></Field>
            <Field label="Middle name"><Input value={f.middle_name} onChange={(e) => set('middle_name', e.target.value)} /></Field>
            <Field label="Last name" required><Input value={f.last_name} onChange={(e) => set('last_name', e.target.value)} /></Field>
            <Field label="Suffix"><Input value={f.suffix} onChange={(e) => set('suffix', e.target.value)} placeholder="Jr., Sr., III" /></Field>
            <Field label="Birthdate"><Input type="date" value={f.birthdate} onChange={(e) => set('birthdate', e.target.value)} /></Field>
            <Field label="Gender"><Select value={f.gender} onChange={(e) => set('gender', e.target.value)}><option value="">—</option><option>Male</option><option>Female</option></Select></Field>
            <Field label="Civil status"><Select value={f.civil_status} onChange={(e) => set('civil_status', e.target.value)}><option value="">—</option>{CIVIL_STATUSES.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            <Field label="Photo URL"><Input value={f.photo_url} onChange={(e) => set('photo_url', e.target.value)} placeholder="https://…" /></Field>
          </div>
        </Section>

        <Section title="Employment">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field label="Employee code"><Input value={f.employee_code} onChange={(e) => set('employee_code', e.target.value)} placeholder="e.g. EMP-001" /></Field>
            <Field label="Position"><Input value={f.position} onChange={(e) => set('position', e.target.value)} placeholder="e.g. Sewer, Cutter" /></Field>
            <Field label="Department">
              <Input list="dept-list" value={f.department} onChange={(e) => set('department', e.target.value)} placeholder="e.g. Sewing, Cutting" />
              <datalist id="dept-list">{departments.map((d) => <option key={d} value={d} />)}</datalist>
            </Field>
            <Field label="Employment type"><Select value={f.employment_type} onChange={(e) => set('employment_type', e.target.value)}><option value="">—</option>{EMPLOYMENT_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
            <Field label="Status"><Select value={f.status} onChange={(e) => set('status', e.target.value)}>{EMPLOYEE_STATUSES.map((s) => <option key={s} value={s} className="capitalize">{s}</option>)}</Select></Field>
            <Field label="Date hired"><Input type="date" value={f.date_hired} onChange={(e) => set('date_hired', e.target.value)} /></Field>
            <Field label="Date regularized"><Input type="date" value={f.date_regularized} onChange={(e) => set('date_regularized', e.target.value)} /></Field>
            {f.status === 'separated' && <Field label="Date separated"><Input type="date" value={f.date_separated} onChange={(e) => set('date_separated', e.target.value)} /></Field>}
          </div>
        </Section>

        <Section title="Compensation">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field label="Pay type"><Select value={f.pay_type} onChange={(e) => set('pay_type', e.target.value)}><option value="">—</option>{PAY_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
            <Field label={`Rate ${payUnit(f.pay_type) ? `(${payUnit(f.pay_type)})` : ''}`}><Input type="number" min="0" step="0.01" value={f.rate} onChange={(e) => set('rate', e.target.value)} placeholder="₱0.00" /></Field>
          </div>
        </Section>

        <Section title="Government IDs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label="SSS"><Input value={f.sss_no} onChange={(e) => set('sss_no', e.target.value)} /></Field>
            <Field label="PhilHealth"><Input value={f.philhealth_no} onChange={(e) => set('philhealth_no', e.target.value)} /></Field>
            <Field label="Pag-IBIG"><Input value={f.pagibig_no} onChange={(e) => set('pagibig_no', e.target.value)} /></Field>
            <Field label="TIN"><Input value={f.tin} onChange={(e) => set('tin', e.target.value)} /></Field>
          </div>
        </Section>

        <Section title="Contact & address">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field label="Mobile"><Input value={f.mobile} onChange={(e) => set('mobile', e.target.value)} placeholder="09xx xxx xxxx" /></Field>
            <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
            <Field label="Barangay"><Input value={f.barangay} onChange={(e) => set('barangay', e.target.value)} /></Field>
            <Field label="City / Municipality"><Input value={f.city} onChange={(e) => set('city', e.target.value)} /></Field>
            <Field label="Province"><Input value={f.province} onChange={(e) => set('province', e.target.value)} /></Field>
            <Field label="Region"><Input value={f.region} onChange={(e) => set('region', e.target.value)} /></Field>
          </div>
          <div className="mt-3"><Field label="Street / House address"><Input value={f.address} onChange={(e) => set('address', e.target.value)} /></Field></div>
        </Section>

        <Section title="Emergency contact">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field label="Name"><Input value={f.emergency_name} onChange={(e) => set('emergency_name', e.target.value)} /></Field>
            <Field label="Relationship"><Input value={f.emergency_relation} onChange={(e) => set('emergency_relation', e.target.value)} placeholder="e.g. Spouse" /></Field>
            <Field label="Contact no."><Input value={f.emergency_contact} onChange={(e) => set('emergency_contact', e.target.value)} /></Field>
          </div>
        </Section>

        <Field label="Notes"><Textarea rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Anything else to record" /></Field>

        <div className="flex justify-end gap-2 border-t border-gray-100 pt-3">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="gold" disabled={busy}>{busy ? 'Saving…' : 'Save employee'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export default function Employees() {
  const { isAdmin } = useAuth();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('active');
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [delBusy, setDelBusy] = useState(false);

  async function load() {
    setLoading(true);
    try { setRows(await api.get('/employees')); } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  const departments = useMemo(() => [...new Set(rows.map((r) => r.department).filter(Boolean))].sort(), [rows]);
  const shown = rows.filter((r) => {
    if (status && (r.status || 'active') !== status) return false;
    if (dept && r.department !== dept) return false;
    if (type && r.employment_type !== type) return false;
    if (q) {
      const hay = `${r.first_name} ${r.middle_name || ''} ${r.last_name} ${r.employee_code || ''} ${r.position || ''} ${r.department || ''}`.toLowerCase();
      if (!hay.includes(q.toLowerCase())) return false;
    }
    return true;
  });

  const activeCount = rows.filter((r) => (r.status || 'active') === 'active').length;
  const regCount = rows.filter((r) => r.employment_type === 'regular' && r.status === 'active').length;
  const pieceCount = rows.filter((r) => r.employment_type === 'piece_rate' && r.status === 'active').length;

  function exportCsv() {
    const headers = ['Code', 'Last name', 'First name', 'Middle', 'Position', 'Department', 'Type', 'Status', 'Date hired', 'Pay type', 'Rate', 'Mobile', 'Email', 'SSS', 'PhilHealth', 'Pag-IBIG', 'TIN'];
    const lines = shown.map((r) => [r.employee_code, r.last_name, r.first_name, r.middle_name, r.position, r.department,
      EMPLOYMENT_TYPE_LABEL[r.employment_type] || r.employment_type, r.status, r.date_hired ? String(r.date_hired).slice(0, 10) : '',
      PAY_TYPE_LABEL[r.pay_type] || r.pay_type, r.rate ?? '', r.mobile, r.email, r.sss_no, r.philhealth_no, r.pagibig_no, r.tin]);
    const csv = [headers, ...lines].map((row) => row.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = `efs-employees-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  async function confirmDelete() {
    setDelBusy(true);
    try { await api.del(`/employees/${del.id}`); setDel(null); await load(); }
    finally { setDelBusy(false); }
  }

  if (loading) return <Spinner />;

  const Kpi = ({ label, value, tone }) => (
    <div className={`rounded-2xl p-4 text-white bg-gradient-to-br ${tone}`}>
      <div className="text-xs font-medium opacity-80">{label}</div>
      <div className="text-2xl font-extrabold mt-1">{value}</div>
    </div>
  );

  return (
    <div>
      <PageHeader title="Employees" subtitle="201 file — employee directory & records">
        <Button variant="outline" onClick={exportCsv} disabled={!shown.length}>⬇ Export CSV</Button>
        <Button variant="gold" onClick={() => setAdd(true)}>+ Add Employee</Button>
      </PageHeader>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Kpi label="Total employees" value={rows.length} tone="from-navy to-navy-light" />
        <Kpi label="Active" value={activeCount} tone="from-emerald-500 to-emerald-600" />
        <Kpi label="Regular (active)" value={regCount} tone="from-gold to-gold-dark" />
        <Kpi label="Piece-rate (active)" value={pieceCount} tone="from-violet-500 to-violet-600" />
      </div>

      <Card className="p-4 mb-3">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Search</span><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, code, position…" /></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Department</span>
            <Select value={dept} onChange={(e) => setDept(e.target.value)}><option value="">All departments</option>{departments.map((d) => <option key={d} value={d}>{d}</option>)}</Select></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Type</span>
            <Select value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{EMPLOYMENT_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></label>
          <label className="block"><span className="block text-xs font-semibold text-gray-500 mb-1">Status</span>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{EMPLOYEE_STATUSES.map((s) => <option key={s} value={s} className="capitalize">{s}</option>)}</Select></label>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-navy text-white text-left">
              <tr>{['Employee', 'Position', 'Department', 'Type', 'Hired', 'Rate', 'Status', ''].map((h) => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.length === 0 && <tr><td colSpan={8} className="text-center text-gray-400 py-10">No employees{rows.length ? ' match your filters' : ' yet'}.</td></tr>}
              {shown.map((r) => (
                <tr key={r.id} className="hover:bg-cloud">
                  <td className="px-4 py-3">
                    <button type="button" onClick={() => setEdit(r)} className="flex items-center gap-3 text-left">
                      <Avatar src={r.photo_url} name={r.full_name} />
                      <span>
                        <span className="font-semibold text-navy hover:text-gold">{r.list_name}</span>
                        {r.employee_code && <span className="block text-[11px] text-gray-400 font-mono">{r.employee_code}</span>}
                      </span>
                    </button>
                  </td>
                  <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{r.position || '—'}</td>
                  <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{r.department || '—'}</td>
                  <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{EMPLOYMENT_TYPE_LABEL[r.employment_type] || '—'}</td>
                  <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{r.date_hired ? fmtDate(r.date_hired) : '—'}</td>
                  <td className="px-4 py-3 text-navy whitespace-nowrap">{r.rate != null ? <span className="font-semibold">{peso(r.rate)}<span className="text-[11px] text-gray-400"> {payUnit(r.pay_type)}</span></span> : '—'}</td>
                  <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                  <td className="px-2 py-3 whitespace-nowrap text-right">
                    <button onClick={() => setEdit(r)} className="text-xs text-navy hover:underline">✏️</button>
                    {isAdmin && <button onClick={() => setDel(r)} className="text-xs text-red-600 hover:underline ml-2">🗑</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {add && <EmployeeModal departments={departments} onClose={() => setAdd(false)} onSaved={load} />}
      {edit && <EmployeeModal emp={edit} departments={departments} onClose={() => setEdit(null)} onSaved={load} />}
      {del && (
        <ConfirmDialog title={`Delete ${del.first_name} ${del.last_name}?`}
          message="This permanently removes the employee's 201 record. This cannot be undone. To keep the record but mark them as gone, set their status to “separated” instead."
          confirmLabel="Delete employee" busy={delBusy} onConfirm={confirmDelete} onClose={() => setDel(null)} />
      )}
    </div>
  );
}
