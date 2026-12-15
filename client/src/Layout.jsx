import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from './auth';
import { api } from './api';
import { ROLE_LABELS, TABS } from './constants';
import { usePermissions } from './permissions';
import { Modal, Field, Input, Button } from './components';

// Self-service password change for the logged-in user.
function ChangePasswordModal({ onClose }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (next.length < 6) { setError('New password must be at least 6 characters'); return; }
    if (next !== confirm) { setError('New passwords do not match'); return; }
    setBusy(true); setError('');
    try {
      await api.post('/auth/change-password', { current_password: cur, new_password: next });
      setDone(true);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title="Change password" onClose={onClose}>
      {done ? (
        <div className="space-y-3">
          <div className="bg-green-50 text-green-700 text-sm rounded-lg px-3 py-2">✅ Your password has been changed.</div>
          <div className="flex justify-end"><Button variant="gold" onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-3 py-2">{error}</div>}
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="New password"><Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="At least 6 characters" /></Field>
          <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="gold" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// Build the sidebar nav from the role's permitted tabs.
function buildNav(role, isAdmin, isSuperadmin, allowed) {
  const nav = [
    // Superadmin (owner) lands on the Owners Dashboard; everyone else on My Work.
    { to: '/', label: isSuperadmin ? 'Owners Dashboard' : 'My Work', icon: isSuperadmin ? '👑' : '🧰', end: true },
  ];
  TABS.forEach((t) => {
    if (isAdmin || allowed.includes(t.key)) {
      const label = t.key === 'tasks' ? (isAdmin ? 'Reminders' : 'My Tasks') : t.label;
      nav.push({ to: t.to, label, icon: t.icon });
      // Inventory Forms (requests / returns) sit under Inventory access.
      if (t.key === 'inventory') nav.push({ to: '/inventory-forms', label: 'Inventory Forms', icon: '📝' });
    }
  });
  if (isAdmin) nav.push({ to: '/online-orders', label: 'Ordering Form', icon: '🌐' });
  if (isSuperadmin) nav.push({ to: '/users', label: 'User Management', icon: '🔐' });
  return nav;
}

export default function Layout({ children }) {
  const { user, logout, isAdmin, isSuperadmin } = useAuth();
  const { tabsFor } = usePermissions();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const nav = buildNav(user?.role, isAdmin, isSuperadmin, tabsFor(user?.role));

  const initials = (user?.name || '?').split(' ').map((w) => w[0]).slice(0, 2).join('');

  function doLogout() {
    logout();
    navigate('/login');
  }

  const sidebar = (
    <div className="flex flex-col h-full">
      <div className="px-5 py-5 flex items-center gap-3 border-b border-white/10">
        <div className="h-10 w-10 rounded-xl bg-gold text-navy font-extrabold flex items-center justify-center">EFS</div>
        <div>
          <div className="text-white font-bold leading-tight">EFS Garments</div>
          <div className="text-gray-400 text-xs">Production Tracker</div>
        </div>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1">
        {nav.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            onClick={() => setOpen(false)}
            className={({ isActive }) =>
              `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition ${
                isActive ? 'bg-gold text-navy' : 'text-gray-300 hover:bg-white/10'
              }`
            }
          >
            <span>{item.icon}</span>{item.label}
          </NavLink>
        ))}
      </nav>

      <div className="px-3 py-4 border-t border-white/10">
        <div className="flex items-center gap-3 px-2 mb-3">
          <div className="h-9 w-9 rounded-full bg-navy-light text-white text-sm font-bold flex items-center justify-center uppercase">
            {initials}
          </div>
          <div className="min-w-0">
            <div className="text-white text-sm font-semibold truncate">{user?.name}</div>
            <div className="text-gray-400 text-xs">{ROLE_LABELS[user?.role] || user?.role}</div>
          </div>
        </div>
        <button onClick={() => { setShowPw(true); setOpen(false); }} className="w-full text-left px-3 py-2 rounded-lg text-sm text-gray-300 hover:bg-white/10">
          🔑 Change password
        </button>
        <button onClick={doLogout} className="w-full text-left px-3 py-2 rounded-lg text-sm text-gray-300 hover:bg-white/10">
          ↩ Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-cloud">
      {/* Desktop sidebar */}
      <aside className="hidden md:flex w-64 bg-navy flex-shrink-0">{sidebar}</aside>

      {/* Mobile drawer */}
      {open && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div className="w-64 bg-navy">{sidebar}</div>
          <div className="flex-1 bg-black/40" onClick={() => setOpen(false)} />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile top bar */}
        <header className="md:hidden flex items-center justify-between bg-navy px-4 py-3">
          <button onClick={() => setOpen(true)} className="text-white text-2xl">☰</button>
          <span className="text-white font-bold">EFS Garments</span>
          <div className="h-8 w-8 rounded-full bg-gold text-navy text-xs font-bold flex items-center justify-center uppercase">
            {initials}
          </div>
        </header>

        <main className="flex-1 p-4 md:p-8 overflow-x-hidden">{children}</main>
      </div>

      {showPw && <ChangePasswordModal onClose={() => setShowPw(false)} />}
    </div>
  );
}
