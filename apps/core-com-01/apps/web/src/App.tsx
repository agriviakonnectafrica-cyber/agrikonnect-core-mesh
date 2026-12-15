import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

import { AppErrorBoundary } from '@/components/ui/AppErrorBoundary';
import { AppLayout } from '@/components/layout/AppLayout';
import { LoadingState } from '@/components/ui';
import { realtime } from '@/services/realtime';
import { selectIsAuthenticated, useAuthStore } from '@/store/auth';
import { useLocaleSync } from '@/hooks/useLocaleSync';

const AppMessages = lazy(() => import('@/pages/app/Messages'));
const AppConversation = lazy(() => import('@/pages/app/Conversation'));
const AppNotifications = lazy(() => import('@/pages/app/Notifications'));
const AppNotificationPreferences = lazy(() => import('@/pages/app/NotificationPreferences'));
const AppStatuts = lazy(() => import('@/pages/app/Statuts'));
const AppProfilCommunication = lazy(() => import('@/pages/app/ProfilCommunication'));
const NotFound = lazy(() => import('@/components/pages/NotFound'));

function App() {
  const init = useAuthStore((state) => state.init);
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  useLocaleSync();

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (!isAuthenticated) {
      realtime.disconnect();
      return;
    }

    realtime.connect();
    return () => realtime.disconnect();
  }, [isAuthenticated]);

  return (
    <BrowserRouter>
      <AppLayout>
        <AppErrorBoundary>
          <Suspense fallback={<div style={{ padding: 48 }}><LoadingState count={2} height={120} /></div>}>
            <Routes>
              <Route path="/" element={<Navigate to="/app/messages" replace />} />
              <Route path="/app" element={<Navigate to="/app/messages" replace />} />
              <Route path="/app/messages" element={<AppMessages />} />
              <Route path="/app/calls" element={<AppMessages initialTab="CALLS" />} />
              <Route path="/app/messages/:id" element={<AppConversation />} />
              <Route path="/app/notifications" element={<AppNotifications />} />
              {/* Barre basse à 4 onglets : Discussions, Statuts, Appels, Profil (de communication). */}
              <Route path="/messages" element={<Navigate to="/app/messages" replace />} />
              <Route path="/calls" element={<Navigate to="/app/calls" replace />} />
              <Route path="/status" element={<AppStatuts />} />
              <Route path="/comm-profile" element={<AppProfilCommunication />} />
              <Route path="/app/sms-consent" element={<Navigate to="/notifications/preferences" replace />} />
              <Route path="/notifications/preferences" element={<AppNotificationPreferences />} />
              <Route path="/notifications/sms-consent" element={<Navigate to="/notifications/preferences" replace />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </AppErrorBoundary>
      </AppLayout>
    </BrowserRouter>
  );
}

export default App;
