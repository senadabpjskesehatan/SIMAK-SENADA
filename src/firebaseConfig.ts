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

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'] as const;
export const MASTER_DRIVE_EMAIL = 'alexandernorpa@gmail.com';

export const isMasterDriveEmail = (email?: string | null): boolean =>
  String(email || '').trim().toLowerCase() === MASTER_DRIVE_EMAIL;

const googleDriveProvider = new GoogleAuthProvider();
SCOPES.forEach((scope) => googleDriveProvider.addScope(scope));
googleDriveProvider.setCustomParameters({
  login_hint: MASTER_DRIVE_EMAIL,
  prompt: 'select_account',
});

// In-memory cache ONLY for Google Drive OAuth access token (never stored in localStorage/sessionStorage)
let isSigningInDrive = false;
let cachedDriveAccessToken: string | null = null;

export const initDriveAuth = (
  onAuthSuccess?: (user: FirebaseUser, token: string) => void,
  onAuthFailure?: (user: FirebaseUser | null) => void
) => {
  return onAuthStateChanged(auth, (user: FirebaseUser | null) => {
    if (user) {
      if (!isMasterDriveEmail(user.email)) {
        cachedDriveAccessToken = null;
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
        if (onAuthFailure) onAuthFailure(user);
      }
    } else {
      cachedDriveAccessToken = null;
      if (onAuthFailure) onAuthFailure(null);
    }
  });
};

export const googleDriveSignIn = async (): Promise<{
  user: FirebaseUser;
  accessToken: string;
}> => {
  try {
    isSigningInDrive = true;
    const result = await signInWithPopup(auth, googleDriveProvider);
    const signedEmail = String(result.user?.email || '').trim();
    if (!isMasterDriveEmail(signedEmail)) {
      cachedDriveAccessToken = null;
      await auth.signOut().catch(() => {});
      throw new Error(
        `Koneksi server Google Drive hanya diizinkan menggunakan akun pusat ${MASTER_DRIVE_EMAIL} (terdeteksi: ${signedEmail || 'tidak diketahui'}). User lain tidak perlu sinkron Gmail karena data otomatis terhubung melalui server aplikasi.`
      );
    }
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Gagal mendapatkan token akses Google Drive.');
    }
    cachedDriveAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedDriveAccessToken };
  } catch (error) {
    console.error('Google Drive sign in error:', error);
    throw error;
  } finally {
    isSigningInDrive = false;
  }
};

export const getDriveAccessToken = async (): Promise<string | null> => {
  return cachedDriveAccessToken;
};

export const clearDriveAccessToken = (): void => {
  cachedDriveAccessToken = null;
};

export const googleDriveSignOut = async (): Promise<void> => {
  cachedDriveAccessToken = null;
  await auth.signOut();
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
