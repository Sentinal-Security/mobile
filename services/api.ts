export const API_BASE_URL = "https://backend-pi68.onrender.com";
export const WEB_PORTAL_URL = "https://web-beta-orcin-33.vercel.app";

export interface MobileSessionUser {
  userId: number;
  email: string;
  fullName: string;
  role?: string;
  company?: string;
  mfaEnabled?: boolean;
  mfaSecret?: string;
  ssoToken?: string;
  profilePicture?: string | null;
}

export interface MfaSetupResponse {
  success: boolean;
  message: string;
  secretKey?: string;
  otpAuthUri?: string;
  accountEmail?: string;
}

export interface AuthResponse {
  success: boolean;
  message: string;
  userId?: number;
  email?: string;
  fullName?: string;
  mfaEnabled?: boolean;
  mfaRequired?: boolean;
}

export interface ServerAuditLogEntry {
  id: number;
  actionType: string;
  category: string;
  severity: string;
  targetResource?: string;
  details: string;
  ipAddress?: string;
  userAgent?: string;
  createdAt: string;
}

export async function setupMfa(userId: number): Promise<MfaSetupResponse> {
  const res = await fetch(`${API_BASE_URL}/api/mfa/setup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  return res.json();
}

export async function verifyMfaSetup(userId: number, code: string): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE_URL}/api/mfa/verify-setup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, code }),
  });
  return res.json();
}

export async function verifyMfaLogin(params: { userId?: number; email?: string; code: string }): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE_URL}/api/mfa/verify-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return res.json();
}

export async function disableMfa(userId: number): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE_URL}/api/mfa/disable`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  return res.json();
}

export async function bindDevice(payload: {
  email: string;
  deviceUuid: string;
  deviceName: string;
  platform: string;
  pushToken?: string | null;
  totpCode: string;
}): Promise<{ success: boolean; data?: { serverEpochMs?: number; mfaEnabled?: boolean } }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/mfa/devices/bind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function unbindDevice(payload: {
  email: string;
  deviceUuid: string;
}): Promise<{ success: boolean; message?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/mfa/devices/unbind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export interface BoundDevice {
  deviceUuid: string;
  deviceName: string;
  platform: string;
  hasPushToken: boolean;
  lastSeenAt: string | null;
  createdAt: string | null;
}

export async function fetchBoundDevices(
  email: string
): Promise<{ success: boolean; message?: string; data?: BoundDevice[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `${API_BASE_URL}/api/mfa/devices?email=${encodeURIComponent(email.trim().toLowerCase())}`,
      { signal: controller.signal }
    );
    return await res.json();
  } catch {
    return { success: false, message: "Could not reach the server." };
  } finally {
    clearTimeout(timer);
  }
}

export async function syncMobilePin(payload: {
  email: string;
  ssoToken?: string | null;
  deviceUuid?: string | null;
  pin: string;
}): Promise<{ success: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/mfa/mobile-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return await res.json();
  } catch {
    return { success: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAccountActivity(params: {
  email: string;
  totpCode: string;
  deviceUuid: string;
  limit?: number;
}): Promise<{ success: boolean; message?: string; data?: ServerAuditLogEntry[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const query = new URLSearchParams({
      email: params.email,
      totpCode: params.totpCode,
      deviceUuid: params.deviceUuid,
      limit: String(params.limit ?? 100),
    });
    const res = await fetch(`${API_BASE_URL}/api/mfa/account-activity?${query.toString()}`, {
      signal: controller.signal,
    });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function recordMobileTelemetry(payload: {
  userId?: number;
  userEmail?: string;
  actionType: string;
  category?: string;
  severity?: string;
  targetResource?: string;
  details?: string;
}): Promise<void> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    await fetch(`${API_BASE_URL}/api/audit/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        category: payload.category || "USER_TELEMETRY",
        severity: payload.severity || "INFO",
        targetResource: payload.targetResource || "Mobile Android Authenticator",
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
  } catch {
    // Fire and forget
  }
}

export async function loginMobileAccount(
  email: string,
  password: string
): Promise<{ success: boolean; mfaRequired?: boolean; message?: string; user?: MobileSessionUser }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/auth/mobile-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      signal: controller.signal,
    });
    const json = await res.json();
    if (!json.success) {
      return { success: false, message: json.message || "Invalid email or password." };
    }
    if (json.mfaRequired) {
      return {
        success: true,
        mfaRequired: true,
        message: json.message || "A 6-digit verification code has been sent to your email.",
      };
    }
    return {
      success: true,
      message: json.message,
      user: {
        userId: Number(json.userId),
        email: String(json.email || email).trim().toLowerCase(),
        fullName: String(json.fullName || email),
        role: json.role,
        company: json.company,
        mfaEnabled: Boolean(json.mfaEnabled),
        mfaSecret: json.mfaSecret || undefined,
        ssoToken: json.ssoToken,
        profilePicture: json.profilePicture ?? null,
      },
    };
  } catch {
    return { success: false, message: "Cannot reach backend server. Check your internet connection." };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyMobileLoginOtp(
  email: string,
  code: string
): Promise<{ success: boolean; message?: string; user?: MobileSessionUser }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/auth/mobile-login/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim().toLowerCase(), code: code.trim() }),
      signal: controller.signal,
    });
    const json = await res.json();
    if (!json.success) {
      return { success: false, message: json.message || "Invalid or expired verification code." };
    }
    return {
      success: true,
      message: json.message,
      user: {
        userId: Number(json.userId),
        email: String(json.email || email).trim().toLowerCase(),
        fullName: String(json.fullName || email),
        role: json.role,
        company: json.company,
        mfaEnabled: Boolean(json.mfaEnabled),
        mfaSecret: json.mfaSecret || undefined,
        ssoToken: json.ssoToken,
        profilePicture: json.profilePicture ?? null,
      },
    };
  } catch {
    return { success: false, message: "Cannot reach backend server. Check your internet connection." };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPersonalAuditLogs(
  userId: number,
  limit = 100
): Promise<{ success: boolean; message?: string; data?: ServerAuditLogEntry[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${API_BASE_URL}/api/auth/audit-logs?userId=${userId}&limit=${limit}`, {
      signal: controller.signal,
    });
    return await res.json();
  } catch {
    return { success: false, message: "Failed to load account activity logs." };
  } finally {
    clearTimeout(timer);
  }
}

export async function logoutMobileSession(ssoToken?: string): Promise<void> {
  if (!ssoToken) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    await fetch(`${API_BASE_URL}/api/auth/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ssoToken }),
      signal: controller.signal,
    });
  } catch {
    // Ignore transient network failures during sign-out cleanup
  } finally {
    clearTimeout(timer);
  }
}
