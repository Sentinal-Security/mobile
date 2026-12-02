import { Stack, DarkTheme, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { Component, useEffect } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class RootErrorBoundary extends Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error?.message || 'Unexpected startup error' };
  }

  componentDidCatch(error: Error) {
    console.error('RootErrorBoundary caught error:', error);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  handleResetAndRetry = async () => {
    try {
      const keys = [
        'sentinel_mobile_sessions_v1',
        'sentinel_mobile_theme_v1',
        'sentinel_totp_vault_v1',
        'sentinel_master_pin',
        'sentinel_vault_settings',
        'sentinel_audit_logs',
        'sentinel_pin_lockout',
      ];
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        keys.forEach((k) => window.localStorage.removeItem(k));
      } else {
        await Promise.all(keys.map((k) => SecureStore.deleteItemAsync(k).catch(() => {})));
        await AsyncStorage.clear().catch(() => {});
      }
    } catch {}
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.container}>
          <Text style={styles.title}>Unable to Open Authenticator</Text>
          <Text style={styles.subtitle}>
            A startup error occurred ({this.state.errorMessage}). You can retry or reset cached local session data.
          </Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={this.handleRetry}>
            <Text style={styles.primaryText}>Retry</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={this.handleResetAndRetry}>
            <Text style={styles.secondaryText}>Reset Local Data &amp; Retry</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function RootLayout() {
  useEffect(() => {
    // Dismiss splash screen immediately once layout is rendered safely
    try {
      SplashScreen.hideAsync().catch(() => {});
    } catch {
      // Ignore splash screen lifecycle notice
    }
  }, []);

  return (
    <RootErrorBoundary>
      <ThemeProvider value={DarkTheme}>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#000000' } }}>
          <Stack.Screen name="index" />
        </Stack>
      </ThemeProvider>
    </RootErrorBoundary>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#09090b',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  title: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 8,
    textAlign: 'center',
  },
  subtitle: {
    color: '#a1a1aa',
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 24,
    lineHeight: 20,
  },
  primaryBtn: {
    width: '100%',
    maxWidth: 280,
    backgroundColor: '#ffffff',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    marginBottom: 10,
  },
  primaryText: {
    color: '#09090b',
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    width: '100%',
    maxWidth: 280,
    backgroundColor: '#18181b',
    borderWidth: 1,
    borderColor: '#27272a',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  secondaryText: {
    color: '#e4e4e7',
    fontSize: 13,
    fontWeight: '600',
  },
});
