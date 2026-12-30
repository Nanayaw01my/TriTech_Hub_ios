import React, { useState, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './context/AuthContext'
import { useIdleTimeout } from './hooks/useIdleTimeout'
import LoadingSpinner from './components/LoadingSpinner'
import ErrorBoundary from './components/ErrorBoundary'
import OfflineBanner from './components/OfflineBanner'
import MaintenanceScreen from './components/MaintenanceScreen'
import NotFound from './pages/NotFound'
// SmartLock: loaded only when opened (off unless SMARTLOCK_ENABLED on the server).
const SmartLock = React.lazy(() => import('./smartlock/SmartLock'))
// Dan & Dor Tracker: loaded only when opened (off unless TRACKER_ENABLED on the server).
const TrackerModule = React.lazy(() => import('./tracker/Tracker'))
const TrackPage = React.lazy(() => import('./pages/Track'))
const tracker = (base) => <React.Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading Tracker…</div>}><TrackerModule base={base} /></React.Suspense>
const smartlock = (base) => <React.Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading SmartLock…</div>}><SmartLock base={base} /></React.Suspense>

// Public pages
import Login from './pages/Login'
import ForgotPassword from './pages/ForgotPassword'
import ResetPassword from './pages/ResetPassword'
import Terms from './pages/Terms'
import About from './pages/About'
import Join from './pages/Join'
import GetApp from './pages/GetApp'
import PayNow from './pages/PayNow'
import CookieNotice from './components/CookieNotice'
import Refund from './pages/Refund'
import Cookies from './pages/Cookies'
import DataDeletion from './pages/DataDeletion'
import Privacy from './pages/Privacy'

// Admin pages
import AdminDashboard from './pages/admin/Dashboard'
import AdminCustomers from './pages/admin/Customers'
import AdminCustomerDetail from './pages/admin/CustomerDetail'
import AdminOverdueAccounts from './pages/admin/OverdueAccounts'
import AdminStaff from './pages/admin/Staff'
import AdminDevices from './pages/admin/Devices'
import AdminSoldDevices from './pages/admin/SoldDevices'
import AdminStockEnrollment from './pages/admin/StockEnrollment'
import AdminStaffPhones from './pages/admin/StaffPhones'
import AdminBusiness from './pages/admin/Business'
import AdminProducts from './pages/admin/Products'
import StaffProducts from './pages/staff/Products'
import ProductPay from './pages/ProductPay'
import AdminActivations from './pages/admin/Activations'
import AdminTransactions from './pages/admin/Transactions'
import MoneyCheck from './pages/admin/MoneyCheck'
import AdminReports from './pages/admin/Reports'
import AdminAuditLogs from './pages/admin/AuditLogs'
import AdminBulkSms from './pages/admin/BulkSms'
import AdminSettings from './pages/admin/Settings'
import AdminAbout from './pages/admin/About'
import AdminSearch from './pages/admin/Search'

// Staff pages
import StaffDashboard from './pages/staff/Dashboard'
import StaffCustomers from './pages/staff/Customers'
import StaffAddCustomer from './pages/staff/AddCustomer'
import StaffCustomerDetail from './pages/staff/CustomerDetail'
import StaffAbout from './pages/staff/About'

// Customer pages
import CustomerDashboard from './pages/customer/Dashboard'
import CustomerPayments from './pages/customer/Payments'
import CustomerProfile from './pages/customer/Profile'
import CustomerAbout from './pages/customer/About'

// Layout
import Layout from './components/Layout'

function ProtectedRoute({ children, allowedRoles }) {
  const { isAuthenticated, userRole, loading } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <LoadingSpinner size="lg" />
      </div>
    )
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />
  }

  if (allowedRoles && !allowedRoles.includes(userRole)) {
    // Redirect to appropriate dashboard
    if (userRole === 'superadmin' || userRole === 'admin') return <Navigate to="/admin/dashboard" replace />
    if (userRole === 'collector') return <Navigate to="/admin/overdue-accounts" replace />
    if (userRole === 'staff') return <Navigate to="/staff/dashboard" replace />
    if (userRole === 'customer') return <Navigate to="/customer/dashboard" replace />
    return <Navigate to="/login" replace />
  }

  return children
}

function RoleRedirect() {
  const { isAuthenticated, userRole, loading } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <LoadingSpinner size="lg" />
      </div>
    )
  }

  // Not signed in: the login page is the homepage (shown at "/" itself, so
  // search engines index the site's main address).
  if (!isAuthenticated) return <Login />
  if (userRole === 'superadmin' || userRole === 'admin') return <Navigate to="/admin/dashboard" replace />
  if (userRole === 'collector') return <Navigate to="/admin/overdue-accounts" replace />
  if (userRole === 'staff') return <Navigate to="/staff/dashboard" replace />
  if (userRole === 'customer') return <Navigate to="/customer/dashboard" replace />
  return <Navigate to="/login" replace />
}

function IdleWatcher() {
  useIdleTimeout()
  return null
}

function AppRoutes() {
  const { isAuthenticated, userRole } = useAuth()
  const [maintenance, setMaintenance] = useState(false)

  useEffect(() => {
    fetch('/api/status')
      .then(r => r.json())
      .then(d => setMaintenance(d?.maintenance || false))
      .catch(() => {})
  }, [])

  if (maintenance && isAuthenticated && userRole !== 'admin') {
    return <MaintenanceScreen />
  }

  return (
    <>
      <IdleWatcher />
      <Routes>
      {/* Root redirect */}
      <Route path="/" element={<RoleRedirect />} />

      {/* Public routes */}
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/about" element={<About />} />
      <Route path="/join" element={<Join />} />
      <Route path="/app" element={<GetApp />} />
      <Route path="/track" element={<React.Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading…</div>}><TrackPage /></React.Suspense>} />
      <Route path="/p/:token" element={<PayNow />} />
      <Route path="/ps/:token" element={<ProductPay />} />
      <Route path="/refunds" element={<Refund />} />
      <Route path="/cookies" element={<Cookies />} />
      <Route path="/data-deletion" element={<DataDeletion />} />
      <Route path="/privacy" element={<Privacy />} />

      {/* Admin routes (superadmin has full admin access too) */}
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedRoles={['admin', 'superadmin', 'collector']}>
            <Layout role="admin" />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="/admin/dashboard" replace />} />
        <Route path="dashboard" element={<AdminDashboard />} />
        <Route path="business" element={<AdminBusiness />} />
        <Route path="products" element={<AdminProducts />} />
        <Route path="customers" element={<AdminCustomers />} />
        <Route path="customers/:id" element={<AdminCustomerDetail />} />
        <Route path="search" element={<AdminSearch />} />
        <Route path="overdue-accounts" element={<AdminOverdueAccounts />} />
        <Route path="staff" element={<AdminStaff />} />
        <Route path="devices" element={<AdminDevices />} />
        <Route path="sold-devices" element={<AdminSoldDevices />} />
        <Route path="stock" element={<AdminStockEnrollment />} />
        <Route path="staff-phones" element={<AdminStaffPhones />} />
        <Route path="activations" element={<AdminActivations />} />
        <Route path="transactions" element={<AdminTransactions />} />
        <Route path="money-check" element={<MoneyCheck />} />
        <Route path="reports" element={<AdminReports />} />
        <Route path="audit-logs" element={<AdminAuditLogs />} />
        <Route path="bulk-sms" element={<AdminBulkSms />} />
        <Route path="settings" element={<AdminSettings />} />
        <Route path="about" element={<AdminAbout />} />
        <Route path="smartlock/*" element={smartlock('/admin/smartlock')} />
        <Route path="tracker/*" element={tracker('/admin/tracker')} />
      </Route>

      {/* Staff routes */}
      <Route
        path="/staff"
        element={
          <ProtectedRoute allowedRoles={['staff']}>
            <Layout role="staff" />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="/staff/dashboard" replace />} />
        <Route path="dashboard" element={<StaffDashboard />} />
        <Route path="customers" element={<StaffCustomers />} />
        <Route path="products" element={<StaffProducts />} />
        <Route path="customers/add" element={<StaffAddCustomer />} />
        <Route path="customers/:id/edit" element={<StaffAddCustomer />} />
        <Route path="customers/:id" element={<StaffCustomerDetail />} />
        <Route path="about" element={<StaffAbout />} />
        <Route path="smartlock/*" element={smartlock('/staff/smartlock')} />
      </Route>

      {/* Customer routes */}
      <Route
        path="/customer"
        element={
          <ProtectedRoute allowedRoles={['customer']}>
            <Layout role="customer" />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="/customer/dashboard" replace />} />
        <Route path="dashboard" element={<CustomerDashboard />} />
        <Route path="payments" element={<CustomerPayments />} />
        <Route path="profile" element={<CustomerProfile />} />
        <Route path="about" element={<CustomerAbout />} />
      </Route>

      {/* 404 */}
      <Route path="*" element={<NotFound />} />
    </Routes>
    </>
  )
}

export default function App() {
  return (
    <ErrorBoundary>
      <OfflineBanner />
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
        <CookieNotice />
      </BrowserRouter>
    </ErrorBoundary>
  )
}
