import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as Sentry from '@sentry/react-native';

import { initialiserSentry } from '@/lib/sentry';
import { AppErrorBoundary } from '@/components/ui/AppErrorBoundary';
import { useI18nStore } from '@/i18n';
import { COLORS } from '@/theme/colors';
import { useAppFonts } from '@/theme/typography';
import { queryClient } from '@/services/query';
import { realtime } from '@/services/realtime';
import { offlineSyncEngine } from '@/services/OfflineSyncEngine';
import { brancherReseau, persisterCache, restaurerCache } from '@/services/cacheHorsLigne';
import { useAuthStore } from '@/store/auth';
import { useLocaleSync } from '@/hooks/useLocaleSync';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { CallOverlay } from '@/features/calls/CallOverlay';
import { TabBar } from '@/components/navigation/TabBar';

initialiserSentry();
void SplashScreen.preventAutoHideAsync();

function RootLayout() {
  const fontsLoaded = useAppFonts();
  const hydrateLocale = useI18nStore((state) => state.hydrate);
  const localeHydrated = useI18nStore((state) => state.hydrated);
  const initAuth = useAuthStore((state) => state.init);
  const status = useAuthStore((state) => state.status);
  useLocaleSync();

  useEffect(() => {
    void hydrateLocale();
    void initAuth();
  }, [hydrateLocale, initAuth]);

  useEffect(() => {
    const debrancher = brancherReseau();
    let arreter: (() => void) | undefined;
    void restaurerCache(queryClient).finally(() => {
      arreter = persisterCache(queryClient);
    });
    return () => {
      debrancher();
      arreter?.();
    };
  }, []);

  useEffect(() => {
    if (status === 'authenticated') realtime.connect();
    else realtime.disconnect();
  }, [status]);

  useEffect(() => {
    if (status === 'authenticated') offlineSyncEngine.start();
    else if (status === 'anonymous') offlineSyncEngine.stop();
  }, [status]);

  const ready = fontsLoaded && localeHydrated && status !== 'booting';

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) {
    return <View style={styles.boot} />;
  }

  return (
    <AppErrorBoundary>
      <GestureHandlerRootView style={styles.root}>
        <KeyboardProvider>
          <SafeAreaProvider>
            <QueryClientProvider client={queryClient}>
              <StatusBar style="dark" />
              <PushNotificationsGate />
              {/* Pile de navigation + barre basse à 3 onglets (Discussions, Appels, Profil). */}
              <View style={styles.root}>
                <Stack
                  screenOptions={{
                    headerShown: false,
                    contentStyle: { backgroundColor: COLORS.naturalWhite },
                    animation: 'fade',
                  }}
                >
                  <Stack.Screen name="index" />
                  <Stack.Screen name="messages" />
                  <Stack.Screen name="status" />
                  <Stack.Screen name="calls" />
                  <Stack.Screen name="comm-profile" />
                  <Stack.Screen name="notifications" />
                </Stack>
              </View>
              <TabBar />
              <CallOverlay />
            </QueryClientProvider>
          </SafeAreaProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </AppErrorBoundary>
  );
}

function PushNotificationsGate() {
  usePushNotifications();
  return null;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  boot: { flex: 1, backgroundColor: COLORS.naturalWhite },
});

export default Sentry.wrap(RootLayout);
