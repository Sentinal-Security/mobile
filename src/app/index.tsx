import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  ScrollView,
  StyleSheet,
  Alert,
  Image,
  Modal,
  KeyboardAvoidingView,
  Platform,
  AppState,
  Linking,
  Vibration,
  useWindowDimensions,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
} from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as Clipboard from "expo-clipboard";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Notifications from "expo-notifications";
import * as LocalAuthentication from "expo-local-authentication";
import * as SplashScreen from "expo-splash-screen";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import { DARK_COLORS, LIGHT_COLORS, type ThemeColors } from "../theme/colors";
import appConfig from "../../app.json";

const APP_VERSION = appConfig?.expo?.version || "1.0.1";
import { ImageCaptcha, IMAGE_CAPTCHA_POOL_LENGTH } from "../components/ImageCaptcha";
import {
  generateTotp,
  getSecondsRemaining,
} from "@/utils/totp";
import {
  recordMobileTelemetry,
  bindDevice,
  unbindDevice,
  fetchBoundDevices,
  syncMobilePin,
  type BoundDevice,
  fetchAccountActivity,
  loginMobileAccount,
  verifyMobileLoginOtp,
  logoutMobileSession,
  fetchPersonalAuditLogs,
  WEB_PORTAL_URL,
  type MobileSessionUser,
  type ServerAuditLogEntry,
} from "../../services/api";
import {
  TotpAccount,
  AuditLogEntry,
  isHardwareVaultAvailable,
  getOrCreateDeviceUuid,
  loadAccountsFromVault,
  saveAccountsToVault,
  loadVaultSettings,
  saveVaultSettings,
  loadAuditLogs,
  recordAuditLog,
  loadMasterPin,
  saveMasterPin,
  clearMasterPin,
  verifyHashedPin,
  loadPinLockoutState,
  recordPinFailure,
  resetPinFailures,
} from "@/utils/vault";
import {
  DEFAULT_MOBILE_CONFIG,
  loadCachedMobileConfig,
  syncMobileConfig,
  buildNumberMatchOptions,
  type MobileRemoteConfig,
  type PushApprovalMode,
} from "@/utils/remoteConfig";
import {
  filterLocalAuditLogs,
  filterServerLogs,
  paginateItems,
  type LocalEventGroupFilter,
  type ServerCategoryFilter,
  type ServerSeverityFilter,
} from "@/utils/activityFilter";

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const safePromise = promise.catch(() => null as unknown as T);
  try {
    return await Promise.race([
      safePromise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}



const PORTAL_URL = "https://web-beta-orcin-33.vercel.app/";
const API_BASE_URL = "https://backend-pi68.onrender.com";

type AppTab = "DEVICES" | "KEYS" | "PROFILE";
const TAB_ORDER: AppTab[] = ["DEVICES", "KEYS", "PROFILE"];

interface PendingChallenge {
  id: number;
  userId: number;
  email: string;
  clientOrigin: string;
  matchCode?: string;
  approvalMode?: PushApprovalMode;
}

export default function AuthenticatorScreen() {
  const { width: windowWidth } = useWindowDimensions();
  const effectiveContainerWidth = Math.min(windowWidth, 480);
  const pageWidth = effectiveContainerWidth - 32;

  const [accounts, setAccounts] = useState<TotpAccount[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [isStartupComplete, setIsStartupComplete] = useState(false);
  const [isHardwareVault, setIsHardwareVault] = useState<boolean | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>("KEYS");
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);
  const [accountToDelete, setAccountToDelete] = useState<TotpAccount | null>(null);
  const pagerRef = useRef<ScrollView>(null);

  // Biometric Inherence Factor State
  const [hasBiometricHardware, setHasBiometricHardware] = useState(false);
  const [biometricEnrolled, setBiometricEnrolled] = useState(false);
  const [biometricTypeLabel, setBiometricTypeLabel] = useState<string>("BIOMETRIC");
  const [requireBiometrics, setRequireBiometrics] = useState(true);
  const [isVaultUnlocked, setIsVaultUnlocked] = useState(false);

  // Devices tab & Profile state
  const [boundDevices, setBoundDevices] = useState<BoundDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [confirmRemoveUuid, setConfirmRemoveUuid] = useState<string | null>(null);
  const [removingDeviceUuid, setRemovingDeviceUuid] = useState<string | null>(null);
  const [showDeviceDetails, setShowDeviceDetails] = useState(false);

  // TOTP Clock
  const [remainingSeconds, setRemainingSeconds] = useState(getSecondsRemaining());

  // Out-of-band Push Challenge
  const [pendingChallenge, setPendingChallenge] = useState<PendingChallenge | null>(null);
  const [isChallengeMinimized, setIsChallengeMinimized] = useState(false);
  const [respondingChallenge, setRespondingChallenge] = useState(false);
  const [pushToken, setPushToken] = useState<string | null>(null);
  const [notificationPermissionGranted, setNotificationPermissionGranted] = useState(false);
  const [deviceUuid, setDeviceUuid] = useState<string | null>(null);
  const deviceLabel = Device.modelName || Device.deviceName || `Sentinel ${Platform.OS.toUpperCase()}`;

  // Clock Skew & Per-Account Server Activity
  const [clockDriftSeconds, setClockDriftSeconds] = useState<number>(0);
  const [activityAccount, setActivityAccount] = useState<TotpAccount | null>(null);
  const [serverActivityLogs, setServerActivityLogs] = useState<ServerAuditLogEntry[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);

  // Per-Account Mobile Login, Account Switcher & Personal Audit Logs
  const MOBILE_SESSIONS_KEY = "sentinel_mobile_sessions_v1";
  const [signedInAccounts, setSignedInAccounts] = useState<MobileSessionUser[]>([]);
  const [activeAccountEmail, setActiveAccountEmail] = useState<string | null>(null);
  const [showAccountLoginModal, setShowAccountLoginModal] = useState(false);
  const [showAccountSwitcherModal, setShowAccountSwitcherModal] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginOtpStep, setLoginOtpStep] = useState(false);
  const [loginOtpCode, setLoginOtpCode] = useState("");
  const [loginOtpInfo, setLoginOtpInfo] = useState<string | null>(null);
  const [loginOtpResending, setLoginOtpResending] = useState(false);
  const [mobileCaptchaVerified, setMobileCaptchaVerified] = useState(false);
  const [captchaIndex, setCaptchaIndex] = useState(0);
  const [themeMode, setThemeMode] = useState<"dark" | "light">("dark");
  const [mobileConfig, setMobileConfig] = useState<MobileRemoteConfig>(DEFAULT_MOBILE_CONFIG);
  const mobileConfigRef = useRef<MobileRemoteConfig>(DEFAULT_MOBILE_CONFIG);
  mobileConfigRef.current = mobileConfig;
  const themeColors = themeMode === "light" ? LIGHT_COLORS : DARK_COLORS;
  const styles = useMemo(() => createStyles(themeColors), [themeColors]);
  const [personalLogs, setPersonalLogs] = useState<ServerAuditLogEntry[]>([]);
  const [personalLogsLoading, setPersonalLogsLoading] = useState(false);
  const [personalLogsError, setPersonalLogsError] = useState<string | null>(null);
  const [personalLogsQuery, setPersonalLogsQuery] = useState("");
  const [personalLogsCategory, setPersonalLogsCategory] = useState<ServerCategoryFilter>("ALL");
  const [personalLogsSeverity, setPersonalLogsSeverity] = useState<ServerSeverityFilter>("ALL");
  const [personalLogsPage, setPersonalLogsPage] = useState(1);
  const [localLogsGroup, setLocalLogsGroup] = useState<LocalEventGroupFilter>("ALL");
  const [localLogsPage, setLocalLogsPage] = useState(1);
  const [modalActivityQuery, setModalActivityQuery] = useState("");
  const [modalActivityPage, setModalActivityPage] = useState(1);

  const activeSessionUser =
    signedInAccounts.find((a) => a && typeof a.email === "string" && a.email === activeAccountEmail) ||
    signedInAccounts.find((a) => a && typeof a.email === "string") ||
    null;
  const visibleAccounts = useMemo(() => {
    if (!activeSessionUser || typeof activeSessionUser.email !== "string") return [];
    const activeEmail = activeSessionUser.email.trim().toLowerCase();
    const otherSessionEmails = new Set(
      signedInAccounts
        .filter((s) => s && typeof s.email === "string")
        .map((s) => s.email.trim().toLowerCase())
        .filter((e) => e !== activeEmail)
    );
    return accounts.filter((a) => {
      const accName = (typeof a?.name === "string" ? a.name : "").trim().toLowerCase();
      if (accName === activeEmail) return true;
      return !otherSessionEmails.has(accName);
    });
  }, [accounts, activeSessionUser, signedInAccounts]);

  // Audit Logs & Master PIN State
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [masterPin, setMasterPin] = useState<string | null>(null);
  const [pinLockoutUntil, setPinLockoutUntil] = useState<number>(0);
  const [isPinSetupMode, setIsPinSetupMode] = useState(false);
  const [enteredPin, setEnteredPin] = useState("");
  const [setupPin, setSetupPin] = useState("");
  const [setupPinConfirm, setSetupPinConfirm] = useState("");
  const [pinErrorMessage, setPinErrorMessage] = useState<string | null>(null);
  const [showSetupPin, setShowSetupPin] = useState(false);
  const [showSetupPinConfirm, setShowSetupPinConfirm] = useState(false);
  const [showEnteredPin, setShowEnteredPin] = useState(false);
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Native dialog and scanner concurrency guards
  const authInFlightRef = useRef(false);
  const lastBoundSignaturesRef = useRef<Map<string, string>>(new Map());

  // Non-blocking, defensive startup initialization lifecycle
  useEffect(() => {
    let isMounted = true;

    const initializeStartup = async () => {
      let hasHw = false;
      let isEnr = false;
      let enforceBio = true;

      try {
        // Phase 1: Hydrate hardware vault capability, biometric state, and stored accounts
        const isHwAvailable = (await withTimeout(isHardwareVaultAvailable(), 1500)) ?? false;
        if (!isMounted) return;
        setIsHardwareVault(isHwAvailable);

        hasHw = (await withTimeout(LocalAuthentication.hasHardwareAsync(), 1500)) ?? false;
        isEnr = (await withTimeout(LocalAuthentication.isEnrolledAsync(), 1500)) ?? false;
        if (!isMounted) return;
        setHasBiometricHardware(hasHw);
        setBiometricEnrolled(isEnr);

        const authTypes: LocalAuthentication.AuthenticationType[] =
          (await withTimeout(LocalAuthentication.supportedAuthenticationTypesAsync(), 1500)) ?? [];
        if (isMounted) {
          if (authTypes.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
            setBiometricTypeLabel("FINGERPRINT");
          } else if (authTypes.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
            setBiometricTypeLabel("FACE ID");
          } else if (authTypes.includes(LocalAuthentication.AuthenticationType.IRIS)) {
            setBiometricTypeLabel("IRIS");
          } else if (hasHw) {
            setBiometricTypeLabel("BIOMETRIC");
          } else {
            setBiometricTypeLabel("DEVICE PIN");
          }
        }

        const [storedUuid, lockoutState] = await Promise.all([
          withTimeout(getOrCreateDeviceUuid(), 1500),
          withTimeout(loadPinLockoutState(), 1500),
        ]);
        if (isMounted && storedUuid) {
          setDeviceUuid(storedUuid);
        }
        if (isMounted && lockoutState && lockoutState.lockoutUntil > Date.now()) {
          setPinLockoutUntil(lockoutState.lockoutUntil);
        }

        const storedLogs = (await withTimeout(loadAuditLogs(), 2000)) ?? [];
        if (isMounted) {
          setAuditLogs(storedLogs);
        }

        const storedPin = (await withTimeout(loadMasterPin(), 2000)) ?? null;
        if (isMounted) {
          setMasterPin(storedPin);
        }

        const settings = (await withTimeout(loadVaultSettings(), 2000)) ?? {
          requireBiometrics: false,
        };
        enforceBio = settings.requireBiometrics;
        if (isMounted) {
          setRequireBiometrics(enforceBio);
          if (!enforceBio) {
            setIsVaultUnlocked(true);
          } else if (hasHw && isEnr) {
            setIsVaultUnlocked(false);
          } else if (storedPin) {
            setIsVaultUnlocked(false);
          } else {
            // Mandatory fallback PIN setup for non-biometric devices / web
            setIsPinSetupMode(true);
            setIsVaultUnlocked(false);
          }
        }

        const storedAccounts = (await withTimeout(loadAccountsFromVault(), 2000)) ?? [];
        if (isMounted) {
          setAccounts(storedAccounts);
        }

        // Hydrate saved multi-account sessions & theme before startup completes to avoid login modal flicker
        const rawSessions =
          Platform.OS === "web"
            ? window.localStorage.getItem(MOBILE_SESSIONS_KEY)
            : await withTimeout(SecureStore.getItemAsync(MOBILE_SESSIONS_KEY), 1500);
        let hasValidSession = false;
        if (rawSessions && isMounted) {
          try {
            const parsed = JSON.parse(rawSessions);
            if (Array.isArray(parsed?.accounts)) {
              const validAccounts = parsed.accounts.filter(
                (acc: unknown): acc is MobileSessionUser =>
                  Boolean(acc && typeof acc === "object" && typeof (acc as MobileSessionUser).email === "string" && (acc as MobileSessionUser).email.trim().length > 0)
              );
              hasValidSession = validAccounts.length > 0;
              setSignedInAccounts(validAccounts);
            }
            if (typeof parsed?.activeEmail === "string" && parsed.activeEmail.trim().length > 0) {
              setActiveAccountEmail(parsed.activeEmail);
            }
          } catch {}
        }

        // Never leave an orphaned PIN behind when no account is signed in
        if (!hasValidSession && storedPin && isMounted) {
          await clearMasterPin().catch(() => {});
          await resetPinFailures().catch(() => {});
          setMasterPin(null);
          setPinLockoutUntil(0);
          if (enforceBio && (!hasHw || !isEnr)) {
            setIsPinSetupMode(true);
            setIsVaultUnlocked(false);
          }
        }

        const savedTheme =
          Platform.OS === "web"
            ? window.localStorage.getItem("sentinel_mobile_theme_v1")
            : await withTimeout(SecureStore.getItemAsync("sentinel_mobile_theme_v1"), 1500);
        if ((savedTheme === "light" || savedTheme === "dark") && isMounted) {
          setThemeMode(savedTheme);
        }

        const cachedConfig = await withTimeout(loadCachedMobileConfig(), 1000);
        if (cachedConfig && isMounted) {
          setMobileConfig(cachedConfig);
        }
      } catch {
      } finally {
        if (isMounted) {
          setIsLoaded(true);
          setIsStartupComplete(true);
        }
        try {
          SplashScreen.hideAsync().catch(() => {});
        } catch {
          // Ignore splash screen lifecycle notice
        }
      }

      // Phase 1b: Revalidate remote mobile config in background (non-blocking)
      syncMobileConfig(API_BASE_URL).then((fresh) => {
        if (fresh && isMounted) {
          setMobileConfig(fresh);
        }
      }).catch(() => {});

      // Phase 2: Setup push notification channel and acquire token quietly without blocking the UI
      try {
        Notifications.setNotificationHandler({
          handleNotification: async () => ({
            shouldShowAlert: true,
            shouldPlaySound: true,
            shouldSetBadge: true,
            shouldShowBanner: true,
            shouldShowList: true,
          }),
        });

        if (Platform.OS === "android") {
          await withTimeout(
            Notifications.setNotificationChannelAsync("mfa-alerts", {
              name: "MFA Security Challenges",
              importance: Notifications.AndroidImportance.MAX,
              vibrationPattern: [0, 250, 250, 250],
              lightColor: "#54f4fc",
              sound: "default",
            }),
            1500
          );
        }

        const permStatus = await withTimeout(Notifications.getPermissionsAsync(), 1500);
        let granted = permStatus?.status === "granted";
        if (!granted) {
          const reqRes = await withTimeout(Notifications.requestPermissionsAsync(), 2500);
          granted = reqRes?.status === "granted";
        }
        if (isMounted) {
          setNotificationPermissionGranted(granted);
        }

        if (granted && isMounted) {
          const deviceTokenRes = await withTimeout(Notifications.getDevicePushTokenAsync(), 2500);
          if (deviceTokenRes?.data && isMounted) {
            setPushToken(String(deviceTokenRes.data));
          }
        }
      } catch (pushErr) {
        console.warn("Background notification registration notice:", pushErr);
      }
    };

    initializeStartup();

    return () => {
      isMounted = false;
    };
  }, []);

  const handleToggleTheme = async () => {
    const next: "dark" | "light" = themeMode === "dark" ? "light" : "dark";
    setThemeMode(next);
    try {
      if (Platform.OS === "web") {
        window.localStorage.setItem("sentinel_mobile_theme_v1", next);
      } else {
        await SecureStore.setItemAsync("sentinel_mobile_theme_v1", next);
      }
    } catch {
      // Ignore storage write notice
    }
  };

  const resetMobileCaptcha = () => {
    setCaptchaIndex((prev) => (prev + 1) % IMAGE_CAPTCHA_POOL_LENGTH);
    setMobileCaptchaVerified(false);
  };

  const persistMobileSessions = async (nextAccounts: MobileSessionUser[], nextActiveEmail: string | null) => {
    try {
      const payload = JSON.stringify({ accounts: nextAccounts, activeEmail: nextActiveEmail });
      if (Platform.OS === "web") {
        window.localStorage.setItem(MOBILE_SESSIONS_KEY, payload);
      } else {
        await SecureStore.setItemAsync(MOBILE_SESSIONS_KEY, payload);
      }
    } catch {
      // Ignore storage write notice
    }
  };

  const loadPersonalLogsForAccount = async (account: MobileSessionUser | null) => {
    if (!account?.userId) {
      setPersonalLogs([]);
      return;
    }
    setPersonalLogsLoading(true);
    setPersonalLogsError(null);
    const res = await fetchPersonalAuditLogs(account.userId, 100);
    setPersonalLogsLoading(false);
    if (res.success && Array.isArray(res.data)) {
      setPersonalLogs(res.data);
      setPersonalLogsPage(1);
    } else {
      setPersonalLogsError(res.message || "Could not load account activity logs.");
    }
  };

  useEffect(() => {
    if (activeSessionUser?.userId) {
      loadPersonalLogsForAccount(activeSessionUser);
    } else {
      setPersonalLogs([]);
    }
  }, [activeSessionUser?.userId]);

  const completeMobileSignIn = async (signedUser: MobileSessionUser) => {
    const merged = [
      signedUser,
      ...signedInAccounts.filter((a) => a.email.toLowerCase() !== signedUser.email.toLowerCase()),
    ];
    setSignedInAccounts(merged);
    setActiveAccountEmail(signedUser.email);
    await persistMobileSessions(merged, signedUser.email);

    // Auto-pair TOTP & bind device for this signed-in account (1 account = 1 tied device)
    if (signedUser.mfaSecret) {
      const normalizedEmail = signedUser.email.trim().toLowerCase();
      setAccounts((prev) => {
        const exists = prev.some((a) => a.name?.trim().toLowerCase() === normalizedEmail);
        const nextAccounts: TotpAccount[] = exists
          ? prev.map((a) =>
              a.name?.trim().toLowerCase() === normalizedEmail
                ? { ...a, secret: signedUser.mfaSecret!, status: "ACTIVE" }
                : a
            )
          : [
              {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                name: normalizedEmail,
                issuer: "Sentinel Security",
                secret: signedUser.mfaSecret!,
                status: "ACTIVE",
              },
              ...prev,
            ];
        saveAccountsToVault(nextAccounts).catch(() => {});
        return nextAccounts;
      });
      if (deviceUuid) {
        try {
          const code = generateTotp(signedUser.mfaSecret);
          const sig = `${normalizedEmail}|${deviceUuid}|${pushToken || ""}`;
          lastBoundSignaturesRef.current.set(normalizedEmail, sig);
          bindDevice({
            email: normalizedEmail,
            deviceUuid,
            deviceName: deviceLabel,
            platform: Platform.OS,
            pushToken,
            totpCode: code,
          }).catch(() => {});
        } catch {
          // Ignore TOTP generation notice
        }
      }
    }

    setShowAccountLoginModal(false);
    setShowAccountSwitcherModal(false);
    setLoginEmail("");
    setLoginPassword("");
    setLoginOtpStep(false);
    setLoginOtpCode("");
    setLoginOtpInfo(null);
    resetMobileCaptcha();
  };

  const handleMobileSignIn = async () => {
    if (!loginEmail.trim() || !loginPassword) {
      setLoginError("Please enter your email and password.");
      return;
    }
    if (!mobileCaptchaVerified) {
      setLoginError("Please complete the human verification captcha.");
      return;
    }
    setLoginLoading(true);
    setLoginError(null);
    setLoginOtpInfo(null);
    const res = await loginMobileAccount(loginEmail, loginPassword);
    setLoginLoading(false);

    if (!res.success) {
      setLoginError(res.message || "Invalid email or password.");
      return;
    }

    if (res.mfaRequired) {
      setLoginOtpStep(true);
      setLoginOtpCode("");
      setLoginOtpInfo(
        res.message || `We sent a 6-digit verification code to ${loginEmail.trim().toLowerCase()}.`
      );
      return;
    }

    if (!res.user) {
      setLoginError(res.message || "Unable to complete sign-in.");
      return;
    }

    await completeMobileSignIn(res.user);
  };

  const handleVerifyMobileOtp = async () => {
    const cleanCode = loginOtpCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      setLoginError("Please enter the 6-digit verification code from your email.");
      return;
    }
    setLoginLoading(true);
    setLoginError(null);
    const res = await verifyMobileLoginOtp(loginEmail, cleanCode);
    setLoginLoading(false);

    if (!res.success || !res.user) {
      setLoginError(res.message || "Invalid or expired verification code.");
      return;
    }

    await completeMobileSignIn(res.user);
  };

  const handleResendMobileOtp = async () => {
    setLoginOtpResending(true);
    setLoginError(null);
    const res = await loginMobileAccount(loginEmail, loginPassword);
    setLoginOtpResending(false);
    if (!res.success) {
      setLoginError(res.message || "Failed to resend verification code.");
      return;
    }
    setLoginOtpInfo("A new 6-digit verification code has been sent to your email.");
  };

  const handleSwitchAccount = async (email: string) => {
    setActiveAccountEmail(email);
    setPendingChallenge(null);
    await persistMobileSessions(signedInAccounts, email);
    setShowAccountSwitcherModal(false);
  };

  const handleSignOutActive = async () => {
    if (!activeSessionUser) return;
    if (activeSessionUser.ssoToken) {
      logoutMobileSession(activeSessionUser.ssoToken).catch(() => {});
    }
    lastBoundSignaturesRef.current.delete(activeSessionUser.email.trim().toLowerCase());
    const remaining = signedInAccounts.filter(
      (a) => a.email.toLowerCase() !== activeSessionUser.email.toLowerCase()
    );
    const nextEmail = remaining[0]?.email || null;
    setSignedInAccounts(remaining);
    setActiveAccountEmail(nextEmail);
    setPendingChallenge(null);
    await persistMobileSessions(remaining, nextEmail);
    if (remaining.length === 0) {
      await clearMasterPin().catch(() => {});
      await resetPinFailures().catch(() => {});
      setMasterPin(null);
      setPinLockoutUntil(0);
      setEnteredPin("");
      setSetupPin("");
      setSetupPinConfirm("");
      setPinErrorMessage(null);
      setIsPinSetupMode(!hasBiometricHardware || !biometricEnrolled);
    }
    setShowAccountSwitcherModal(false);
  };

  // Bind this physical device to enrolled Sentinel accounts with proof of possession
  useEffect(() => {
    if (!deviceUuid || !isStartupComplete) return;

    accounts.forEach((acc) => {
      if (acc.status === "REVOKED" || acc.status === "UNLINKED") return;
      if (acc.name && acc.name.includes("@") && acc.secret) {
        const normalizedEmail = acc.name.trim().toLowerCase();
        const sig = `${normalizedEmail}|${deviceUuid}|${pushToken || ""}`;
        if (lastBoundSignaturesRef.current.get(normalizedEmail) === sig) {
          return;
        }
        try {
          const totpCode = generateTotp(acc.secret);
          lastBoundSignaturesRef.current.set(normalizedEmail, sig);
          bindDevice({
            email: normalizedEmail,
            deviceUuid,
            deviceName: deviceLabel,
            platform: Platform.OS,
            pushToken,
            totpCode,
          })
            .then((res) => {
              if (res?.data?.serverEpochMs) {
                const drift = Math.round(Math.abs(Date.now() - res.data.serverEpochMs) / 1000);
                setClockDriftSeconds(drift);
              }
            })
            .catch(() => {
              lastBoundSignaturesRef.current.delete(normalizedEmail);
            });
        } catch {
          // Ignore transient TOTP calculation notice during mount
        }
      }
    });
  }, [pushToken, deviceUuid, accounts, isStartupComplete]);

  // Handle tap on system push notification banner
  useEffect(() => {
    let responseSubscription: Notifications.Subscription | null = null;
    try {
      responseSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
        const data = response?.notification?.request?.content?.data;
        if (data?.challengeId) {
          const chId = Number(data.challengeId);
          setIsChallengeMinimized(false);
          setPendingChallenge({
            id: chId,
            userId: Number(data.userId || 0),
            email: String(data.email || ""),
            clientOrigin: String(data.clientOrigin || "Sentinel Web Portal"),
          });
        }
      });
    } catch {
    }

    return () => {
      responseSubscription?.remove();
    };
  }, []);

  // Foreground-only 1-second TOTP clock tick to avoid background UI thread commits
  useEffect(() => {
    const timer = setInterval(() => {
      if (AppState.currentState === "active") {
        setRemainingSeconds(getSecondsRemaining());
      }
    }, 1000);

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        setRemainingSeconds(getSecondsRemaining());
      }
    });

    return () => {
      clearInterval(timer);
      appStateSub.remove();
    };
  }, [requireBiometrics, masterPin]);

  // Poll for active push verification challenges strictly after startup settles
  useEffect(() => {
    if (!isLoaded || !isStartupComplete) return;

    let isMounted = true;
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    const checkPendingChallenges = async () => {
      if (
        !isMounted ||
        AppState.currentState !== "active" ||
        authInFlightRef.current
      ) {
        return;
      }

      const activeEmail = activeSessionUser?.email?.trim().toLowerCase();
      if (!activeEmail) return;

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const devParam = deviceUuid ? `&deviceUuid=${encodeURIComponent(deviceUuid)}` : "";
        const res = await fetch(
          `${API_BASE_URL}/api/mfa/challenge/pending?email=${encodeURIComponent(activeEmail)}${devParam}`,
          { signal: controller.signal }
        );
        clearTimeout(timer);
        if (!res.ok) return;
        const json = await res.json();
        if (json.data?.serverEpochMs) {
          const drift = Math.round(Math.abs(Date.now() - json.data.serverEpochMs) / 1000);
          setClockDriftSeconds(drift);
        }
        if (json.data?.deviceRevoked || json.data?.mfaDisabled) {
          const nextStatus: TotpAccount["status"] = json.data.deviceRevoked ? "REVOKED" : "UNLINKED";
          setAccounts((prev) => {
            let changed = false;
            const updated = prev.map((a) => {
              if (a.name?.trim().toLowerCase() === activeEmail && a.status !== nextStatus) {
                changed = true;
                return { ...a, status: nextStatus };
              }
              return a;
            });
            if (changed) saveAccountsToVault(updated).catch(() => {});
            return changed ? updated : prev;
          });
          setPendingChallenge((prev) =>
            prev && prev.email?.trim().toLowerCase() === activeEmail ? null : prev
          );
          return;
        }
        if (
          typeof json.data?.configVersion === "number" &&
          json.data.configVersion > mobileConfigRef.current.configVersion
        ) {
          syncMobileConfig(API_BASE_URL).then((fresh) => {
            if (fresh && isMounted) setMobileConfig(fresh);
          }).catch(() => {});
        }
        if (json.success && json.data?.hasPending && json.data.challenge) {
          const ch = json.data.challenge;
          if (!isMounted || authInFlightRef.current) return;

          setPendingChallenge((prev) => {
            if (prev && prev.id === ch.id) return prev;
            setIsChallengeMinimized(false);
            try {
              Vibration.vibrate([0, 250, 150, 250]);
              // Notify via system banner only when app is backgrounded so foreground modal does not duplicate
              if (AppState.currentState !== "active") {
                Notifications.scheduleNotificationAsync({
                  content: {
                    title: "Sentinel Security Sign-In Request",
                    body: `Sign-in request for ${ch.email}. Open Sentinel Authenticator to tap YES or NO.`,
                    data: {
                      challengeId: ch.id,
                      clientOrigin: ch.clientOrigin,
                      email: ch.email,
                    },
                    sound: "default",
                  },
                  trigger: Platform.OS === "android" ? { channelId: "mfa-alerts" } : null,
                }).catch(() => {});
              }
            } catch {
              // Ignore notification trigger notice
            }

            return {
              id: ch.id,
              userId: ch.userId,
              email: ch.email,
              clientOrigin: ch.clientOrigin || "Sentinel Web Portal",
              matchCode: typeof ch.matchCode === "string" ? ch.matchCode : undefined,
              approvalMode: ch.approvalMode === "NUMBER_MATCH" ? "NUMBER_MATCH" : "YES_NO",
            };
          });
        } else if (json.success && !json.data?.hasPending) {
          setPendingChallenge((prev) =>
            prev && prev.email?.trim().toLowerCase() === activeEmail ? null : prev
          );
        }
      } catch {
        // Ignore network errors or aborted requests during polling
      }
    };

    const initialTimer = setTimeout(() => {
      if (!isMounted) return;
      checkPendingChallenges();
      pollInterval = setInterval(checkPendingChallenges, 4000);
    }, 1000);

    return () => {
      isMounted = false;
      clearTimeout(initialTimer);
      if (pollInterval) {
        clearInterval(pollInterval);
      }
    };
  }, [activeSessionUser?.email, deviceUuid, isLoaded, isStartupComplete]);



  const handleCopyCode = async (id: string, codeToCopy: string) => {
    try {
      await Clipboard.setStringAsync(codeToCopy.replace(/\s/g, ""));
      setCopiedCodeId(id);
      setTimeout(() => {
        setCopiedCodeId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      Alert.alert("Copied", `Passcode ${codeToCopy} copied.`);
    }
  };

  const handleSelectTab = (tab: AppTab) => {
    setActiveTab(tab);
    if (Platform.OS !== "web") {
      pagerRef.current?.scrollTo({ x: TAB_ORDER.indexOf(tab) * pageWidth, animated: true });
    }
  };

  const handleScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const pageIndex = Math.round(e.nativeEvent.contentOffset.x / pageWidth);
    const next = TAB_ORDER[pageIndex];
    if (next && next !== activeTab) setActiveTab(next);
  };

  // Re-align horizontal pager when viewport resizes dynamically (native mobile)
  useEffect(() => {
    if (Platform.OS !== "web") {
      pagerRef.current?.scrollTo({ x: TAB_ORDER.indexOf(activeTab) * pageWidth, animated: false });
    }
  }, [pageWidth]);

  // Devices tab: phones bound to the active account
  const loadBoundDevices = async () => {
    const email = activeSessionUser?.email;
    if (!email) {
      setBoundDevices([]);
      return;
    }
    setDevicesLoading(true);
    setDevicesError(null);
    const res = await fetchBoundDevices(email);
    setDevicesLoading(false);
    if (res.success && Array.isArray(res.data)) {
      setBoundDevices(res.data);
    } else {
      setDevicesError(res.message || "Could not load devices.");
    }
  };

  useEffect(() => {
    if (activeTab === "DEVICES" && isVaultUnlocked && activeSessionUser?.email) {
      loadBoundDevices();
    }
    setConfirmRemoveUuid(null);
  }, [activeTab, activeSessionUser?.email, isVaultUnlocked]);

  const handleRemoveBoundDevice = async (target: BoundDevice) => {
    const email = activeSessionUser?.email?.trim().toLowerCase();
    if (!email) return;
    setRemovingDeviceUuid(target.deviceUuid);
    try {
      const res = await unbindDevice({ email, deviceUuid: target.deviceUuid });
      if (!res?.success) {
        setDevicesError(res?.message || "Could not remove device.");
      } else {
        recordAuditLog({
          eventType: "DEVICE_UNBOUND",
          title: "Device Removed",
          details: `Removed ${target.deviceName || "device"} from ${email}`,
          account: email,
        })
          .then((log) => setAuditLogs((prev) => [log, ...prev]))
          .catch(() => {});
      }
    } catch {
      setDevicesError("Could not reach the server.");
    } finally {
      setRemovingDeviceUuid(null);
      setConfirmRemoveUuid(null);
      loadBoundDevices();
    }
  };

  const openPortalUrl = async (url: string = PORTAL_URL) => {
    try {
      await WebBrowser.openBrowserAsync(url);
    } catch {
      Linking.openURL(url).catch(() => {
        Alert.alert("Link Notice", `Please visit ${url} in your browser.`);
      });
    }
  };

  // Master Security PIN Handlers
  const handleSaveMasterPin = async () => {
    const cleanPin = setupPin.trim();
    if (!/^\d{4,8}$/.test(cleanPin)) {
      setPinErrorMessage("PIN must be 4 to 8 numeric digits.");
      return;
    }
    if (cleanPin !== setupPinConfirm.trim()) {
      setPinErrorMessage("PIN confirmation does not match. Please re-enter.");
      return;
    }
    const storedHash = await saveMasterPin(cleanPin);
    await resetPinFailures();
    setPinLockoutUntil(0);
    setMasterPin(storedHash || cleanPin);
    setIsPinSetupMode(false);
    setIsVaultUnlocked(true);
    setPinErrorMessage(null);
    setSetupPin("");
    setSetupPinConfirm("");

    if (activeSessionUser?.email) {
      syncMobilePin({
        email: activeSessionUser.email,
        ssoToken: activeSessionUser.ssoToken,
        deviceUuid,
        pin: cleanPin,
      }).catch(() => {});
    }

    const newLog = await recordAuditLog({
      eventType: "PIN_CONFIGURED",
      title: "Master Security PIN Configured",
      details: "Configured hashed fallback security PIN for authenticator access",
    });
    setAuditLogs((prev) => [newLog, ...prev]);
    Alert.alert("Security PIN Configured", "Your Master PIN is active. Use this PIN whenever unlocking the authenticator.");
  };

  const handleUnlockWithPin = async () => {
    const cleanPin = enteredPin.trim();
    if (!masterPin) {
      setIsVaultUnlocked(true);
      return;
    }
    if (!cleanPin) {
      setPinErrorMessage("Please enter your PIN.");
      return;
    }
    if (verifyHashedPin(cleanPin, masterPin)) {
      await resetPinFailures();
      setPinLockoutUntil(0);
      if (!masterPin.startsWith("v1$") || masterPin.split("$").length !== 4) {
        const migrated = await saveMasterPin(cleanPin);
        if (migrated) setMasterPin(migrated);
      }
      setIsVaultUnlocked(true);
      setEnteredPin("");
      setPinErrorMessage(null);
      if (activeSessionUser?.email) {
        syncMobilePin({
          email: activeSessionUser.email,
          ssoToken: activeSessionUser.ssoToken,
          deviceUuid,
          pin: cleanPin,
        }).catch(() => {});
      }
      const newLog = await recordAuditLog({
        eventType: "VAULT_UNLOCKED",
        title: "Vault Unlocked",
        details: "Authenticated via Master Security PIN",
      });
      setAuditLogs((prev) => [newLog, ...prev]);
    } else {
      setEnteredPin("");
      setPinErrorMessage("Incorrect PIN. Please try again.");
    }
  };

  const handleStartPinChange = () => {
    setSetupPin("");
    setSetupPinConfirm("");
    setPinErrorMessage(null);
    setIsPinSetupMode(true);
    setIsVaultUnlocked(false);
  };

  // Authenticate with Android system biometrics or device PIN / Pattern
  const handleUnlockApp = async () => {
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    try {
      const hasHw = (await withTimeout(LocalAuthentication.hasHardwareAsync(), 2000)) ?? false;
      const isEnr = (await withTimeout(LocalAuthentication.isEnrolledAsync(), 2000)) ?? false;

      if (!hasHw || !isEnr) {
        if (!masterPin) {
          setIsPinSetupMode(true);
        }
        return;
      }

      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: "Unlock Sentinel Security Authenticator",
        cancelLabel: "Cancel",
        fallbackLabel: masterPin ? "Use Master PIN" : "Use Screen Lock",
        disableDeviceFallback: false,
      });

      if (result.success) {
        setIsVaultUnlocked(true);
        const newLog = await recordAuditLog({
          eventType: "VAULT_UNLOCKED",
          title: "Vault Unlocked",
          details: "Authenticated via device biometrics",
        });
        setAuditLogs((prev) => [newLog, ...prev]);
        recordMobileTelemetry({
          actionType: "APP_LOCK_UNLOCK_SUCCESS",
          details: "User authenticated to open Sentinel Authenticator",
        });
      }
    } catch {
      Alert.alert("Authentication Error", "Unable to verify device credentials. Please try again.");
    } finally {
      authInFlightRef.current = false;
    }
  };

  // Lock app
  const handleLockApp = async () => {
    setIsVaultUnlocked(false);
    setEnteredPin("");
    setPinErrorMessage(null);
    const newLog = await recordAuditLog({
      eventType: "VAULT_LOCKED",
      title: "Vault Locked",
      details: "User manually locked authenticator vault",
    });
    setAuditLogs((prev) => [newLog, ...prev]);
  };

  // Toggle biometric enforcement preference (applies on next lock/background, never kicks user out mid-session)
  const handleToggleBiometrics = async () => {
    const nextVal = !requireBiometrics;
    setRequireBiometrics(nextVal);
    if (!nextVal) {
      setIsVaultUnlocked(true);
    }
    await saveVaultSettings({ requireBiometrics: nextVal });
    recordMobileTelemetry({
      actionType: "BIOMETRIC_PREFERENCE_CHANGED",
      details: `Biometric lock policy set to ${nextVal ? "ENFORCED" : "DISABLED"}`,
    });
  };

  // Handle push approval with biometric verification gate
  const handleRespondChallenge = async (action: "APPROVE" | "DENY", selectedCode?: string) => {
    if (!pendingChallenge || respondingChallenge) return;

    if (action === "APPROVE") {
      if (authInFlightRef.current) return;
      authInFlightRef.current = true;
      try {
        const hasHardware = (await withTimeout(LocalAuthentication.hasHardwareAsync(), 2000)) ?? false;
        const isEnrolled = (await withTimeout(LocalAuthentication.isEnrolledAsync(), 2000)) ?? false;
        if (hasHardware && isEnrolled) {
          const authResult = await LocalAuthentication.authenticateAsync({
            promptMessage: "Authenticate to Confirm Sign-In",
            cancelLabel: "Cancel",
            fallbackLabel: "Use Device PIN",
            disableDeviceFallback: false,
          });
          if (!authResult.success) {
            Alert.alert("Authentication Canceled", "Biometric or PIN verification is required to approve access.");
            return;
          }
        } else if (!isVaultUnlocked) {
          Alert.alert("Vault Locked", "Unlock the Sentinel Authenticator vault before approving sign-in requests.");
          return;
        }
      } catch {
        Alert.alert("Authentication Failed", "Could not verify device identity. Sign-in approval aborted.");
        return;
      } finally {
        authInFlightRef.current = false;
      }
    }

    setRespondingChallenge(true);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(`${API_BASE_URL}/api/mfa/challenge/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: pendingChallenge.id,
          action,
          selectedCode,
          deviceUuid,
          deviceName: deviceLabel,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const json = await res.json();
      if (json.success) {
        const challengeOrigin = pendingChallenge.clientOrigin;
        const challengeEmail = pendingChallenge.email;
        const challengeId = pendingChallenge.id;
        setPendingChallenge(null);
        if (action === "APPROVE") {
          const log = await recordAuditLog({
            eventType: "LOGIN_APPROVED",
            title: "Login Request Approved",
            details: `Approved challenge #${challengeId} with verification code ${selectedCode || "confirmed"}`,
            origin: challengeOrigin,
            account: challengeEmail,
          });
          setAuditLogs((prev) => [log, ...prev]);
          Alert.alert("Authorization Approved", "Sign-in approved successfully.");
        } else {
          const log = await recordAuditLog({
            eventType: "LOGIN_DENIED",
            title: "Login Request Denied",
            details: `Declined sign-in challenge #${challengeId}`,
            origin: challengeOrigin,
            account: challengeEmail,
          });
          setAuditLogs((prev) => [log, ...prev]);
          Alert.alert("Authorization Denied", "Sign-in request denied.");
        }
      } else {
        if (res.status === 409 || res.status === 410) {
          setPendingChallenge(null);
        }
        Alert.alert("Verification Error", json.message || "Failed to process authorization.");
      }
    } catch {
      Alert.alert("Network Error", "Could not reach Sentinel Security Gateway.");
    } finally {
      setRespondingChallenge(false);
    }
  };

  const handleInitiateDelete = (account: TotpAccount, e?: any) => {
    e?.stopPropagation?.();
    setAccountToDelete(account);
  };

  const handleOpenAccountActivity = async (account: TotpAccount) => {
    setActivityAccount(account);
    setServerActivityLogs([]);
    setActivityError(null);
    setModalActivityQuery("");
    setModalActivityPage(1);

    if (!account.name || !account.name.includes("@") || !deviceUuid) {
      setActivityError("Server activity is available for Sentinel email-bound accounts.");
      return;
    }

    setLoadingActivity(true);
    try {
      const totpCode = generateTotp(account.secret);
      const res = await fetchAccountActivity({
        email: account.name.trim().toLowerCase(),
        totpCode,
        deviceUuid,
        limit: 100,
      });
      if (res.success && Array.isArray(res.data)) {
        setServerActivityLogs(res.data);
      } else {
        setActivityError(res.message || "Unable to load server account activity.");
      }
    } catch {
      setActivityError("Network error while fetching account activity.");
    } finally {
      setLoadingActivity(false);
    }
  };

  const executeDeleteAccount = async (target: TotpAccount) => {
    const displayName = target.issuer ? `${target.issuer} (${target.name})` : target.name;

    // Unbind this specific physical device on backend if this is a Sentinel email account
    if (target.name && target.name.includes("@") && deviceUuid) {
      unbindDevice({
        email: target.name.trim().toLowerCase(),
        deviceUuid,
      }).catch(() => {});
    }

    // Resilient account deletion matching by ID or name + secret fallback
    setAccounts((prev) => {
      const updated = prev.filter((acc) => {
        if (target.id && acc.id) return acc.id !== target.id;
        return !(acc.name === target.name && acc.secret === target.secret);
      });
      saveAccountsToVault(updated).catch(() => {});
      return updated;
    });

    setAccountToDelete(null);

    try {
      const log = await recordAuditLog({
        eventType: "DEVICE_UNBOUND",
        title: "Device Unbound & Key Removed",
        details: `Unbound ${deviceLabel} and removed local TOTP credential for ${displayName}. Account MFA remains active.`,
        account: target.name,
      });
      setAuditLogs((prev) => [log, ...prev]);
    } catch {
    }

    recordMobileTelemetry({
      actionType: "DEVICE_UNBOUND",
      details: `User unbound ${deviceLabel} and removed enrolled key for ${displayName}`,
      userEmail: target.name,
      severity: "WARN",
    });
  };

  const progressPercent = Math.max(0, Math.min(100, (remainingSeconds / 30) * 100));

  const formatServerTime = (value: string | null) => {
    if (!value) return "unknown";
    return value.replace("T", " ").slice(0, 16);
  };

  const renderDevicesTab = () => (
    <ScrollView
      style={styles.pageContentFlex}
      contentContainerStyle={styles.scrollPaddingWithDock}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.securitySectionCard}>
        <View style={styles.auditHeaderRow}>
          <Text style={styles.securitySectionTitle}>MY DEVICES</Text>
          <TouchableOpacity style={styles.pinChangeButton} onPress={loadBoundDevices}>
            <Text style={styles.pinChangeButtonText}>{devicesLoading ? "LOADING..." : "REFRESH"}</Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.securitySectionSubtitle}>
          {activeSessionUser
            ? `Phones that can approve sign-ins for ${activeSessionUser.email}.`
            : "Sign in to see your devices."}
        </Text>

        {devicesError && (
          <Text style={{ color: themeColors.danger, fontSize: 11, marginBottom: 8 }}>{devicesError}</Text>
        )}

        {boundDevices.length === 0 ? (
          <Text style={styles.emptyAuditText}>
            {devicesLoading ? "Loading devices..." : "No devices linked yet."}
          </Text>
        ) : (
          boundDevices.map((d) => {
            const isThisDevice = deviceUuid !== null && d.deviceUuid === deviceUuid;
            const confirming = confirmRemoveUuid === d.deviceUuid;
            const removing = removingDeviceUuid === d.deviceUuid;
            return (
              <View
                key={d.deviceUuid}
                style={{ paddingVertical: 10, borderTopWidth: 1, borderTopColor: themeColors.borderSubtle }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
                      <Text
                        style={{ color: themeColors.textPrimary, fontSize: 13, fontWeight: "700", marginRight: 6 }}
                        numberOfLines={1}
                      >
                        {d.deviceName || "Unnamed device"}
                      </Text>
                      {isThisDevice && (
                        <View style={styles.issuerBadge}>
                          <Text style={styles.issuerBadgeText}>THIS DEVICE</Text>
                        </View>
                      )}
                    </View>
                    <Text style={{ color: themeColors.textMuted, fontSize: 11, marginTop: 2 }}>
                      {(d.platform || "unknown").toUpperCase()} | Last seen {formatServerTime(d.lastSeenAt)}
                    </Text>
                  </View>
                  {!confirming && (
                    <TouchableOpacity
                      style={styles.cardDeleteBtn}
                      onPress={() => setConfirmRemoveUuid(d.deviceUuid)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Text style={styles.cardDeleteBtnText}>REMOVE</Text>
                    </TouchableOpacity>
                  )}
                </View>
                {confirming && (
                  <View style={{ flexDirection: "row", alignItems: "center", marginTop: 8 }}>
                    <Text style={{ flex: 1, color: themeColors.textSecondary, fontSize: 11, paddingRight: 8 }}>
                      {isThisDevice
                        ? "Remove this phone? It will stop getting sign-in requests."
                        : "Remove this device?"}
                    </Text>
                    <TouchableOpacity
                      style={[styles.cardDeleteBtn, { marginRight: 8 }]}
                      disabled={removing}
                      onPress={() => handleRemoveBoundDevice(d)}
                    >
                      <Text style={styles.cardDeleteBtnText}>{removing ? "REMOVING..." : "YES, REMOVE"}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.cardActivityBtn} onPress={() => setConfirmRemoveUuid(null)}>
                      <Text style={styles.cardActivityBtnText}>CANCEL</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            );
          })
        )}
      </View>
    </ScrollView>
  );

  const ACTIVITY_PAGE_SIZE = 5;

  const filteredPersonalLogs = useMemo(
    () =>
      filterServerLogs(personalLogs, {
        query: personalLogsQuery,
        category: personalLogsCategory,
        severity: personalLogsSeverity,
      }),
    [personalLogs, personalLogsQuery, personalLogsCategory, personalLogsSeverity]
  );

  const personalPagination = useMemo(
    () => paginateItems(filteredPersonalLogs, personalLogsPage, ACTIVITY_PAGE_SIZE),
    [filteredPersonalLogs, personalLogsPage]
  );

  const filteredLocalLogs = useMemo(
    () =>
      filterLocalAuditLogs(auditLogs, {
        group: localLogsGroup,
      }),
    [auditLogs, localLogsGroup]
  );

  const localPagination = useMemo(
    () => paginateItems(filteredLocalLogs, localLogsPage, ACTIVITY_PAGE_SIZE),
    [filteredLocalLogs, localLogsPage]
  );

  const filteredModalLogs = useMemo(
    () =>
      filterServerLogs(serverActivityLogs, {
        query: modalActivityQuery,
      }),
    [serverActivityLogs, modalActivityQuery]
  );

  const modalPagination = useMemo(
    () => paginateItems(filteredModalLogs, modalActivityPage, ACTIVITY_PAGE_SIZE),
    [filteredModalLogs, modalActivityPage]
  );

  const serverCategoryChips: { value: ServerCategoryFilter; label: string }[] = [
    { value: "ALL", label: "All" },
    { value: "AUTH", label: "Auth" },
    { value: "MFA", label: "MFA" },
    { value: "SSO", label: "SSO" },
    { value: "ADMIN", label: "Admin" },
    { value: "TELEMETRY", label: "Telemetry" },
  ];

  const serverSeverityChips: { value: ServerSeverityFilter; label: string }[] = [
    { value: "ALL", label: "All Levels" },
    { value: "INFO", label: "Info" },
    { value: "WARN", label: "Warnings" },
    { value: "ALERT", label: "Alerts" },
  ];

  const localGroupChips: { value: LocalEventGroupFilter; label: string }[] = [
    { value: "ALL", label: "All" },
    { value: "APPROVED", label: "Approved" },
    { value: "DENIED", label: "Denied" },
    { value: "PAIRING", label: "Pairing" },
    { value: "VAULT", label: "Vault & PIN" },
  ];

  const renderLogsFooter = () => (
    <View style={{ marginTop: 6 }}>
      <View style={styles.securitySectionCard}>
        <View style={styles.auditHeaderRow}>
          <Text style={styles.securitySectionTitle}>ACTIVITY</Text>
          <TouchableOpacity
            style={styles.pinChangeButton}
            onPress={() => loadPersonalLogsForAccount(activeSessionUser)}
          >
            <Text style={styles.pinChangeButtonText}>
              {personalLogsLoading ? "LOADING..." : "REFRESH"}
            </Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.securitySectionSubtitle}>
          {activeSessionUser
            ? `Recent sign-ins and changes for ${activeSessionUser.email}.`
            : "Sign in to see activity."}
        </Text>

        {personalLogsError && (
          <Text style={{ color: "#fb7185", fontSize: 11, marginBottom: 8 }}>{personalLogsError}</Text>
        )}

        {personalLogs.length > 0 && (
          <>
            <View style={styles.activitySearchRow}>
              <TextInput
                style={styles.activitySearchInput}
                placeholder="Search action, IP, target, device..."
                placeholderTextColor={themeColors.textMuted}
                value={personalLogsQuery}
                onChangeText={(text) => {
                  setPersonalLogsQuery(text);
                  setPersonalLogsPage(1);
                }}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {personalLogsQuery.length > 0 && (
                <TouchableOpacity
                  style={styles.activityClearBtn}
                  onPress={() => {
                    setPersonalLogsQuery("");
                    setPersonalLogsPage(1);
                  }}
                >
                  <Text style={styles.activityClearBtnText}>CLEAR</Text>
                </TouchableOpacity>
              )}
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.activityChipRow}
            >
              {serverCategoryChips.map((chip) => {
                const active = personalLogsCategory === chip.value;
                return (
                  <TouchableOpacity
                    key={chip.value}
                    style={[styles.activityChip, active && styles.activityChipActive]}
                    onPress={() => {
                      setPersonalLogsCategory(chip.value);
                      setPersonalLogsPage(1);
                    }}
                  >
                    <Text style={[styles.activityChipText, active && styles.activityChipTextActive]}>
                      {chip.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.activityChipRow}
            >
              {serverSeverityChips.map((chip) => {
                const active = personalLogsSeverity === chip.value;
                return (
                  <TouchableOpacity
                    key={chip.value}
                    style={[styles.activityChip, active && styles.activityChipActive]}
                    onPress={() => {
                      setPersonalLogsSeverity(chip.value);
                      setPersonalLogsPage(1);
                    }}
                  >
                    <Text style={[styles.activityChipText, active && styles.activityChipTextActive]}>
                      {chip.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </>
        )}

        {personalPagination.pageItems.length > 0 ? (
          <>
            <View style={styles.auditList}>
              {personalPagination.pageItems.map((log) => (
                <View key={log.id} style={styles.auditItem}>
                  <View style={styles.auditTopRow}>
                    <View style={styles.auditTypeBadge}>
                      <Text style={styles.auditTypeBadgeText}>{log.actionType}</Text>
                    </View>
                    <Text style={styles.auditTimeText}>{log.createdAt}</Text>
                  </View>
                  <Text style={styles.auditItemDetails}>{log.details || log.actionType}</Text>
                  <Text style={styles.auditItemOrigin}>
                    IP: {log.ipAddress || "N/A"} | Target: {log.targetResource || "N/A"}
                  </Text>
                  <Text style={styles.auditItemAccount}>
                    Device: {log.userAgent || "Unknown device"}
                  </Text>
                </View>
              ))}
            </View>

            {personalPagination.totalItems > ACTIVITY_PAGE_SIZE && (
              <View style={styles.paginationRow}>
                <TouchableOpacity
                  style={[
                    styles.paginationBtn,
                    personalPagination.safePage <= 1 && styles.paginationBtnDisabled,
                  ]}
                  disabled={personalPagination.safePage <= 1}
                  onPress={() => setPersonalLogsPage((p) => Math.max(1, p - 1))}
                >
                  <Text style={styles.paginationBtnText}>PREV</Text>
                </TouchableOpacity>
                <Text style={styles.paginationInfoText}>
                  Page {personalPagination.safePage} of {personalPagination.totalPages} ({personalPagination.totalItems})
                </Text>
                <TouchableOpacity
                  style={[
                    styles.paginationBtn,
                    personalPagination.safePage >= personalPagination.totalPages &&
                      styles.paginationBtnDisabled,
                  ]}
                  disabled={personalPagination.safePage >= personalPagination.totalPages}
                  onPress={() =>
                    setPersonalLogsPage((p) => Math.min(personalPagination.totalPages, p + 1))
                  }
                >
                  <Text style={styles.paginationBtnText}>NEXT</Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        ) : (
          <Text style={styles.emptyAuditText}>
            {personalLogsLoading
              ? "Loading account activity..."
              : personalLogs.length > 0
              ? "No activity matches the selected filters."
              : "No activity yet."}
          </Text>
        )}
      </View>

      {/* Local log for this phone */}
      <View style={styles.securitySectionCard}>
        <View style={styles.auditHeaderRow}>
          <Text style={styles.securitySectionTitle}>ON THIS PHONE</Text>
        </View>
        <Text style={styles.securitySectionSubtitle}>
          Sign-in approvals, denials and lock events on this phone.
        </Text>

        {auditLogs.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.activityChipRow}
          >
            {localGroupChips.map((chip) => {
              const active = localLogsGroup === chip.value;
              return (
                <TouchableOpacity
                  key={chip.value}
                  style={[styles.activityChip, active && styles.activityChipActive]}
                  onPress={() => {
                    setLocalLogsGroup(chip.value);
                    setLocalLogsPage(1);
                  }}
                >
                  <Text style={[styles.activityChipText, active && styles.activityChipTextActive]}>
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        {localPagination.pageItems.length > 0 ? (
          <>
            <View style={styles.auditList}>
              {localPagination.pageItems.map((log) => {
                const dateStr = new Date(log.timestamp).toLocaleTimeString("en-US", {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                  hour12: true,
                });
                const isApproval = log.eventType === "LOGIN_APPROVED";
                const isDenial = log.eventType === "LOGIN_DENIED";
                const isPair = log.eventType === "ACCOUNT_PAIRED";

                return (
                  <View key={log.id} style={styles.auditItem}>
                    <View style={styles.auditTopRow}>
                      <View
                        style={[
                          styles.auditTypeBadge,
                          isApproval && styles.auditTypeBadgeSuccess,
                          isDenial && styles.auditTypeBadgeDanger,
                          isPair && styles.auditTypeBadgeInfo,
                        ]}
                      >
                        <Text
                          style={[
                            styles.auditTypeBadgeText,
                            isApproval && styles.auditTypeBadgeTextSuccess,
                            isDenial && styles.auditTypeBadgeTextDanger,
                            isPair && styles.auditTypeBadgeTextInfo,
                          ]}
                        >
                          {log.eventType.replace(/_/g, " ")}
                        </Text>
                      </View>
                      <Text style={styles.auditTimeText}>{dateStr}</Text>
                    </View>
                    <Text style={styles.auditItemTitle}>{log.title}</Text>
                    <Text style={styles.auditItemDetails}>{log.details}</Text>
                    {log.origin ? (
                      <Text style={styles.auditItemOrigin}>ORIGIN: {log.origin}</Text>
                    ) : null}
                    {log.account ? (
                      <Text style={styles.auditItemAccount}>IDENTITY: {log.account}</Text>
                    ) : null}
                  </View>
                );
              })}
            </View>

            {localPagination.totalItems > ACTIVITY_PAGE_SIZE && (
              <View style={styles.paginationRow}>
                <TouchableOpacity
                  style={[
                    styles.paginationBtn,
                    localPagination.safePage <= 1 && styles.paginationBtnDisabled,
                  ]}
                  disabled={localPagination.safePage <= 1}
                  onPress={() => setLocalLogsPage((p) => Math.max(1, p - 1))}
                >
                  <Text style={styles.paginationBtnText}>PREV</Text>
                </TouchableOpacity>
                <Text style={styles.paginationInfoText}>
                  Page {localPagination.safePage} of {localPagination.totalPages} ({localPagination.totalItems})
                </Text>
                <TouchableOpacity
                  style={[
                    styles.paginationBtn,
                    localPagination.safePage >= localPagination.totalPages &&
                      styles.paginationBtnDisabled,
                  ]}
                  disabled={localPagination.safePage >= localPagination.totalPages}
                  onPress={() =>
                    setLocalLogsPage((p) => Math.min(localPagination.totalPages, p + 1))
                  }
                >
                  <Text style={styles.paginationBtnText}>NEXT</Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        ) : (
          <View style={styles.emptyAuditBox}>
            <Text style={styles.emptyAuditText}>
              {auditLogs.length > 0 ? "No phone events match the selected filter." : "Nothing yet."}
            </Text>
          </View>
        )}
      </View>
    </View>
  );

  const renderSecretKeyTab = () => (
    <FlatList
      data={visibleAccounts}
      keyExtractor={(item, index) => item.id || `${item.name}-${item.secret}-${index}`}
      contentContainerStyle={styles.listContentWithDock}
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={
        <>
          {clockDriftSeconds > 15 && (
            <View style={styles.driftWarningBanner}>
              <Text style={styles.driftWarningText}>
                CLOCK DRIFT DETECTED ({clockDriftSeconds}s): TOTP codes may be rejected. Enable automatic network time in device settings.
              </Text>
            </View>
          )}
          {pendingChallenge && isChallengeMinimized && (
            <TouchableOpacity
              style={styles.minimizedChallengeBanner}
              onPress={() => setIsChallengeMinimized(false)}
            >
              <Text style={styles.minimizedChallengeText}>
                PENDING SIGN-IN REQUEST FOR {pendingChallenge.email.toUpperCase()} — TAP TO REVIEW
              </Text>
            </TouchableOpacity>
          )}
        </>
      }
      renderItem={({ item }) => {
        let code = "------";
        try {
          code = generateTotp(item.secret);
        } catch {
          code = "------";
        }
        const formattedCode =
          code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
        const isCopied = copiedCodeId === item.id;

        return (
          <TouchableOpacity
            activeOpacity={0.88}
            style={[styles.accountCard, isCopied && styles.accountCardCopied]}
            onPress={() => handleCopyCode(item.id, code)}
          >
            {/* Header: Issuer + Algorithm badge */}
            <View style={styles.accountTopRow}>
              <View style={styles.accountIdentityGroup}>
                <Text style={styles.accountName} numberOfLines={1}>
                  {item.name}
                </Text>
                {item.issuer && (
                  <View style={styles.issuerBadge}>
                    <Text style={styles.issuerBadgeText}>{item.issuer.toUpperCase()}</Text>
                  </View>
                )}
                {(item.status === "REVOKED" || item.status === "UNLINKED") && (
                  <View style={styles.revokedBadge}>
                    <Text style={styles.revokedBadgeText}>
                      {item.status === "REVOKED" ? "DEVICE UNBOUND" : "MFA DISABLED"}
                    </Text>
                  </View>
                )}
              </View>
              <View style={styles.protocolBadge}>
                <Text style={styles.protocolBadgeText}>SHA-1 / 30S</Text>
              </View>
            </View>

            {/* Middle: Large Monospace Passcode & Quick Action */}
            <View style={styles.tokenRow}>
              <Text style={styles.totpToken}>{formattedCode}</Text>
              <View style={[styles.copyPill, isCopied && styles.copyPillActive]}>
                <Text style={[styles.copyPillText, isCopied && styles.copyPillTextActive]}>
                  {isCopied ? "COPIED" : "TAP TO COPY"}
                </Text>
              </View>
            </View>

            {/* Footer: Per-Card Synchronized Progress Line & Remaining Seconds */}
            <View style={styles.cardProgressRow}>
              <View style={styles.cardProgressTrack}>
                <View style={[styles.cardProgressBar, { width: `${progressPercent}%` }]} />
              </View>
              <Text style={styles.cardSecondsText}>{remainingSeconds}s</Text>
            </View>

            {/* Bottom Utility Row */}
            <View style={styles.cardUtilityRow}>
              <Text style={styles.secretHintText} numberOfLines={1}>
                KEY: {item.secret.slice(0, 4)}••••••••{item.secret.slice(-4)}
              </Text>
              <View style={styles.cardActionsGroup}>
                <TouchableOpacity
                  style={styles.cardActivityBtn}
                  onPress={(e) => {
                    e?.stopPropagation?.();
                    handleOpenAccountActivity(item);
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityLabel={`Activity for ${item.name}`}
                >
                  <Text style={styles.cardActivityBtnText}>ACTIVITY</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.cardDeleteBtn}
                  onPress={(e) => handleInitiateDelete(item, e)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityLabel={`Remove ${item.name}`}
                >
                  <Text style={styles.cardDeleteBtnText}>UNBIND</Text>
                </TouchableOpacity>
              </View>
            </View>
          </TouchableOpacity>
        );
      }}
      ListEmptyComponent={
        <View style={styles.securitySectionCard}>
          <Text style={styles.securitySectionTitle}>NO KEY YET</Text>
          <Text style={styles.securitySectionSubtitle}>
            {activeSessionUser
              ? `Turn on MFA for ${activeSessionUser.email} in the Web Portal, then sign out and sign in again. Your key is added automatically.`
              : "Sign in to get your key."}
          </Text>
          <TouchableOpacity style={styles.resourceButton} onPress={() => openPortalUrl(PORTAL_URL)}>
            <Text style={styles.resourceButtonText}>OPEN WEB PORTAL</Text>
          </TouchableOpacity>
        </View>
      }
      ListFooterComponent={renderLogsFooter()}
    />
  );

  const renderProfileTab = () => (
    <ScrollView
      style={styles.pageContentFlex}
      contentContainerStyle={styles.scrollPaddingWithDock}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.securitySectionCard}>
        <Text style={styles.securitySectionTitle}>ACCOUNT</Text>
        {activeSessionUser ? (
          <>
            <Text style={{ color: themeColors.textPrimary, fontSize: 16, fontWeight: "800" }}>
              {activeSessionUser.fullName || activeSessionUser.email}
            </Text>
            {activeSessionUser.fullName ? (
              <Text style={{ color: themeColors.textMuted, fontSize: 12, marginTop: 2 }}>{activeSessionUser.email}</Text>
            ) : null}
            {activeSessionUser.company ? (
              <Text style={{ color: themeColors.textMuted, fontSize: 12, marginTop: 2 }}>{activeSessionUser.company}</Text>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
              {signedInAccounts.length > 1 && (
                <TouchableOpacity style={styles.pinChangeButton} onPress={() => setShowAccountSwitcherModal(true)}>
                  <Text style={styles.pinChangeButtonText}>SWITCH ACCOUNT</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.pinChangeButton}
                onPress={() => {
                  setLoginError(null);
                  setShowAccountLoginModal(true);
                }}
              >
                <Text style={styles.pinChangeButtonText}>+ ADD ACCOUNT</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.cardDeleteBtn} onPress={handleSignOutActive}>
                <Text style={styles.cardDeleteBtnText}>SIGN OUT</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <Text style={styles.securitySectionSubtitle}>Not signed in.</Text>
        )}
      </View>

      <View style={styles.securitySectionCard}>
        <Text style={styles.securitySectionTitle}>APP LOCK</Text>
        <TouchableOpacity style={styles.biometricSwitchButton} onPress={handleToggleBiometrics}>
          <View style={styles.switchInfo}>
            <Text style={styles.switchTitle}>
              {requireBiometrics ? "Lock app on open" : "Open without lock"}
            </Text>
            <Text style={styles.switchDesc}>
              {requireBiometrics
                ? "Ask for fingerprint or PIN when opening the app."
                : "The app opens straight to your codes."}
            </Text>
          </View>
          <View style={[styles.switchPill, requireBiometrics && styles.switchPillActive]}>
            <Text style={[styles.switchPillText, requireBiometrics && styles.switchPillTextActive]}>
              {requireBiometrics ? "ENABLED" : "OFF"}
            </Text>
          </View>
        </TouchableOpacity>

        <View style={styles.policyDivider} />

        <View style={styles.pinConfigRow}>
          <View style={styles.switchInfo}>
            <Text style={styles.switchTitle}>PIN</Text>
            <Text style={styles.switchDesc}>
              {masterPin
                ? "Used to unlock the app when fingerprint is not available."
                : "Set a PIN to unlock the app."}
            </Text>
          </View>
          <TouchableOpacity style={styles.pinChangeButton} onPress={handleStartPinChange}>
            <Text style={styles.pinChangeButtonText}>
              {masterPin ? "CHANGE PIN" : "SET PIN"}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.securitySectionCard}>
        <Text style={styles.securitySectionTitle}>PREFERENCES</Text>
        <View style={styles.pinConfigRow}>
          <View style={styles.switchInfo}>
            <Text style={styles.switchTitle}>Theme</Text>
            <Text style={styles.switchDesc}>{themeMode === "dark" ? "Dark mode is on." : "Light mode is on."}</Text>
          </View>
          <TouchableOpacity style={styles.pinChangeButton} onPress={handleToggleTheme}>
            <Text style={styles.pinChangeButtonText}>{themeMode === "dark" ? "LIGHT" : "DARK"}</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.policyDivider} />

        <View style={styles.pinConfigRow}>
          <View style={styles.switchInfo}>
            <Text style={styles.switchTitle}>Notifications</Text>
            <Text style={styles.switchDesc}>
              {notificationPermissionGranted
                ? "Sign-in requests will ring and vibrate."
                : "Tap TEST ALERT to allow notifications."}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.pinChangeButton}
            onPress={async () => {
              try {
                const perm = await Notifications.getPermissionsAsync();
                let allowed = perm.status === "granted";
                if (!allowed) {
                  const req = await Notifications.requestPermissionsAsync();
                  allowed = req.status === "granted";
                }
                setNotificationPermissionGranted(allowed);
                if (!allowed) {
                  Alert.alert("Permission Required", "Please allow notifications in device settings to hear MFA challenge alerts.");
                  return;
                }
                Vibration.vibrate([0, 250, 150, 250]);
                await Notifications.scheduleNotificationAsync({
                  content: {
                    title: "Sentinel Alert Sound Test",
                    body: "Notifications and sound are active on mfa-alerts.",
                    sound: "default",
                  },
                  trigger: Platform.OS === "android" ? { channelId: "mfa-alerts" } : null,
                });
              } catch {
                Alert.alert("Notification Test", "Unable to trigger test notification on this device.");
              }
            }}
          >
            <Text style={styles.pinChangeButtonText}>TEST ALERT</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.securitySectionCard}>
        <TouchableOpacity style={styles.auditHeaderRow} onPress={() => setShowDeviceDetails((prev) => !prev)}>
          <Text style={styles.securitySectionTitle}>DEVICE DETAILS</Text>
          <Text style={styles.pinChangeButtonText}>{showDeviceDetails ? "HIDE" : "SHOW"}</Text>
        </TouchableOpacity>
        {showDeviceDetails && (
          <>
          <View style={styles.securityDetailRow}>
            <Text style={styles.securityDetailLabel}>Key storage</Text>
            <Text style={[styles.securityDetailValue, { color: isHardwareVault ? "#54f4fc" : "#94a3b8" }]}>
              {isHardwareVault ? "SECURE HARDWARE" : "APP STORAGE"}
            </Text>
          </View>

          <View style={styles.securityDetailRow}>
            <Text style={styles.securityDetailLabel}>Biometric Sensor</Text>
            <Text style={[styles.securityDetailValue, { color: hasBiometricHardware ? "#10b981" : "#94a3b8" }]}>
              {hasBiometricHardware ? `${biometricTypeLabel} DETECTED` : "NOT AVAILABLE"}
            </Text>
          </View>

          <View style={styles.securityDetailRow}>
            <Text style={styles.securityDetailLabel}>Biometric Enrollment</Text>
            <Text style={[styles.securityDetailValue, { color: biometricEnrolled ? "#10b981" : "#f59e0b" }]}>
              {biometricEnrolled ? "ENROLLED ON OS" : "NOT ENROLLED"}
            </Text>
          </View>

          <View style={styles.securityDetailRow}>
            <Text style={styles.securityDetailLabel}>Push notifications</Text>
            <Text style={[styles.securityDetailValue, { color: pushToken ? "#54f4fc" : "#94a3b8" }]}>
              {pushToken ? "ON" : "OFF"}
            </Text>
          </View>

          <View style={styles.securityDetailRow}>
            <Text style={styles.securityDetailLabel}>PIN</Text>
            <Text style={[styles.securityDetailValue, { color: masterPin ? "#10b981" : "#f59e0b" }]}>
              {masterPin ? "SET" : "NOT SET"}
            </Text>
          </View>

          <View style={styles.securityDetailRow}>
            <Text style={styles.securityDetailLabel}>Device ID</Text>
            <Text style={[styles.securityDetailValue, { color: "#54f4fc" }]} numberOfLines={1}>
              {deviceLabel} ({deviceUuid ? deviceUuid.slice(0, 12) : "INIT"})
            </Text>
          </View>
          </>
        )}
      </View>

      <View style={styles.securitySectionCard}>
        <TouchableOpacity style={styles.resourceButton} onPress={() => openPortalUrl(PORTAL_URL)}>
          <Text style={styles.resourceButtonText}>OPEN WEB PORTAL</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );

  // Full-Screen Security Lock Gate (only after an account is signed in)
  if (!isVaultUnlocked && activeSessionUser) {
    if (isPinSetupMode || (!masterPin && (!hasBiometricHardware || !biometricEnrolled))) {
      return (
        <View style={styles.outerRoot}>
          <SafeAreaView style={styles.lockGateContainer}>
            <View style={styles.lockGateCenter}>
              <Image
                source={require("../../assets/images/icon.png")}
                style={styles.lockGateLogo}
                resizeMode="contain"
              />
              <View style={styles.setupBadge}>
                <View style={styles.setupDot} />
                <Text style={styles.setupBadgeText}>MANDATORY SECURITY ENROLLMENT</Text>
              </View>
              <Text style={styles.lockTitle}>Set a PIN</Text>
              <Text style={styles.lockSubtitle}>
                Pick a 4 to 8 digit PIN. You will use it to unlock the app.
              </Text>
              {activeSessionUser && (
                <View
                  style={{
                    width: "100%",
                    borderWidth: 1,
                    borderColor: themeColors.borderSubtle,
                    backgroundColor: themeColors.bgElevated,
                    borderRadius: 8,
                    paddingVertical: 10,
                    paddingHorizontal: 12,
                    marginBottom: 16,
                    alignItems: "center",
                  }}
                >
                  <Text style={{ color: themeColors.textMuted, fontSize: 10, fontWeight: "700", letterSpacing: 0.8 }}>
                    SIGNED IN AS
                  </Text>
                  <Text style={{ color: themeColors.textPrimary, fontSize: 14, fontWeight: "700", marginTop: 2 }} numberOfLines={1}>
                    {activeSessionUser.fullName || activeSessionUser.email}
                  </Text>
                  {activeSessionUser.fullName ? (
                    <Text style={{ color: themeColors.textMuted, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                      {activeSessionUser.email}
                    </Text>
                  ) : null}
                </View>
              )}

              {pinErrorMessage && (
                <View style={styles.pinErrorBanner}>
                  <Text style={styles.pinErrorBannerText}>{pinErrorMessage}</Text>
                </View>
              )}

              <View style={{ width: "100%", position: "relative", marginBottom: 10 }}>
                <TextInput
                  style={[styles.pinInputField, { marginBottom: 0, paddingRight: 58 }]}
                  placeholder="Create Security PIN (4-8 digits)"
                  placeholderTextColor="#64748b"
                  value={setupPin}
                  onChangeText={(t) => {
                    setSetupPin(t.replace(/\D/g, "").slice(0, 8));
                    setPinErrorMessage(null);
                  }}
                  keyboardType="number-pad"
                  secureTextEntry={!showSetupPin}
                  autoComplete="off"
                  autoCorrect={false}
                  textContentType="none"
                  maxLength={8}
                />
                <TouchableOpacity
                  onPress={() => setShowSetupPin((prev) => !prev)}
                  style={{ position: "absolute", right: 12, top: 0, bottom: 0, justifyContent: "center" }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={{ color: themeColors.accent, fontSize: 11, fontWeight: "700" }}>
                    {showSetupPin ? "HIDE" : "SHOW"}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={{ width: "100%", position: "relative", marginBottom: 10 }}>
                <TextInput
                  style={[styles.pinInputField, { marginBottom: 0, paddingRight: 58 }]}
                  placeholder="Confirm Security PIN"
                  placeholderTextColor="#64748b"
                  value={setupPinConfirm}
                  onChangeText={(t) => {
                    setSetupPinConfirm(t.replace(/\D/g, "").slice(0, 8));
                    setPinErrorMessage(null);
                  }}
                  keyboardType="number-pad"
                  secureTextEntry={!showSetupPinConfirm}
                  autoComplete="off"
                  autoCorrect={false}
                  textContentType="none"
                  maxLength={8}
                />
                <TouchableOpacity
                  onPress={() => setShowSetupPinConfirm((prev) => !prev)}
                  style={{ position: "absolute", right: 12, top: 0, bottom: 0, justifyContent: "center" }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Text style={{ color: themeColors.accent, fontSize: 11, fontWeight: "700" }}>
                    {showSetupPinConfirm ? "HIDE" : "SHOW"}
                  </Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity style={styles.primaryUnlockButton} onPress={handleSaveMasterPin}>
                <Text style={styles.primaryUnlockButtonText}>SAVE PIN & UNLOCK APP</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.portalHelperButton}
                onPress={() => openPortalUrl(PORTAL_URL)}
              >
                <Text style={styles.portalHelperButtonText}>OPEN SENTINEL WEB PORTAL</Text>
              </TouchableOpacity>

              <Text style={{ color: themeColors.textMuted, fontSize: 11, marginTop: 14, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}>
                v{APP_VERSION}
              </Text>
            </View>
          </SafeAreaView>
        </View>
      );
    }

    return (
      <View style={styles.outerRoot}>
        <SafeAreaView style={styles.lockGateContainer}>
          <View style={styles.lockGateCenter}>
            <Image
              source={require("../../assets/images/icon.png")}
              style={styles.lockGateLogo}
              resizeMode="contain"
            />
            <View style={styles.lockBadge}>
              <View style={styles.lockDot} />
              <Text style={styles.lockBadgeText}>SECURE DEVICE LOCK</Text>
            </View>
            <Text style={styles.lockTitle}>Sentinel Authenticator</Text>
            <Text style={styles.lockSubtitle}>Unlock to see your codes.</Text>
            {activeSessionUser && (
              <View
                style={{
                  width: "100%",
                  borderWidth: 1,
                  borderColor: themeColors.borderSubtle,
                  backgroundColor: themeColors.bgElevated,
                  borderRadius: 8,
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  marginBottom: 16,
                  alignItems: "center",
                }}
              >
                <Text style={{ color: themeColors.textMuted, fontSize: 10, fontWeight: "700", letterSpacing: 0.8 }}>
                  SIGNED IN AS
                </Text>
                <Text style={{ color: themeColors.textPrimary, fontSize: 14, fontWeight: "700", marginTop: 2 }} numberOfLines={1}>
                  {activeSessionUser.fullName || activeSessionUser.email}
                </Text>
                {activeSessionUser.fullName ? (
                  <Text style={{ color: themeColors.textMuted, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                    {activeSessionUser.email}
                  </Text>
                ) : null}
              </View>
            )}

            {pendingChallenge && (
              <View style={styles.lockChallengeNotice}>
                <Text style={styles.lockChallengeNoticeText}>
                  INCOMING SIGN-IN REQUEST FOR {pendingChallenge.email.toUpperCase()} — UNLOCK VAULT TO RESPOND
                </Text>
              </View>
            )}

            {hasBiometricHardware && biometricEnrolled && (
              <TouchableOpacity style={styles.primaryUnlockButton} onPress={handleUnlockApp}>
                <Text style={styles.primaryUnlockButtonText}>
                  UNLOCK WITH {biometricTypeLabel}
                </Text>
              </TouchableOpacity>
            )}

            {hasBiometricHardware && biometricEnrolled && masterPin && (
              <Text style={styles.orDividerText}>— OR ENTER MASTER PIN —</Text>
            )}

            {masterPin && (
              <View style={styles.pinUnlockGroup}>
                <View style={{ width: "100%", position: "relative", marginBottom: 10 }}>
                  <TextInput
                    style={[styles.pinInputField, { marginBottom: 0, paddingRight: 58 }]}
                    placeholder="Enter Master Security PIN"
                    placeholderTextColor="#64748b"
                    value={enteredPin}
                    onChangeText={(t) => {
                      setEnteredPin(t.replace(/\D/g, "").slice(0, 8));
                      setPinErrorMessage(null);
                    }}
                    keyboardType="number-pad"
                    secureTextEntry={!showEnteredPin}
                    autoComplete="off"
                    autoCorrect={false}
                    textContentType="none"
                    maxLength={8}
                    onSubmitEditing={handleUnlockWithPin}
                  />
                  <TouchableOpacity
                    onPress={() => setShowEnteredPin((prev) => !prev)}
                    style={{ position: "absolute", right: 12, top: 0, bottom: 0, justifyContent: "center" }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Text style={{ color: themeColors.accent, fontSize: 11, fontWeight: "700" }}>
                      {showEnteredPin ? "HIDE" : "SHOW"}
                    </Text>
                  </TouchableOpacity>
                </View>

                {pinErrorMessage && (
                  <View style={styles.pinErrorBanner}>
                    <Text style={styles.pinErrorBannerText}>{pinErrorMessage}</Text>
                  </View>
                )}

                <TouchableOpacity style={styles.primaryUnlockButton} onPress={handleUnlockWithPin}>
                  <Text style={styles.primaryUnlockButtonText}>UNLOCK WITH PIN</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.portalHelperButton, { marginTop: 8 }]}
                  onPress={async () => {
                    await clearMasterPin().catch(() => {});
                    setMasterPin(null);
                    setPinLockoutUntil(0);
                    setEnteredPin("");
                    setPinErrorMessage(null);
                    setIsPinSetupMode(true);
                    setIsVaultUnlocked(false);
                    await handleSignOutActive();
                  }}
                >
                  <Text style={styles.portalHelperButtonText}>RESET PIN &amp; SIGN IN AGAIN</Text>
                </TouchableOpacity>
              </View>
            )}

            <TouchableOpacity
              style={styles.portalHelperButton}
              onPress={() => openPortalUrl(PORTAL_URL)}
            >
              <Text style={styles.portalHelperButtonText}>OPEN SENTINEL WEB PORTAL</Text>
            </TouchableOpacity>

            <Text style={{ color: themeColors.textMuted, fontSize: 11, marginTop: 14, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}>
              v{APP_VERSION}
            </Text>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <View style={styles.outerRoot}>
      <SafeAreaView style={styles.container}>
      {/* Top Header Bar */}
      <View style={styles.headerContainer}>
        <View style={styles.headerRow}>
          <Image
            source={require("../../assets/images/icon.png")}
            style={styles.logoImage}
            resizeMode="contain"
          />
          <View style={styles.headerTextGroup}>
            <View style={styles.brandBadgeRow}>
              <View style={styles.statusDot} />
              <Text style={styles.brandBadge}>SENTINEL SECURITY</Text>
            </View>
            <Text style={styles.headerTitle}>Authenticator</Text>
          </View>

          {((requireBiometrics && hasBiometricHardware) || Boolean(masterPin)) && (
            <TouchableOpacity style={styles.quickLockIconBtn} onPress={handleLockApp}>
              <Text style={styles.quickLockIconText}>LOCK</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Web: direct tab switch. Native: swipeable pager */}
      {Platform.OS === "web" ? (
        <View style={styles.webTabContainer}>
          {activeTab === "DEVICES" && renderDevicesTab()}
          {activeTab === "KEYS" && renderSecretKeyTab()}
          {activeTab === "PROFILE" && renderProfileTab()}
        </View>
      ) : (
        <ScrollView
          ref={pagerRef}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={handleScrollEnd}
          onLayout={() =>
            pagerRef.current?.scrollTo({ x: TAB_ORDER.indexOf(activeTab) * pageWidth, animated: false })
          }
          style={styles.pagerContainer}
        >
          <View style={[styles.pageItem, { width: pageWidth }]}>
            {renderDevicesTab()}
          </View>
          <View style={[styles.pageItem, { width: pageWidth }]}>
            {renderSecretKeyTab()}
          </View>
          <View style={[styles.pageItem, { width: pageWidth }]}>
            {renderProfileTab()}
          </View>
        </ScrollView>
      )}

      {/* Bottom nav */}
      <View style={styles.bottomDockContainer}>
        <View style={styles.bottomDock}>
          <TouchableOpacity
            style={[styles.dockTab, activeTab === "DEVICES" && styles.dockTabActive]}
            onPress={() => handleSelectTab("DEVICES")}
          >
            <Text style={[styles.dockTabText, activeTab === "DEVICES" && styles.dockTabTextActive]}>
              DEVICES
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.dockTab, activeTab === "KEYS" && styles.dockTabActive]}
            onPress={() => handleSelectTab("KEYS")}
          >
            <Text style={[styles.dockTabText, activeTab === "KEYS" && styles.dockTabTextActive]}>
              SECRET KEY
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.dockTab, activeTab === "PROFILE" && styles.dockTabActive]}
            onPress={() => handleSelectTab("PROFILE")}
          >
            <Text style={[styles.dockTabText, activeTab === "PROFILE" && styles.dockTabTextActive]}>
              PROFILE
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* In-App Push Authorization Modal (Gate-aware: waits for vault unlock; Back minimizes instead of denying) */}
      {isVaultUnlocked && pendingChallenge !== null && !isChallengeMinimized && (
        <Modal
          visible={true}
          animationType="fade"
          transparent={true}
          onRequestClose={() => setIsChallengeMinimized(true)}
        >
          <View style={styles.pushModalOverlay}>
            <View style={styles.pushModalCard}>
              <View style={styles.pushHeaderRow}>
                <View style={styles.pushStatusDot} />
                <Text style={styles.pushModalTitle}>{mobileConfig.pushPromptTitle}</Text>
              </View>

              <View style={styles.pushDetailsBox}>
                <View style={styles.pushIdentityStatusRow}>
                  <Text style={styles.pushOriginLabel}>APPLICATION</Text>
                  {accounts.some(
                    (a) =>
                      a.name &&
                      pendingChallenge.email &&
                      a.name.trim().toLowerCase() === pendingChallenge.email.trim().toLowerCase()
                  ) ? (
                    <View style={styles.verifiedIdentityBadge}>
                      <View style={styles.verifiedIdentityDot} />
                      <Text style={styles.verifiedIdentityText}>ENROLLED VAULT IDENTITY</Text>
                    </View>
                  ) : (
                    <View style={styles.crossAccountWarningBadge}>
                      <View style={styles.crossAccountWarningDot} />
                      <Text style={styles.crossAccountWarningText}>UNENROLLED ACCOUNT</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.pushOriginValue}>{pendingChallenge.clientOrigin}</Text>

                <Text style={styles.pushEmailLabel}>ACCOUNT IDENTITY</Text>
                <Text style={styles.pushEmailValue}>{pendingChallenge.email}</Text>

                {!accounts.some(
                  (a) =>
                    a.name &&
                    pendingChallenge.email &&
                    a.name.trim().toLowerCase() === pendingChallenge.email.trim().toLowerCase()
                ) && (
                  <Text style={styles.crossAccountNotice}>
                    Notice: This request is for an account not stored in this device vault. Confirm identity before approving.
                  </Text>
                )}
              </View>

              {(pendingChallenge.approvalMode || mobileConfig.pushApprovalMode) === "NUMBER_MATCH" && pendingChallenge.matchCode ? (
                <>
                  <Text style={styles.pushPromptText}>
                    Select the number displayed on your browser screen to approve access (biometrics required):
                  </Text>
                  <View style={styles.numberOptionsRow}>
                    {buildNumberMatchOptions(pendingChallenge.matchCode).map((opt) => (
                      <TouchableOpacity
                        key={opt}
                        disabled={respondingChallenge}
                        style={styles.numberOptionButton}
                        onPress={() => handleRespondChallenge("APPROVE", opt)}
                      >
                        <Text style={styles.numberOptionText}>{respondingChallenge ? "..." : opt}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TouchableOpacity
                    disabled={respondingChallenge}
                    style={[
                      styles.numberOptionButton,
                      { width: "100%", marginTop: 10, backgroundColor: "rgba(244, 63, 94, 0.16)", borderColor: "#f43f5e" },
                    ]}
                    onPress={() => handleRespondChallenge("DENY")}
                  >
                    <Text style={[styles.numberOptionText, { fontSize: 15, color: "#fb7185" }]}>
                      {respondingChallenge ? "..." : mobileConfig.pushDenyLabel}
                    </Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <Text style={styles.pushPromptText}>
                    {mobileConfig.pushPromptSubtitle}
                  </Text>

                  <View style={styles.numberOptionsRow}>
                    <TouchableOpacity
                      disabled={respondingChallenge}
                      style={[styles.numberOptionButton, { flex: 1, backgroundColor: "rgba(16, 185, 129, 0.16)", borderColor: "#10b981" }]}
                      onPress={() => handleRespondChallenge("APPROVE", "YES")}
                    >
                      <Text style={[styles.numberOptionText, { fontSize: 15, color: "#34d399" }]}>
                        {respondingChallenge ? "..." : mobileConfig.pushApproveLabel}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      disabled={respondingChallenge}
                      style={[styles.numberOptionButton, { flex: 1, backgroundColor: "rgba(244, 63, 94, 0.16)", borderColor: "#f43f5e" }]}
                      onPress={() => handleRespondChallenge("DENY")}
                    >
                      <Text style={[styles.numberOptionText, { fontSize: 15, color: "#fb7185" }]}>
                        {respondingChallenge ? "..." : mobileConfig.pushDenyLabel}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}
            </View>
          </View>
        </Modal>
      )}

      {/* Account Deletion Confirmation Modal */}
      {accountToDelete !== null && (
        <Modal
          visible={true}
          animationType="fade"
          transparent={true}
          onRequestClose={() => setAccountToDelete(null)}
        >
          <View style={styles.deleteModalOverlay}>
            <View style={styles.deleteModalCard}>
              <View style={styles.deleteHeaderRow}>
                <View style={styles.deleteWarningDot} />
                <Text style={styles.deleteModalTitle}>REMOVE 2FA PASSCODE</Text>
              </View>

              <View style={styles.deleteDetailsBox}>
                <Text style={styles.deleteIdentityLabel}>ACCOUNT IDENTITY</Text>
                <Text style={styles.deleteIdentityValue}>{accountToDelete.name}</Text>
                {accountToDelete.issuer ? (
                  <>
                    <Text style={styles.deleteIssuerLabel}>ISSUER / SYSTEM</Text>
                    <Text style={styles.deleteIssuerValue}>{accountToDelete.issuer}</Text>
                  </>
                ) : null}
                {accountToDelete.secret ? (
                  <Text style={styles.deleteKeyHintText}>
                    KEY: {accountToDelete.secret.slice(0, 4)}••••••••{accountToDelete.secret.slice(-4)}
                  </Text>
                ) : null}
              </View>

              <Text style={styles.deleteWarningNotice}>
                Are you sure you want to unbind this device from {accountToDelete.name}? This removes the TOTP secret from this phone and revokes this device's push binding on Sentinel. Your account MFA remains active via other paired devices, TOTP, or emergency recovery codes.
              </Text>

              <View style={styles.deleteModalActionsRow}>
                <TouchableOpacity
                  style={styles.deleteModalCancelBtn}
                  onPress={() => setAccountToDelete(null)}
                  activeOpacity={0.8}
                >
                  <Text style={styles.deleteModalCancelText}>CANCEL</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.deleteModalConfirmBtn}
                  onPress={() => executeDeleteAccount(accountToDelete)}
                  activeOpacity={0.8}
                >
                  <Text style={styles.deleteModalConfirmText}>UNBIND DEVICE</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      )}

      {/* Server-Synced Per-Account Security Activity Modal */}
      {activityAccount !== null && (
        <Modal
          visible={true}
          animationType="slide"
          transparent={true}
          onRequestClose={() => setActivityAccount(null)}
        >
          <View style={styles.deleteModalOverlay}>
            <View style={styles.activityModalCard}>
              <View style={styles.auditHeaderRow}>
                <Text style={styles.securitySectionTitle}>ACCOUNT SECURITY ACTIVITY</Text>
                <TouchableOpacity onPress={() => setActivityAccount(null)}>
                  <Text style={styles.scannerCloseButtonText}>CLOSE</Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.activityAccountLabel}>{activityAccount.name}</Text>

              {loadingActivity ? (
                <Text style={styles.emptyAuditText}>Syncing server audit trail...</Text>
              ) : activityError ? (
                <View style={styles.validationErrorBox}>
                  <Text style={styles.validationErrorText}>{activityError}</Text>
                </View>
              ) : serverActivityLogs.length === 0 ? (
                <Text style={styles.emptyAuditText}>No server activity recorded for this account.</Text>
              ) : (
                <>
                  <View style={styles.activitySearchRow}>
                    <TextInput
                      style={styles.activitySearchInput}
                      placeholder="Filter account activity..."
                      placeholderTextColor={themeColors.textMuted}
                      value={modalActivityQuery}
                      onChangeText={(text) => {
                        setModalActivityQuery(text);
                        setModalActivityPage(1);
                      }}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                    {modalActivityQuery.length > 0 && (
                      <TouchableOpacity
                        style={styles.activityClearBtn}
                        onPress={() => {
                          setModalActivityQuery("");
                          setModalActivityPage(1);
                        }}
                      >
                        <Text style={styles.activityClearBtnText}>CLEAR</Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {modalPagination.pageItems.length === 0 ? (
                    <Text style={styles.emptyAuditText}>No matching activity found.</Text>
                  ) : (
                    <ScrollView style={styles.activityScrollList} showsVerticalScrollIndicator={false}>
                      {modalPagination.pageItems.map((item) => (
                        <View key={item.id} style={styles.auditItem}>
                          <View style={styles.auditTopRow}>
                            <View style={styles.auditTypeBadge}>
                              <Text style={styles.auditTypeBadgeText}>
                                {item.actionType.replace(/_/g, " ")}
                              </Text>
                            </View>
                            <Text style={styles.auditTimeText}>{item.createdAt}</Text>
                          </View>
                          <Text style={styles.auditItemDetails}>{item.details}</Text>
                          {item.targetResource ? (
                            <Text style={styles.auditItemOrigin}>TARGET: {item.targetResource}</Text>
                          ) : null}
                          {item.ipAddress ? (
                            <Text style={styles.auditItemAccount}>IP: {item.ipAddress}</Text>
                          ) : null}
                        </View>
                      ))}
                    </ScrollView>
                  )}

                  {modalPagination.totalItems > ACTIVITY_PAGE_SIZE && (
                    <View style={styles.paginationRow}>
                      <TouchableOpacity
                        style={[
                          styles.paginationBtn,
                          modalPagination.safePage <= 1 && styles.paginationBtnDisabled,
                        ]}
                        disabled={modalPagination.safePage <= 1}
                        onPress={() => setModalActivityPage((p) => Math.max(1, p - 1))}
                      >
                        <Text style={styles.paginationBtnText}>PREV</Text>
                      </TouchableOpacity>
                      <Text style={styles.paginationInfoText}>
                        Page {modalPagination.safePage} of {modalPagination.totalPages} ({modalPagination.totalItems})
                      </Text>
                      <TouchableOpacity
                        style={[
                          styles.paginationBtn,
                          modalPagination.safePage >= modalPagination.totalPages &&
                            styles.paginationBtnDisabled,
                        ]}
                        disabled={modalPagination.safePage >= modalPagination.totalPages}
                        onPress={() =>
                          setModalActivityPage((p) => Math.min(modalPagination.totalPages, p + 1))
                        }
                      >
                        <Text style={styles.paginationBtnText}>NEXT</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </>
              )}
            </View>
          </View>
        </Modal>
      )}

      {/* Account Switcher & Easy Add Account Modal */}
      {showAccountSwitcherModal && (
        <Modal
          visible={true}
          animationType="fade"
          transparent={true}
          onRequestClose={() => setShowAccountSwitcherModal(false)}
        >
          <View style={styles.pushModalOverlay}>
            <View style={styles.pushModalCard}>
              <View style={styles.pushHeaderRow}>
                <View style={styles.pushStatusDot} />
                <Text style={styles.pushModalTitle}>ACCOUNT SWITCHER</Text>
              </View>
              <Text style={styles.pushPromptText}>
                Switch active Sentinel account or sign in another account on this device.
              </Text>

              <ScrollView style={{ maxHeight: 240, marginBottom: 14 }}>
                {signedInAccounts.map((acc) => {
                  const isActive = activeSessionUser?.email.toLowerCase() === acc.email.toLowerCase();
                  return (
                    <TouchableOpacity
                      key={acc.email}
                      onPress={() => handleSwitchAccount(acc.email)}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: isActive ? themeColors.accent : themeColors.borderSubtle,
                        backgroundColor: isActive ? themeColors.accentSoft : themeColors.bgElevated,
                        marginBottom: 8,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={{ color: themeColors.textPrimary, fontWeight: "700", fontSize: 13 }}>
                          {acc.fullName || acc.email}
                        </Text>
                        <Text style={{ color: themeColors.textMuted, fontSize: 11 }}>{acc.email}</Text>
                      </View>
                      <Text style={{ color: isActive ? themeColors.accent : themeColors.textMuted, fontSize: 10, fontWeight: "800" }}>
                        {isActive ? "ACTIVE" : "SWITCH"}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <TouchableOpacity
                style={[styles.primaryUnlockButton, { marginBottom: 8 }]}
                onPress={() => {
                  setShowAccountSwitcherModal(false);
                  setLoginError(null);
                  setShowAccountLoginModal(true);
                }}
              >
                <Text style={styles.primaryUnlockButtonText}>+ ADD ACCOUNT</Text>
              </TouchableOpacity>

              {activeSessionUser && (
                <TouchableOpacity
                  style={[styles.denyButton, { marginBottom: 8 }]}
                  onPress={handleSignOutActive}
                >
                  <Text style={styles.denyButtonText}>SIGN OUT ({activeSessionUser.email})</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity
                style={styles.portalHelperButton}
                onPress={() => setShowAccountSwitcherModal(false)}
              >
                <Text style={styles.portalHelperButtonText}>CLOSE</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      )}

      {/* Per-Account Mobile Sign-In Gate / Easy Add Account Modal */}
      {isStartupComplete && (!activeSessionUser || showAccountLoginModal) && (
        <Modal
          visible={true}
          animationType="fade"
          transparent={true}
          onRequestClose={() => {
            if (activeSessionUser) setShowAccountLoginModal(false);
          }}
        >
          <View style={styles.pushModalOverlay}>
            <KeyboardAvoidingView
              behavior={Platform.OS === "ios" ? "padding" : "height"}
              style={{ flex: 1, width: "100%" }}
            >
              <ScrollView
                contentContainerStyle={{
                  flexGrow: 1,
                  justifyContent: "center",
                  alignItems: "center",
                  paddingVertical: 16,
                }}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <View style={styles.pushModalCard}>
                  <View style={styles.pushHeaderRow}>
                    <View style={styles.pushStatusDot} />
                    <Text style={styles.pushModalTitle}>
                      {loginOtpStep
                        ? "EMAIL OTP VERIFICATION"
                        : activeSessionUser
                        ? "ADD SENTINEL ACCOUNT"
                        : "SIGN IN TO SENTINEL"}
                    </Text>
                  </View>
                  <Text style={styles.pushPromptText}>
                    {loginOtpStep
                      ? loginOtpInfo || `Enter the 6-digit verification code sent to ${loginEmail.trim().toLowerCase()}.`
                      : "Sign in with your Sentinel Web account. New users must register on the Web Portal first."}
                  </Text>

                  {loginError && (
                    <View style={styles.pinErrorBanner}>
                      <Text style={styles.pinErrorBannerText}>{loginError}</Text>
                    </View>
                  )}

                  {loginOtpStep ? (
                    <>
                      <TextInput
                        style={[styles.pinInputField, { marginBottom: 12, textAlign: "center", letterSpacing: 6 }]}
                        placeholder="000000"
                        placeholderTextColor={themeColors.textMuted}
                        keyboardType="number-pad"
                        maxLength={6}
                        value={loginOtpCode}
                        onChangeText={setLoginOtpCode}
                      />

                      <TouchableOpacity
                        disabled={loginLoading}
                        style={[styles.primaryUnlockButton, { marginBottom: 8 }]}
                        onPress={handleVerifyMobileOtp}
                      >
                        <Text style={styles.primaryUnlockButtonText}>
                          {loginLoading ? "VERIFYING..." : "VERIFY & SIGN IN"}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        disabled={loginOtpResending}
                        style={[styles.portalHelperButton, { marginBottom: 8 }]}
                        onPress={handleResendMobileOtp}
                      >
                        <Text style={styles.portalHelperButtonText}>
                          {loginOtpResending ? "SENDING CODE..." : "RESEND CODE"}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={styles.portalHelperButton}
                        onPress={() => {
                          setLoginOtpStep(false);
                          setLoginOtpCode("");
                          setLoginOtpInfo(null);
                          setLoginError(null);
                        }}
                      >
                        <Text style={styles.portalHelperButtonText}>BACK TO SIGN IN</Text>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <>
                      <TextInput
                        style={[styles.pinInputField, { marginBottom: 10, textAlign: "left", letterSpacing: 0 }]}
                        placeholder="Email address"
                        placeholderTextColor={themeColors.textMuted}
                        autoCapitalize="none"
                        keyboardType="email-address"
                        value={loginEmail}
                        onChangeText={setLoginEmail}
                      />

                      <View style={{ width: "100%", position: "relative", marginBottom: 12 }}>
                        <TextInput
                          style={[styles.pinInputField, { marginBottom: 0, paddingRight: 58, textAlign: "left", letterSpacing: 0 }]}
                          placeholder="Password"
                          placeholderTextColor={themeColors.textMuted}
                          secureTextEntry={!showLoginPassword}
                          value={loginPassword}
                          onChangeText={setLoginPassword}
                        />
                        <TouchableOpacity
                          onPress={() => setShowLoginPassword((prev) => !prev)}
                          style={{ position: "absolute", right: 12, top: 0, bottom: 0, justifyContent: "center" }}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <Text style={{ color: themeColors.accent, fontSize: 11, fontWeight: "700" }}>
                            {showLoginPassword ? "HIDE" : "SHOW"}
                          </Text>
                        </TouchableOpacity>
                      </View>

                      {/* Preset 5-Challenge Image-Selection Captcha */}
                      <ImageCaptcha
                        verified={mobileCaptchaVerified}
                        onVerifyChange={(next) => {
                          setMobileCaptchaVerified(next);
                          if (next) setLoginError(null);
                        }}
                        challengeIndex={captchaIndex}
                        onCycleChallenge={() =>
                          setCaptchaIndex((prev) => (prev + 1) % IMAGE_CAPTCHA_POOL_LENGTH)
                        }
                        themeColors={themeColors}
                      />

                      <TouchableOpacity
                        disabled={loginLoading}
                        style={[styles.primaryUnlockButton, { marginBottom: 8 }]}
                        onPress={handleMobileSignIn}
                      >
                        <Text style={styles.primaryUnlockButtonText}>
                          {loginLoading ? "SIGNING IN..." : "SIGN IN"}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[styles.portalHelperButton, { marginBottom: 8 }]}
                        onPress={() => Linking.openURL(`${WEB_PORTAL_URL}/register`)}
                      >
                        <Text style={styles.portalHelperButtonText}>REGISTER ON WEB PORTAL</Text>
                      </TouchableOpacity>

                      {activeSessionUser && (
                        <TouchableOpacity
                          style={styles.portalHelperButton}
                          onPress={() => setShowAccountLoginModal(false)}
                        >
                          <Text style={styles.portalHelperButtonText}>CANCEL</Text>
                        </TouchableOpacity>
                      )}
                    </>
                  )}
                </View>
              </ScrollView>
            </KeyboardAvoidingView>
          </View>
        </Modal>
      )}
      <Text style={{ color: themeColors.textMuted, fontSize: 11, textAlign: "center", paddingVertical: 6, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}>
        v{APP_VERSION}
      </Text>
    </SafeAreaView>
  </View>
  );
}

const createStyles = (colors: ThemeColors) => StyleSheet.create({
  outerRoot: {
    flex: 1,
    backgroundColor: colors.bgPage,
    alignItems: "center",
    width: "100%",
  },
  bottomDockContainer: {
    position: "absolute",
    bottom: 16,
    left: 16,
    right: 16,
    alignItems: "center",
  },
  bottomDock: {
    flexDirection: "row",
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 30,
    padding: 4,
    width: "100%",
    maxWidth: 420,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: colors.mode === "dark" ? 0.45 : 0.14,
    shadowRadius: 10,
    elevation: 8,
  },
  dockTab: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  dockTabActive: {
    backgroundColor: colors.accent,
  },
  dockTabText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 0.6,
  },
  dockTabTextActive: {
    color: colors.accentFg,
    fontWeight: "800",
  },
  listContentWithDock: {
    paddingBottom: 90,
  },
  scrollPaddingWithDock: {
    paddingBottom: 90,
  },
  accountCardCopied: {
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
  },
  copyPill: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
  },
  copyPillActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  copyPillText: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.accent,
    letterSpacing: 0.6,
  },
  copyPillTextActive: {
    color: colors.accentFg,
    fontWeight: "800",
  },
  cardProgressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
    marginBottom: 6,
  },
  cardProgressTrack: {
    flex: 1,
    height: 3,
    backgroundColor: colors.borderSubtle,
    borderRadius: 1.5,
    overflow: "hidden",
  },
  cardProgressBar: {
    height: "100%",
    backgroundColor: colors.accent,
    borderRadius: 1.5,
  },
  cardSecondsText: {
    fontSize: 9.5,
    fontFamily: "monospace",
    fontWeight: "700",
    color: colors.textMuted,
    width: 24,
    textAlign: "right",
  },
  cardUtilityRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: colors.bgElevated,
  },
  cardDeleteBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  cardDeleteBtnText: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.danger,
    letterSpacing: 0.5,
  },
  lockGateContainer: {
    flex: 1,
    width: "100%",
    maxWidth: 480,
    backgroundColor: colors.bgPage,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  lockGateCenter: {
    alignItems: "center",
    maxWidth: 380,
    width: "100%",
  },
  lockGateLogo: {
    width: 68,
    height: 68,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: colors.borderAccent,
    marginBottom: 16,
  },
  lockBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
    marginBottom: 12,
  },
  lockDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  lockBadgeText: {
    fontSize: 9.5,
    fontWeight: "800",
    color: colors.accent,
    letterSpacing: 1.2,
  },
  lockTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: colors.textPrimary,
    letterSpacing: -0.4,
    marginBottom: 8,
    textAlign: "center",
  },
  lockSubtitle: {
    fontSize: 12.5,
    color: colors.textMuted,
    textAlign: "center",
    lineHeight: 18,
    marginBottom: 24,
  },
  primaryUnlockButton: {
    backgroundColor: colors.accent,
    width: "100%",
    paddingVertical: 14,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  primaryUnlockButtonText: {
    color: colors.accentFg,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1,
  },
  portalHelperButton: {
    borderWidth: 1,
    borderColor: colors.borderAccent,
    width: "100%",
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  portalHelperButtonText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  brandBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  quickLockIconBtn: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  quickLockIconText: {
    fontSize: 10,
    fontWeight: "800",
    color: colors.danger,
    letterSpacing: 0.8,
  },
  webTabContainer: {
    flex: 1,
    width: "100%",
  },
  pagerContainer: {
    flex: 1,
  },
  pageItem: {
    flex: 1,
  },
  pageContentFlex: {
    flex: 1,
    width: "100%",
  },
  onboardingContainer: {
    paddingVertical: 16,
    alignItems: "center",
    width: "100%",
  },
  welcomeCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 10,
    padding: 20,
    alignItems: "center",
    width: "100%",
    marginBottom: 16,
  },
  welcomeIconShield: {
    width: 32,
    height: 4,
    backgroundColor: colors.accent,
    borderRadius: 2,
    marginBottom: 14,
  },
  welcomeTitle: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 1.5,
    color: colors.textPrimary,
    marginBottom: 8,
    textAlign: "center",
  },
  welcomeDescription: {
    fontSize: 12,
    color: colors.textMuted,
    textAlign: "center",
    lineHeight: 18,
    marginBottom: 20,
  },
  welcomeActionsGroup: {
    width: "100%",
    gap: 10,
  },
  welcomePrimaryBtn: {
    backgroundColor: colors.accent,
    paddingVertical: 12,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  welcomePrimaryBtnText: {
    color: colors.accentFg,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  welcomePortalBtn: {
    borderWidth: 1,
    borderColor: colors.borderAccent,
    paddingVertical: 11,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  welcomePortalBtnText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  instructionCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 8,
    padding: 16,
    width: "100%",
  },
  instructionHeading: {
    fontSize: 10.5,
    fontWeight: "800",
    color: colors.accent,
    letterSpacing: 1,
    marginBottom: 10,
  },
  instructionStep: {
    fontSize: 11.5,
    color: colors.textMuted,
    lineHeight: 18,
    marginBottom: 6,
  },
  resourceButton: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    paddingVertical: 12,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
  },
  resourceButtonText: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  navBar: {
    flexDirection: "row",
    backgroundColor: colors.bgCard,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    padding: 3,
    marginTop: 10,
    gap: 4,
  },
  navTab: {
    flex: 1,
    paddingVertical: 8,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
  },
  navTabActive: {
    backgroundColor: colors.accent,
  },
  navTabText: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 0.6,
  },
  navTabTextActive: {
    color: colors.accentFg,
    fontWeight: "800",
  },
  tabContentFlex: {
    flex: 1,
  },
  tabContentScroll: {
    flex: 1,
  },
  scrollPadding: {
    paddingBottom: 32,
  },
  accountsFlatList: {
    flex: 1,
  },
  emptyActionButton: {
    backgroundColor: colors.accent,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 6,
    marginTop: 14,
  },
  emptyActionButtonText: {
    color: colors.accentFg,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  securitySectionCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 8,
    padding: 14,
    marginBottom: 14,
  },
  securitySectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: colors.accent,
    letterSpacing: 1,
    marginBottom: 6,
  },
  securitySectionSubtitle: {
    fontSize: 10.5,
    color: colors.textMuted,
    marginBottom: 12,
    lineHeight: 15,
  },
  securityDetailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.bgElevated,
  },
  securityDetailLabel: {
    fontSize: 11,
    color: colors.textSecondary,
    fontWeight: "500",
  },
  securityDetailValue: {
    fontSize: 10,
    fontWeight: "800",
    fontFamily: "monospace",
    letterSpacing: 0.5,
  },
  biometricSwitchButton: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 6,
    padding: 12,
    marginTop: 6,
  },
  switchInfo: {
    flex: 1,
    marginRight: 12,
  },
  switchTitle: {
    fontSize: 11.5,
    fontWeight: "700",
    color: colors.textPrimary,
    marginBottom: 2,
  },
  switchDesc: {
    fontSize: 9.5,
    color: colors.textMuted,
    lineHeight: 14,
  },
  switchPill: {
    backgroundColor: "rgba(100, 116, 139, 0.3)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.textMuted,
  },
  switchPillActive: {
    backgroundColor: colors.successSoft,
    borderColor: colors.success,
  },
  switchPillText: {
    fontSize: 9,
    fontWeight: "800",
    color: colors.textMuted,
    letterSpacing: 0.8,
  },
  switchPillTextActive: {
    color: colors.success,
  },
  container: {
    flex: 1,
    width: "100%",
    maxWidth: 480,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: colors.bgPage,
    position: "relative",
    overflow: "hidden",
  },
  headerContainer: {
    marginBottom: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  logoImage: {
    width: 46,
    height: 46,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    marginTop: 2,
  },
  headerTextGroup: {
    flex: 1,
  },
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  brandBadge: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.5,
    color: colors.accent,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: "800",
    color: colors.textPrimary,
    letterSpacing: -0.3,
  },
  headerSubtitle: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: "500",
    marginTop: 1,
  },
  systemStatusRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 8,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    gap: 4,
  },
  statusDotSmall: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  dotCyan: {
    backgroundColor: colors.accent,
  },
  dotGreen: {
    backgroundColor: colors.success,
  },
  dotSlate: {
    backgroundColor: colors.textMuted,
  },
  statusPillText: {
    fontSize: 8.5,
    fontWeight: "700",
    color: colors.textSecondary,
    letterSpacing: 0.6,
    fontFamily: "monospace",
  },
  vaultLockedCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
  },
  vaultUnlockedCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.successBorder,
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
  },
  vaultCardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  vaultCardInfo: {
    flex: 1,
    marginRight: 8,
  },
  vaultLockedTitle: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    color: colors.warning,
  },
  vaultUnlockedTitle: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    color: colors.success,
  },
  vaultCardSubtitle: {
    fontSize: 9.5,
    color: colors.textMuted,
    marginTop: 2,
  },
  vaultUnlockButton: {
    backgroundColor: colors.accent,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
  },
  vaultUnlockButtonText: {
    color: "#000000",
    fontSize: 9.5,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  vaultLockButton: {
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.4)",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
  },
  vaultLockButtonText: {
    color: colors.textMuted,
    fontSize: 9.5,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  biometricToggleRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  biometricToggleText: {
    fontSize: 9.5,
    color: colors.textMuted,
    flexShrink: 1,
    marginRight: 6,
  },
  biometricToggleAction: {
    fontSize: 9.5,
    fontWeight: "700",
    color: colors.accent,
    letterSpacing: 0.5,
  },
  timerCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.18)",
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
  },
  timerHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  timerLabel: {
    fontSize: 9.5,
    fontWeight: "700",
    letterSpacing: 1,
    color: colors.textMuted,
  },
  timerCountdown: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.accent,
    fontFamily: "monospace",
  },
  progressTrack: {
    height: 4,
    backgroundColor: colors.bgElevated,
    borderRadius: 2,
    overflow: "hidden",
  },
  progressBar: {
    height: "100%",
    backgroundColor: colors.accent,
    borderRadius: 2,
  },
  enrollmentCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.18)",
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  enrollmentHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 10,
  },
  enrollmentTitle: {
    fontSize: 10.5,
    fontWeight: "700",
    letterSpacing: 1.2,
    color: colors.accent,
    flexShrink: 1,
  },
  segmentContainer: {
    flexDirection: "row",
    backgroundColor: colors.bgElevated,
    borderRadius: 6,
    padding: 2,
    borderWidth: 1,
    borderColor: colors.borderAccent,
  },
  segmentTab: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 4,
  },
  segmentTabActive: {
    backgroundColor: colors.borderAccent,
  },
  segmentTabText: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 0.5,
  },
  segmentTabTextActive: {
    color: colors.accent,
  },
  modeDescriptionText: {
    fontSize: 10.5,
    color: colors.textMuted,
    lineHeight: 15,
    marginBottom: 10,
  },
  primaryScanButton: {
    backgroundColor: colors.accent,
    paddingVertical: 10,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryScanButtonText: {
    color: "#000000",
    fontWeight: "800",
    fontSize: 12,
    letterSpacing: 1,
  },
  inputField: {
    backgroundColor: "#0b1120",
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
    color: colors.textPrimary,
    marginBottom: 8,
  },
  inputFieldError: {
    borderColor: colors.danger,
  },
  validationErrorBox: {
    backgroundColor: "rgba(239, 68, 68, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.3)",
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 4,
    marginBottom: 8,
  },
  validationErrorText: {
    fontSize: 10,
    color: "#f87171",
  },
  resolvingBox: {
    backgroundColor: "rgba(84, 244, 252, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.25)",
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 4,
    marginBottom: 8,
  },
  resolvingText: {
    fontSize: 10,
    color: colors.accent,
  },
  resolvedIdentityBox: {
    backgroundColor: "rgba(16, 185, 129, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(16, 185, 129, 0.3)",
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 4,
    marginBottom: 8,
  },
  resolvedIdentityText: {
    fontSize: 10,
    color: colors.success,
    fontWeight: "600",
  },
  addKeyButton: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: colors.accent,
    paddingVertical: 10,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  addKeyButtonText: {
    color: colors.accent,
    fontWeight: "800",
    fontSize: 11,
    letterSpacing: 1,
  },
  accountsHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  sectionHeaderTitle: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.1,
    color: colors.textMuted,
  },
  counterBadge: {
    backgroundColor: "rgba(84, 244, 252, 0.15)",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.3)",
  },
  counterBadgeText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: colors.accent,
    fontFamily: "monospace",
  },
  listContent: {
    paddingBottom: 24,
  },
  accountCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    borderRadius: 8,
    padding: 12,
    marginBottom: 10,
  },
  accountTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  accountIdentityGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginRight: 8,
  },
  accountName: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.textPrimary,
  },
  issuerBadge: {
    backgroundColor: "rgba(84, 244, 252, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.25)",
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 3,
  },
  issuerBadgeText: {
    fontSize: 8,
    fontWeight: "700",
    color: colors.accent,
    letterSpacing: 0.6,
  },
  protocolBadge: {
    backgroundColor: colors.bgElevated,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  protocolBadgeText: {
    fontSize: 8.5,
    fontWeight: "700",
    letterSpacing: 0.8,
    color: colors.textMuted,
    fontFamily: "monospace",
  },
  tokenRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 4,
  },
  tokenLockedPlaceholder: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.7)",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "rgba(245, 158, 11, 0.4)",
    borderRadius: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginRight: 8,
  },
  tokenLockedText: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.warning,
    letterSpacing: 1,
  },
  tokenLockedSubtext: {
    fontSize: 9,
    color: colors.textMuted,
    marginTop: 2,
  },
  totpToken: {
    fontSize: 26,
    fontWeight: "800",
    letterSpacing: 3,
    color: colors.accent,
    fontFamily: "monospace",
  },
  removeButton: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.4)",
    backgroundColor: "rgba(239, 68, 68, 0.05)",
    borderRadius: 6,
  },
  removeButtonText: {
    fontSize: 9.5,
    fontWeight: "700",
    letterSpacing: 0.8,
    color: colors.danger,
  },
  secretHintText: {
    fontSize: 9.5,
    color: colors.textMuted,
    fontFamily: "monospace",
    letterSpacing: 0.5,
    marginTop: 4,
  },
  emptyCard: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.borderAccent,
    borderRadius: 6,
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyBracket: {
    width: 28,
    height: 2,
    backgroundColor: colors.accent,
    marginBottom: 12,
  },
  emptyTitle: {
    fontSize: 11.5,
    fontWeight: "700",
    letterSpacing: 1.2,
    color: "#e2e8f0",
    marginBottom: 6,
  },
  emptyDescription: {
    fontSize: 11.5,
    color: colors.textMuted,
    textAlign: "center",
    lineHeight: 17,
  },
  scannerContainer: {
    flex: 1,
    backgroundColor: "#000000",
  },
  scannerNavbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: colors.bgCard,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderAccent,
  },
  scannerNavTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.textPrimary,
    letterSpacing: 0.5,
  },
  scannerNavSubtitle: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 2,
  },
  scannerCloseButton: {
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.4)",
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 4,
  },
  scannerCloseButtonText: {
    color: colors.accent,
    fontWeight: "700",
    fontSize: 11,
    letterSpacing: 1,
  },
  cameraWrapper: {
    flex: 1,
    position: "relative",
  },
  cameraView: {
    flex: 1,
  },
  viewfinderOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 0, 0, 0.35)",
  },
  viewfinderBox: {
    width: 240,
    height: 240,
    position: "relative",
  },
  cornerBracket: {
    position: "absolute",
    width: 24,
    height: 24,
    borderColor: colors.accent,
  },
  topLeftBracket: {
    top: 0,
    left: 0,
    borderTopWidth: 3,
    borderLeftWidth: 3,
  },
  topRightBracket: {
    top: 0,
    right: 0,
    borderTopWidth: 3,
    borderRightWidth: 3,
  },
  bottomLeftBracket: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
  },
  bottomRightBracket: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 3,
    borderRightWidth: 3,
  },
  viewfinderHint: {
    marginTop: 20,
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: "600",
    backgroundColor: "rgba(0, 0, 0, 0.75)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    letterSpacing: 0.5,
  },
  cameraFallback: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  cameraFallbackText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  pushModalOverlay: {
    flex: 1,
    backgroundColor: colors.bgOverlay,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  pushModalCard: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: colors.bgCard,
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: 12,
    padding: 20,
    shadowColor: colors.accent,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 10,
  },
  pushHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 16,
  },
  pushStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  pushModalTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: colors.accent,
    letterSpacing: 1.2,
  },
  pushDetailsBox: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.15)",
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  pushIdentityStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  verifiedIdentityBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(84, 244, 252, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.25)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  verifiedIdentityDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: colors.accent,
    marginRight: 4,
  },
  verifiedIdentityText: {
    fontSize: 8,
    fontWeight: "700",
    color: colors.accent,
    letterSpacing: 0.6,
  },
  crossAccountWarningBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(245, 158, 11, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.3)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  crossAccountWarningDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: colors.warning,
    marginRight: 4,
  },
  crossAccountWarningText: {
    fontSize: 8,
    fontWeight: "700",
    color: colors.warning,
    letterSpacing: 0.6,
  },
  crossAccountNotice: {
    marginTop: 8,
    fontSize: 10,
    color: colors.warning,
    lineHeight: 14,
    backgroundColor: "rgba(245, 158, 11, 0.08)",
    padding: 6,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.2)",
  },
  pushOriginLabel: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 1,
    marginBottom: 2,
  },
  pushOriginValue: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.textPrimary,
    marginBottom: 8,
  },
  pushEmailLabel: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 1,
    marginBottom: 2,
  },
  pushEmailValue: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.textMuted,
    fontFamily: "monospace",
  },
  pushPromptText: {
    fontSize: 12,
    color: colors.textSecondary,
    textAlign: "center",
    marginBottom: 16,
    lineHeight: 18,
  },
  numberOptionsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 16,
  },
  numberOptionButton: {
    flex: 1,
    backgroundColor: "rgba(84, 244, 252, 0.08)",
    borderWidth: 1.5,
    borderColor: colors.accent,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  numberOptionText: {
    fontSize: 22,
    fontWeight: "800",
    color: colors.accent,
    fontFamily: "monospace",
  },
  denyButton: {
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: "rgba(239, 68, 68, 0.08)",
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
  },
  denyButtonText: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
  },
  policyDivider: {
    height: 1,
    backgroundColor: colors.borderSubtle,
    marginVertical: 14,
  },
  pinConfigRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  pinChangeButton: {
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  pinChangeButtonText: {
    color: colors.accent,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  auditHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  auditClearBtn: {
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.4)",
    backgroundColor: "rgba(244, 63, 94, 0.08)",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
  },
  auditClearBtnText: {
    color: colors.danger,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  auditList: {
    marginTop: 12,
    gap: 10,
  },
  auditItem: {
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 6,
    padding: 12,
  },
  auditTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  auditTypeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: "rgba(148, 163, 184, 0.15)",
  },
  auditTypeBadgeSuccess: {
    backgroundColor: "rgba(16, 185, 129, 0.15)",
    borderWidth: 1,
    borderColor: "rgba(16, 185, 129, 0.4)",
  },
  auditTypeBadgeDanger: {
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.4)",
  },
  auditTypeBadgeInfo: {
    backgroundColor: "rgba(84, 244, 252, 0.15)",
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.4)",
  },
  auditTypeBadgeText: {
    fontSize: 9,
    fontWeight: "800",
    color: colors.textMuted,
    letterSpacing: 0.6,
  },
  auditTypeBadgeTextSuccess: {
    color: colors.success,
  },
  auditTypeBadgeTextDanger: {
    color: colors.danger,
  },
  auditTypeBadgeTextInfo: {
    color: colors.accent,
  },
  auditTimeText: {
    fontSize: 10,
    color: colors.textMuted,
    fontFamily: "monospace",
  },
  auditItemTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.textPrimary,
    marginBottom: 2,
  },
  auditItemDetails: {
    fontSize: 11,
    color: colors.textMuted,
    lineHeight: 16,
    marginBottom: 4,
  },
  auditItemOrigin: {
    fontSize: 10,
    color: colors.accent,
    fontFamily: "monospace",
  },
  auditItemAccount: {
    fontSize: 10,
    color: "#a855f7",
    fontFamily: "monospace",
  },
  emptyAuditBox: {
    paddingVertical: 18,
    alignItems: "center",
  },
  emptyAuditText: {
    color: colors.textMuted,
    fontSize: 11,
    fontStyle: "italic",
  },
  setupBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(245, 158, 11, 0.15)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.4)",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 16,
    marginBottom: 12,
  },
  setupDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.warning,
    marginRight: 6,
  },
  setupBadgeText: {
    color: colors.warning,
    fontSize: 9.5,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  pinInputField: {
    backgroundColor: colors.bgInput,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.textPrimary,
    fontSize: 14,
    width: "100%",
    marginBottom: 10,
    textAlign: "center",
    letterSpacing: 4,
    fontWeight: "700",
  },
  pinErrorBanner: {
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.4)",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 6,
    width: "100%",
    marginBottom: 10,
    alignItems: "center",
  },
  pinErrorBannerText: {
    color: colors.danger,
    fontSize: 10.5,
    fontWeight: "700",
  },
  orDividerText: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    marginVertical: 14,
  },
  pinUnlockGroup: {
    width: "100%",
    alignItems: "center",
  },
  deleteModalOverlay: {
    flex: 1,
    backgroundColor: colors.bgOverlay,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  deleteModalCard: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: colors.bgCard,
    borderWidth: 1.5,
    borderColor: "rgba(244, 63, 94, 0.6)",
    borderRadius: 12,
    padding: 20,
    shadowColor: colors.danger,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 10,
  },
  deleteHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 14,
  },
  deleteWarningDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.danger,
  },
  deleteModalTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: colors.danger,
    letterSpacing: 1.2,
  },
  deleteDetailsBox: {
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.2)",
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  deleteIdentityLabel: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 1,
    marginBottom: 2,
  },
  deleteIdentityValue: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.textPrimary,
    marginBottom: 8,
  },
  deleteIssuerLabel: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 1,
    marginBottom: 2,
  },
  deleteIssuerValue: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.accent,
    marginBottom: 6,
  },
  deleteKeyHintText: {
    fontSize: 9.5,
    fontFamily: "monospace",
    color: colors.textMuted,
    letterSpacing: 0.5,
  },
  deleteWarningNotice: {
    fontSize: 11,
    color: colors.textSecondary,
    lineHeight: 16,
    marginBottom: 18,
  },
  deleteModalActionsRow: {
    flexDirection: "row",
    gap: 10,
  },
  deleteModalCancelBtn: {
    flex: 1,
    paddingVertical: 11,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.15)",
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteModalCancelText: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.textMuted,
    letterSpacing: 0.8,
  },
  deleteModalConfirmBtn: {
    flex: 1,
    paddingVertical: 11,
    backgroundColor: colors.danger,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.danger,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 3,
  },
  deleteModalConfirmText: {
    fontSize: 11,
    fontWeight: "800",
    color: colors.textPrimary,
    letterSpacing: 0.8,
  },
  driftWarningBanner: {
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.4)",
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
  },
  driftWarningText: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.warning,
    lineHeight: 14,
  },
  minimizedChallengeBanner: {
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
  },
  minimizedChallengeText: {
    fontSize: 10,
    fontWeight: "800",
    color: colors.accent,
    textAlign: "center",
    letterSpacing: 0.6,
  },
  revokedBadge: {
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.45)",
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    marginTop: 4,
    alignSelf: "flex-start",
  },
  revokedBadgeText: {
    fontSize: 8.5,
    fontWeight: "800",
    color: colors.danger,
    letterSpacing: 0.5,
  },
  cardActionsGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  cardActivityBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  cardActivityBtnText: {
    fontSize: 9,
    fontWeight: "700",
    color: colors.accent,
    letterSpacing: 0.5,
  },
  immutableBadgeText: {
    fontSize: 8.5,
    fontWeight: "800",
    color: colors.success,
    letterSpacing: 0.8,
  },
  lockChallengeNotice: {
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: "rgba(84, 244, 252, 0.4)",
    borderRadius: 8,
    padding: 10,
    marginBottom: 14,
    width: "100%",
  },
  lockChallengeNoticeText: {
    fontSize: 10,
    fontWeight: "800",
    color: colors.accent,
    textAlign: "center",
    letterSpacing: 0.5,
  },
  activityModalCard: {
    width: "100%",
    maxWidth: 420,
    maxHeight: "80%",
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.borderAccent,
    borderRadius: 12,
    padding: 18,
  },
  activityAccountLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.accent,
    marginBottom: 12,
  },
  activityScrollList: {
    maxHeight: 340,
  },
  activitySearchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  activitySearchInput: {
    flex: 1,
    backgroundColor: colors.bgInput,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    color: colors.textPrimary,
  },
  activityClearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  activityClearBtnText: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.textSecondary,
    letterSpacing: 0.4,
  },
  activityChipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingBottom: 8,
  },
  activityChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  activityChipActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  activityChipText: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.textMuted,
  },
  activityChipTextActive: {
    color: colors.accent,
    fontWeight: "800",
  },
  paginationRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
  },
  paginationBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: colors.bgElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  paginationBtnDisabled: {
    opacity: 0.4,
  },
  paginationBtnText: {
    fontSize: 10,
    fontWeight: "800",
    color: colors.textPrimary,
    letterSpacing: 0.6,
  },
  paginationInfoText: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.textMuted,
  },
});
