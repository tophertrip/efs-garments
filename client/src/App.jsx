import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { usePermissions } from './permissions';
import Layout from './Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import TeamView from './pages/TeamView';
import ProjectsList from './pages/ProjectsList';
import ProjectDetail from './pages/ProjectDetail';
import SOA from './pages/SOA';
import JobOrder from './pages/JobOrder';
import ProjectAgreement from './pages/ProjectAgreement';
import Customers from './pages/Customers';
import Tasks from './pages/Tasks';
import Reports from './pages/Reports';
import CalendarPage from './pages/CalendarPage';
import UserManagement from './pages/UserManagement';
import OwnerDashboard from './pages/OwnerDashboard';
import Payments from './pages/Payments';
import Finance from './pages/Finance';
import Inventory from './pages/Inventory';
import InventoryForms from './pages/InventoryForms';
import Store from './pages/Store';
import Resellers from './pages/Resellers';
import PublicOrder from './pages/PublicOrder';
import OnlineOrders from './pages/OnlineOrders';

function Protected({ children, adminOnly, superadminOnly, tab }) {
  const { user, isAdmin, isSuperadmin } = useAuth();
  const { can } = usePermissions();
  const location = useLocation();
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  if (superadminOnly && !isSuperadmin) return <Navigate to="/" replace />;
  if (adminOnly && !isAdmin) return <Navigate to="/" replace />;
  if (tab && !can(user.role, tab)) return <Navigate to="/" replace />;
  return <Layout>{children}</Layout>;
}

// Home route depends on role: superadmin (owner) → Owners Dashboard, everyone else → TeamView.
function Home() {
  const { isSuperadmin } = useAuth();
  return isSuperadmin ? <OwnerDashboard /> : <TeamView />;
}

export default function App() {
  const { user } = useAuth();
  return (
    <Routes>
      {/* Public, login-free online order form */}
      <Route path="/order" element={<PublicOrder />} />
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/" element={<Protected><Home /></Protected>} />
      <Route path="/dashboard" element={<Protected tab="dashboard"><Dashboard /></Protected>} />
      <Route path="/projects" element={<Protected tab="projects"><ProjectsList /></Protected>} />
      <Route path="/projects/:id" element={<Protected><ProjectDetail /></Protected>} />
      <Route path="/projects/:id/soa" element={<Protected><SOA /></Protected>} />
      <Route path="/projects/:id/jo" element={<Protected><JobOrder /></Protected>} />
      <Route path="/projects/:id/agreement" element={<Protected><ProjectAgreement /></Protected>} />
      <Route path="/calendar" element={<Protected tab="calendar"><CalendarPage /></Protected>} />
      <Route path="/customers" element={<Protected tab="customers"><Customers /></Protected>} />
      <Route path="/customers/:id" element={<Protected tab="customers"><Customers /></Protected>} />
      <Route path="/reports" element={<Protected tab="reports"><Reports /></Protected>} />
      <Route path="/payments" element={<Protected tab="payments"><Payments /></Protected>} />
      <Route path="/finance" element={<Protected tab="finance"><Finance /></Protected>} />
      <Route path="/inventory" element={<Protected tab="inventory"><Inventory /></Protected>} />
      <Route path="/inventory-forms" element={<Protected tab="inventory"><InventoryForms /></Protected>} />
      <Route path="/store" element={<Protected tab="store"><Store /></Protected>} />
      <Route path="/resellers" element={<Protected tab="resellers"><Resellers /></Protected>} />
      <Route path="/online-orders" element={<Protected adminOnly><OnlineOrders /></Protected>} />
      <Route path="/tasks" element={<Protected tab="tasks"><Tasks /></Protected>} />
      <Route path="/users" element={<Protected superadminOnly><UserManagement /></Protected>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
