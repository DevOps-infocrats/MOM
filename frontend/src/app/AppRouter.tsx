import { lazy, Suspense } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { useAuth } from '../features/auth/context/AuthContext'

const LoginPage = lazy(() => import('../features/auth/pages/LoginPage'))
const RegisterPage = lazy(() => import('../features/auth/pages/RegisterPage'))
const ForgotPasswordPage = lazy(() => import('../features/auth/pages/ForgotPasswordPage'))
const ResetPasswordConfirmPage = lazy(() => import('../features/auth/pages/ResetPasswordConfirmPage'))
const AccountSetupPage = lazy(() => import('../features/auth/pages/AccountSetupPage'))
const JoinWorkspacePage = lazy(() => import('../features/auth/pages/JoinWorkspacePage'))
const WorkspaceHome = lazy(() => import('../features/workspace-shell/pages/WorkspaceHome'))

function Loadable({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<div className="app-loader"><span className="spinner"/> Loading…</div>}>{children}</Suspense>
}

function RouteGate() {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="app-loader"><span className="spinner" /> Restoring your workspace…</div>
  if (!user) return <Navigate to="/login" state={{ from: location.pathname + location.search + location.hash }} replace />
  return <Outlet />
}

function GuestOnly({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="app-loader"><span className="spinner" /> Restoring your workspace…</div>
  const from = location.state?.from
  return user ? <Navigate to={typeof from === 'string' && from.startsWith('/workspace/') ? from : '/workspace'} replace /> : children
}

export default function AppRouter() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/workspace" replace />} />
      <Route path="/login" element={<GuestOnly><Loadable><LoginPage /></Loadable></GuestOnly>} />
      <Route path="/register" element={<GuestOnly><Loadable><RegisterPage /></Loadable></GuestOnly>} />
      <Route path="/forgot-password" element={<GuestOnly><Loadable><ForgotPasswordPage /></Loadable></GuestOnly>} />
      <Route path="/reset-password/confirm" element={<Loadable><ResetPasswordConfirmPage /></Loadable>} />
      <Route path="/join" element={<Loadable><JoinWorkspacePage /></Loadable>} />
      <Route path="/account-setup" element={<Loadable><AccountSetupPage /></Loadable>} />
      <Route element={<RouteGate />}>
        <Route path="/workspace/*" element={<Loadable><WorkspaceHome /></Loadable>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
