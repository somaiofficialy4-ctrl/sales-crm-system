import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Routes, Route, Navigate, NavLink } from 'react-router-dom';

import Dashboard from './pages/Dashboard';
import Login from './pages/Login';
import Setup from './pages/Setup';

import {
  getSetupStatus,
  getCurrentUser,
  logout
} from './lib/auth';

import type { AuthUser } from './lib/auth';

const CashRegister = lazy(() => import('./pages/CashRegister'));
const CashReports = lazy(() => import('./pages/CashReports'));
const FinancialDocuments = lazy(() => import('./pages/FinancialDocuments'));
const BusinessProfile = lazy(() => import('./pages/BusinessProfile'));
const Customers = lazy(() => import('./pages/Customers'));
const Contacts = lazy(() => import('./pages/Contacts'));
const Leads = lazy(() => import('./pages/Leads'));
const Deals = lazy(() => import('./pages/Deals'));
const Activities = lazy(() => import('./pages/Activities'));
const Products = lazy(() => import('./pages/Products'));
const ProductCategories = lazy(() => import('./pages/ProductCategories'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Assistant = lazy(() => import('./pages/Assistant'));
const Settings = lazy(() => import('./pages/Settings'));
const Tasks = lazy(() => import('./pages/Tasks'));

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  const [dark, setDark] = useState(
    () => window.matchMedia(
      '(prefers-color-scheme: dark)'
    ).matches
  );

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const required = await getSetupStatus();
      const current = required ? null : await getCurrentUser();

      setSetupRequired(required);
      setUser(current);
    } catch {
      setUser(null);
      setError('Unable to connect to the application server.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  async function handleLogout() {
    if (!user || loggingOut) return;

    setLoggingOut(true);
    setError('');

    try {
      await logout(user);
      setUser(null);
    } catch {
      setError('Logout failed. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center">
        <p role="status">Verifying application session...</p>
      </div>
    );
  }

  if (error && !user) {
    return (
      <div className="min-h-screen grid place-items-center p-6">
        <div className="text-center space-y-4">
          <p role="alert" className="text-red-600">{error}</p>
          <button
            onClick={() => void refreshAuth()}
            className="bg-blue-600 text-white rounded px-5 py-2"
          >
            Retry connection
          </button>
        </div>
      </div>
    );
  }

  if (setupRequired) {
    return (
      <Routes>
        <Route
          path="/setup"
          element={<Setup onSuccess={refreshAuth} />}
        />
        <Route path="*" element={<Navigate to="/setup" replace />} />
      </Routes>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route
          path="/login"
          element={<Login onSuccess={refreshAuth} />}
        />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <div className="min-h-screen md:flex bg-slate-50 dark:bg-slate-950">
      <aside className="md:w-64 md:min-h-screen bg-white dark:bg-slate-900 border-b md:border-r border-slate-200 dark:border-slate-800 p-5">
        <h1 className="text-2xl font-bold text-blue-600">
          Sales CRM
        </h1>

        <p className="text-xs text-slate-500 mt-1 mb-6">
          Business Management Platform
        </p>

        <nav aria-label="Application navigation" className="space-y-1">
          <NavLink
            to="/"
            end
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Dashboard
          </NavLink>
          <NavLink
            to="/customers"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Customers
          </NavLink>
          <NavLink
            to="/contacts"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Contacts
          </NavLink>
          <NavLink
            to="/leads"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Leads
          </NavLink>
          <NavLink
            to="/deals"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Deals
          </NavLink>
          <NavLink
            to="/activities"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Activities
          </NavLink>
          <NavLink
            to="/business-profile"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Business Profile
          </NavLink>


          <NavLink
            to="/products"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Products
          </NavLink>
          <NavLink
            to="/product-categories"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Categories
          </NavLink>

          <NavLink
            to="/inventory"
            className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            Inventory
          </NavLink>

          <NavLink to="/sales" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Sales</NavLink>
          <NavLink to="/invoices" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Invoices</NavLink>

          {(user.role === 'admin' || user.role === 'manager') && (
            <>
              <NavLink to="/payments" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Payments</NavLink>
              <NavLink to="/expenses" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Expenses</NavLink>
              <NavLink to="/reports" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Reports</NavLink>
            </>
          )}

          <NavLink to="/tasks" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Tasks</NavLink>
          <NavLink to="/assistant" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>AI Assistant</NavLink>
          {user.role === 'admin' && <NavLink to="/settings" className={({ isActive }) => `block rounded-lg px-4 py-3 ${isActive ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Settings</NavLink>}
        </nav>
      </aside>

      <main className="flex-1 min-w-0">
        <header className="flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <div className="min-w-0">
            <p className="font-medium break-all">{user.email}</p>
            <p className="text-xs text-slate-500 capitalize">
              {user.role}
            </p>
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => setDark(value => !value)}
              className="border border-slate-300 dark:border-slate-700 rounded-lg px-4 py-2 text-sm"
            >
              {dark ? 'Light mode' : 'Dark mode'}
            </button>

            <button
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              className="bg-blue-600 text-white rounded-lg px-4 py-2 text-sm disabled:opacity-50"
            >
              {loggingOut ? 'Signing out...' : 'Logout'}
            </button>
          </div>
        </header>

        <section className="p-5 md:p-8">
          {error && <p role="alert" className="text-red-600 mb-4">{error}</p>}

          <Suspense fallback={<p role="status">Loading page…</p>}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/business-profile" element={<BusinessProfile user={user} />} />
            <Route path="/customers" element={<Customers user={user} />} />
            <Route path="/contacts" element={<Contacts user={user} />} />
            <Route path="/leads" element={<Leads user={user} />} />
            <Route path="/deals" element={<Deals user={user} />} />
            <Route path="/activities" element={<Activities user={user} />} />
            <Route path="/products" element={<Products user={user} />} />
            <Route path="/sales" element={<FinancialDocuments key="sales" user={user} />} />
            <Route path="/invoices" element={<FinancialDocuments key="invoices" user={user} invoice />} />
            <Route path="/payments" element={<CashRegister key="payments" user={user} payment />} />
            <Route path="/expenses" element={<CashRegister key="expenses" user={user} />} />
            <Route path="/reports" element={<CashReports user={user} />} />
            <Route path="/inventory" element={<Inventory user={user} />} />
            <Route path="/product-categories" element={<ProductCategories user={user} />} />
            <Route path="/tasks" element={<Tasks user={user} />} />
            <Route path="/assistant" element={<Assistant user={user} />} />
            <Route path="/settings" element={<Settings user={user} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </section>
      </main>
    </div>
  );
}
