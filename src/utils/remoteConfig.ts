import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import {
  DEFAULT_MOBILE_CONFIG,
  sanitizeMobileConfig,
  type MobileRemoteConfig,
} from "./remoteConfigSchema";

export {
  DEFAULT_MOBILE_CONFIG,
  sanitizeMobileConfig,
  buildNumberMatchOptions,
  type MobileRemoteConfig,
  type PushApprovalMode,
} from "./remoteConfigSchema";

const MOBILE_CONFIG_STORAGE_KEY = "sentinel_mobile_config_v1";

export async function loadCachedMobileConfig(): Promise<MobileRemoteConfig> {
  try {
    const raw =
      Platform.OS === "web" && typeof window !== "undefined"
        ? window.localStorage.getItem(MOBILE_CONFIG_STORAGE_KEY)
        : await AsyncStorage.getItem(MOBILE_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MOBILE_CONFIG };
    const parsed = JSON.parse(raw);
    return sanitizeMobileConfig(parsed);
  } catch {
    return { ...DEFAULT_MOBILE_CONFIG };
  }
}

export async function saveCachedMobileConfig(config: MobileRemoteConfig): Promise<void> {
  try {
    const serialized = JSON.stringify(sanitizeMobileConfig(config));
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.localStorage.setItem(MOBILE_CONFIG_STORAGE_KEY, serialized);
    } else {
      await AsyncStorage.setItem(MOBILE_CONFIG_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage write errors so app remains functional offline
  }
}

export async function syncMobileConfig(apiBaseUrl: string, timeoutMs = 2500): Promise<MobileRemoteConfig | null> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`${apiBaseUrl}/api/mfa/mobile-config`, {
      method: "GET",
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json?.success || !json?.data) return null;
    const sanitized = sanitizeMobileConfig(json.data);
    await saveCachedMobileConfig(sanitized);
    return sanitized;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
