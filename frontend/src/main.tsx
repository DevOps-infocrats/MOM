import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import { Toaster } from 'sonner'
import AppRouter from './app/AppRouter'
import './app/installWorkday'
import { AuthProvider, useAuth } from './features/auth/context/AuthContext'
import './styles/index.css'
import './styles/auth-premium.css'
import './styles/workspace-responsive.css'

function SessionQueries({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
  }))
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function SessionApp() {
  const { user } = useAuth()
  // Avoid rendering one signed-in account's cached workspace results to another.
  return <SessionQueries key={user?.id ?? 'signed-out'}>
    <AppRouter />
    <Toaster position="top-right" richColors closeButton />
  </SessionQueries>
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider><SessionApp /></AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
)
