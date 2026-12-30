import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  User as FirebaseUser,
} from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-remixsenadasampl-2bb89593-d342-4e45-8e38-3c2dd8d7dac6';
export const db = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
export const auth = getAuth(app);
export const configuredProjectId = firebaseConfig.projectId;
export const configuredDatabaseId = firestoreDatabaseId || '(default)';
export const configuredOAuthClientId =
  (firebaseConfig as { oAuthClientId?: string }).oAuthClientId || '';
export const firebaseAuthSettingsUrl = `https://console.firebase.google.com/project/${configuredProjectId}/authentication/settings`;

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'] as const;
export const MASTER_DRIVE_EMAIL = 'alexandernorpa@gmail.com';

export const isMasterDriveEmail = (email?: string | null): boolean =>
  String(email || '').trim().toLowerCase() === MASTER_DRIVE_EMAIL;

const googleDriveProvider = new GoogleAuthProvider();
SCOPES.forEach((scope) => googleDriveProvider.addScope(scope));
googleDriveProvider.setCustomParameters({
  login_hint: MASTER_DRIVE_EMAIL,
  prompt: 'consent select_account',
});

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            prompt?: string;
            callback: (response: {
              access_token?: string;
              scope?: string;
              error?: string;
              error_description?: string;
            }) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => {
            requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
          };
        };
      };
    };
  }
}

export interface DriveDomainStatus {
  isAuthorized: boolean | null;
  currentHost: string;
  authorizedDomains: string[];
  recommendedAuthorizedUrl: string | null;
  firebaseConsoleUrl: string;
}

export interface DriveSignInResult {
  user: FirebaseUser | null;
  email: string;
  displayName?: string;
  accessToken: string;
  method: 'firebase' | 'gis';
}

export class DriveAuthUnauthorizedDomainError extends Error {
  currentHost: string;
  firebaseConsoleUrl: string;
  recommendedAuthorizedUrl: string | null;

  constructor(
    currentHost: string,
    firebaseConsoleUrl: string,
    recommendedAuthorizedUrl: string | null,
    detail?: string
  ) {
    const baseMsg =
      `Domain "${currentHost || 'ini'}" belum terdaftar pada Authorized domains di Firebase Authentication proyek ${configuredProjectId}.`;
    const hintMsg = recommendedAuthorizedUrl
      ? ` Anda dapat langsung menambahkan domain tersebut di Firebase Console, atau membuka aplikasi melalui domain yang sudah diizinkan.`
      : ` Tambahkan domain tersebut pada Firebase Console > Authentication > Settings > Authorized domains.`;
    super(detail ? `${baseMsg} ${detail}${hintMsg}` : `${baseMsg}${hintMsg}`);
    this.name = 'DriveAuthUnauthorizedDomainError';
    this.currentHost = currentHost;
    this.firebaseConsoleUrl = firebaseConsoleUrl;
    this.recommendedAuthorizedUrl = recommendedAuthorizedUrl;
  }
}

let cachedDomainStatus: DriveDomainStatus | null = null;

function pickRecommendedAuthorizedUrl(currentHost: string, domains: string[]): string | null {
  if (!domains.length) return null;
  const appIdMatch = currentHost.match(/^ais-(?:dev|pre|shared|mob)-([a-z0-9]+)-/i);
  if (appIdMatch?.[1]) {
    const appToken = appIdMatch[1].toLowerCase();
    const preferredOrder = ['ais-dev-', 'ais-pre-', 'ais-mob-', 'ais-shared-'];
    for (const prefix of preferredOrder) {
      const match = domains.find(
        (d) => d.toLowerCase().startsWith(`${prefix}${appToken}-`) && d.toLowerCase() !== currentHost.toLowerCase()
      );
      if (match) return `https://${match}`;
    }
  }
  const runAppMatch = domains.find(
    (d) => d.toLowerCase().includes('.run.app') && d.toLowerCase().startsWith('ais-dev-')
  );
  if (runAppMatch && runAppMatch.toLowerCase() !== currentHost.toLowerCase()) {
    return `https://${runAppMatch}`;
  }
  return null;
}

export const checkFirebaseAuthorizedDomain = async (
  forceRefresh = false
): Promise<DriveDomainStatus> => {
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  if (!forceRefresh && cachedDomainStatus && cachedDomainStatus.currentHost === currentHost) {
    return cachedDomainStatus;
  }

  const fallbackStatus: DriveDomainStatus = {
    isAuthorized: null,
    currentHost,
    authorizedDomains: [],
    recommendedAuthorizedUrl: null,
    firebaseConsoleUrl: firebaseAuthSettingsUrl,
  };

  if (!currentHost || !firebaseConfig.apiKey) {
    return fallbackStatus;
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(firebaseConfig.apiKey)}`
    );
    if (!res.ok) return fallbackStatus;
    const json = await res.json();
    const domains: string[] = Array.isArray(json?.authorizedDomains) ? json.authorizedDomains : [];
    const normalizedHost = currentHost.toLowerCase();
    const isAuthorized = domains.some((d) => String(d || '').trim().toLowerCase() === normalizedHost);
    const status: DriveDomainStatus = {
      isAuthorized,
      currentHost,
      authorizedDomains: domains,
      recommendedAuthorizedUrl: isAuthorized ? null : pickRecommendedAuthorizedUrl(currentHost, domains),
      firebaseConsoleUrl: firebaseAuthSettingsUrl,
    };
    cachedDomainStatus = status;
    return status;
  } catch {
    return fallbackStatus;
  }
};

// In-memory cache ONLY for Google Drive OAuth access token (never stored in localStorage/sessionStorage)
let isSigningInDrive = false;
let cachedDriveAccessToken: string | null = null;
let cachedDriveEmail: string | null = null;

async function verifyDriveTokenProfile(accessToken: string): Promise<{
  email: string;
  displayName?: string;
  hasDriveScope: boolean;
}> {
  let email = '';
  let displayName: string | undefined;
  let hasDriveScope = true;

  try {
    const infoRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
    );
    if (infoRes.ok) {
      const info = await infoRes.json();
      if (info?.email && String(info.email_verified) !== 'false') {
        email = String(info.email).trim();
      }
      const scopes = String(info?.scope || '').split(/\s+/).filter(Boolean);
      if (scopes.length > 0) {
        hasDriveScope =
          scopes.includes('https://www.googleapis.com/auth/drive.file') ||
          scopes.includes('https://www.googleapis.com/auth/drive');
      }
    }
  } catch {
    // Continue to userinfo fallback
  }

  if (!email || !displayName) {
    try {
      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (userRes.ok) {
        const data = await userRes.json();
        if (!email && data?.email) {
          email = String(data.email).trim();
        }
        if (!displayName && data?.name) {
          displayName = String(data.name).trim();
        }
      }
    } catch {
      // Handled below if email is still empty
    }
  }

  if (!email) {
    throw new Error(
      'Gagal memverifikasi email akun Google. Pastikan izin email dan Google Drive dicentang saat login.'
    );
  }

  return { email, displayName, hasDriveScope };
}

export const initDriveAuth = (
  onAuthSuccess?: (user: FirebaseUser, token: string) => void,
  onAuthFailure?: (user: FirebaseUser | null) => void
) => {
  return onAuthStateChanged(auth, (user: FirebaseUser | null) => {
    if (user) {
      if (!isMasterDriveEmail(user.email)) {
        cachedDriveAccessToken = null;
        cachedDriveEmail = null;
        if (!isSigningInDrive) {
          auth.signOut().catch(() => {});
          if (onAuthFailure) onAuthFailure(null);
        }
        return;
      }
      if (cachedDriveAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedDriveAccessToken);
      } else if (!isSigningInDrive) {
        cachedDriveAccessToken = null;
        cachedDriveEmail = null;
        if (onAuthFailure) onAuthFailure(user);
      }
    } else if (!cachedDriveAccessToken && !isSigningInDrive) {
      cachedDriveEmail = null;
      if (onAuthFailure) onAuthFailure(null);
    }
  });
};

export const googleDriveSignInWithOAuthClient = async (): Promise<DriveSignInResult> => {
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const domainStatus = cachedDomainStatus || {
    isAuthorized: false,
    currentHost,
    authorizedDomains: [],
    recommendedAuthorizedUrl: null,
    firebaseConsoleUrl: firebaseAuthSettingsUrl,
  };

  if (!configuredOAuthClientId) {
    throw new DriveAuthUnauthorizedDomainError(
      currentHost,
      firebaseAuthSettingsUrl,
      domainStatus.recommendedAuthorizedUrl,
      'OAuth Client ID belum tersedia untuk metode alternatif.'
    );
  }

  const initTokenClient = typeof window !== 'undefined' ? window.google?.accounts?.oauth2?.initTokenClient : undefined;
  if (!initTokenClient) {
    throw new DriveAuthUnauthorizedDomainError(
      currentHost,
      firebaseAuthSettingsUrl,
      domainStatus.recommendedAuthorizedUrl,
      'Layanan Google Identity Services belum selesai dimuat. Coba muat ulang halaman lalu klik lagi.'
    );
  }

  isSigningInDrive = true;
  try {
    const { accessToken, grantedScope } = await new Promise<{ accessToken: string; grantedScope?: string }>(
      (resolve, reject) => {
        const requestedScope = ['openid', 'email', 'profile', ...SCOPES].join(' ');
        const tokenClient = initTokenClient({
          client_id: configuredOAuthClientId,
          scope: requestedScope,
          hint: MASTER_DRIVE_EMAIL,
          prompt: 'consent select_account',
          callback: (response) => {
            if (response?.error) {
              reject(new Error(response.error_description || response.error));
              return;
            }
            if (!response?.access_token) {
              reject(new Error('Gagal mendapatkan token akses Google Drive.'));
              return;
            }
            resolve({ accessToken: response.access_token, grantedScope: response.scope });
          },
          error_callback: (err) => {
            reject(new Error(err?.message || err?.type || 'Popup login Google ditutup atau diblokir.'));
          },
        });
        tokenClient.requestAccessToken({ prompt: 'consent select_account', hint: MASTER_DRIVE_EMAIL });
      }
    );

    if (grantedScope) {
      const scopeList = grantedScope.split(/\s+/).filter(Boolean);
      const hasDriveScope =
        scopeList.includes('https://www.googleapis.com/auth/drive.file') ||
        scopeList.includes('https://www.googleapis.com/auth/drive');
      if (!hasDriveScope) {
        cachedDriveAccessToken = null;
        cachedDriveEmail = null;
        throw new Error(
          'Izin akses Google Drive belum dicentang saat login. Silakan klik Hubungkan kembali lalu centang izin Google Drive.'
        );
      }
    }

    const profile = await verifyDriveTokenProfile(accessToken);
    if (!profile.hasDriveScope) {
      cachedDriveAccessToken = null;
      cachedDriveEmail = null;
      throw new Error(
        'Izin akses Google Drive belum dicentang saat login. Silakan klik Hubungkan kembali lalu centang izin Google Drive.'
      );
    }
    if (!isMasterDriveEmail(profile.email)) {
      cachedDriveAccessToken = null;
      cachedDriveEmail = null;
      throw new Error(
        `Koneksi server Google Drive hanya diizinkan menggunakan akun pusat ${MASTER_DRIVE_EMAIL} (terdeteksi: ${profile.email || 'tidak diketahui'}). User lain tidak perlu sinkron Gmail karena data otomatis terhubung melalui server aplikasi.`
      );
    }

    cachedDriveAccessToken = accessToken;
    cachedDriveEmail = profile.email;
    return {
      user: null,
      email: profile.email,
      displayName: profile.displayName,
      accessToken,
      method: 'gis',
    };
  } catch (error: any) {
    const msg = String(error?.message || error || '');
    if (msg.toLowerCase().includes('origin_mismatch') || msg.toLowerCase().includes('redirect_uri_mismatch')) {
      throw new DriveAuthUnauthorizedDomainError(
        currentHost,
        firebaseAuthSettingsUrl,
        domainStatus.recommendedAuthorizedUrl,
        'Origin domain saat ini juga belum terdaftar pada Authorized JavaScript origins di Google Cloud OAuth Client.'
      );
    }
    throw error;
  } finally {
    isSigningInDrive = false;
  }
};

function mapFirebaseAuthErrorMessage(error: any): string {
  const code = String(error?.code || '');
  if (code === 'auth/popup-blocked') {
    return 'Popup login Google diblokir oleh browser. Izinkan popup untuk situs ini lalu coba kembali.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Jendela login Google ditutup sebelum proses selesai. Silakan coba lagi.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Gagal terhubung ke layanan autentikasi Google. Periksa koneksi internet lalu coba kembali.';
  }
  return error instanceof Error ? error.message : String(error);
}

export const googleDriveSignIn = async (): Promise<DriveSignInResult> => {
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';

  // If we already know this hostname is missing from Firebase Auth authorizedDomains,
  // launch GIS OAuth synchronously from the user click so popups aren't blocked.
  if (
    cachedDomainStatus &&
    cachedDomainStatus.currentHost === currentHost &&
    cachedDomainStatus.isAuthorized === false
  ) {
    return googleDriveSignInWithOAuthClient();
  }

  try {
    isSigningInDrive = true;
    const result = await signInWithPopup(auth, googleDriveProvider);
    const signedEmail = String(result.user?.email || '').trim();
    if (!isMasterDriveEmail(signedEmail)) {
      cachedDriveAccessToken = null;
      cachedDriveEmail = null;
      await auth.signOut().catch(() => {});
      throw new Error(
        `Koneksi server Google Drive hanya diizinkan menggunakan akun pusat ${MASTER_DRIVE_EMAIL} (terdeteksi: ${signedEmail || 'tidak diketahui'}). User lain tidak perlu sinkron Gmail karena data otomatis terhubung melalui server aplikasi.`
      );
    }
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Gagal mendapatkan token akses Google Drive.');
    }
    const profile = await verifyDriveTokenProfile(credential.accessToken);
    if (!profile.hasDriveScope) {
      cachedDriveAccessToken = null;
      cachedDriveEmail = null;
      throw new Error(
        'Izin akses Google Drive belum dicentang saat login. Silakan klik Hubungkan kembali lalu centang izin Google Drive.'
      );
    }
    cachedDriveAccessToken = credential.accessToken;
    cachedDriveEmail = signedEmail;
    return {
      user: result.user,
      email: signedEmail,
      displayName: result.user.displayName || undefined,
      accessToken: cachedDriveAccessToken,
      method: 'firebase',
    };
  } catch (error: any) {
    console.error('Google Drive sign in error:', error);
    if (error?.code === 'auth/unauthorized-domain') {
      const status = await checkFirebaseAuthorizedDomain(true);
      throw new DriveAuthUnauthorizedDomainError(
        status.currentHost || currentHost,
        status.firebaseConsoleUrl,
        status.recommendedAuthorizedUrl
      );
    }
    if (error instanceof DriveAuthUnauthorizedDomainError) {
      throw error;
    }
    throw new Error(mapFirebaseAuthErrorMessage(error));
  } finally {
    isSigningInDrive = false;
  }
};

export const getDriveAccessToken = async (): Promise<string | null> => {
  return cachedDriveAccessToken;
};

export const getDriveCachedEmail = (): string | null => cachedDriveEmail;

export const clearDriveAccessToken = (): void => {
  cachedDriveAccessToken = null;
  cachedDriveEmail = null;
};

export const googleDriveSignOut = async (): Promise<void> => {
  cachedDriveAccessToken = null;
  cachedDriveEmail = null;
  await auth.signOut().catch(() => {});
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  projectId: string;
  databaseId: string;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: { providerId?: string | null; email?: string | null }[];
  };
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const user = auth.currentUser;
  return {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    projectId: configuredProjectId,
    databaseId: configuredDatabaseId,
    authInfo: {
      userId: user?.uid || null,
      email: user?.email || null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId || null,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
  };
}

export async function testFirestoreConnection(): Promise<{ connected: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { connected: true };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline') || error?.code === 'unavailable' || error?.code === 'not-found') {
      return { connected: false, error: msg };
    }
    if (error?.code === 'permission-denied') {
      return { connected: false, error: msg };
    }
    return { connected: true };
  }
}
