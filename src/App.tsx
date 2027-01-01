import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AdminRoute } from './components/AdminRoute';
import { AuthProvider } from './auth/AuthContext';
import { ConfirmProvider } from './components/ConfirmDialogContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AiVoiceProvider } from './components/AiVoiceContext';
import { QuickAddProvider } from './components/QuickAddContext';
import { I18nProvider } from './i18n/I18nContext';
import { AccountsPage } from './pages/AccountsPage';
import { AdminPage } from './pages/AdminPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { CurrenciesPage } from './pages/CurrenciesPage';
import { DebtsPage } from './pages/DebtsPage';
import { ForcePasswordChangePage } from './pages/ForcePasswordChangePage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { LoginPage } from './pages/LoginPage';
import { PlanningPage } from './pages/PlanningPage';
import { ProfilePage } from './pages/ProfilePage';
import { ReconcilePage } from './pages/ReconcilePage';
import { RecurringPage } from './pages/RecurringPage';
import { RequestAccessPage } from './pages/RequestAccessPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { WorkspaceHomePage } from './pages/WorkspaceHomePage';
import { SyncProvider } from './sync/SyncContext';

export function App() {
  return (
    <I18nProvider>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <SyncProvider>
          <AuthProvider>
            <ConfirmProvider>
              <QuickAddProvider>
                <AiVoiceProvider>
                  <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/request-access" element={<RequestAccessPage />} />
              <Route path="/register" element={<Navigate to="/request-access" replace />} />
              <Route path="/change-password" element={<ForcePasswordChangePage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <WorkspaceHomePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/planning"
                element={
                  <ProtectedRoute>
                    <PlanningPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/debts"
                element={
                  <ProtectedRoute>
                    <DebtsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/transactions"
                element={
                  <ProtectedRoute>
                    <TransactionsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/recurring"
                element={
                  <ProtectedRoute>
                    <RecurringPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/reconcile"
                element={
                  <ProtectedRoute>
                    <ReconcilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/accounts"
                element={
                  <ProtectedRoute>
                    <AccountsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/categories"
                element={
                  <ProtectedRoute>
                    <CategoriesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/currencies"
                element={
                  <ProtectedRoute>
                    <CurrenciesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <ProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin"
                element={
                  <AdminRoute>
                    <AdminPage />
                  </AdminRoute>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </AiVoiceProvider>
              </QuickAddProvider>
            </ConfirmProvider>
          </AuthProvider>
        </SyncProvider>
      </BrowserRouter>
    </I18nProvider>
  );
}
