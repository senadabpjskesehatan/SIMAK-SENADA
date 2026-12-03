import { Ticket, SamplingEvaluation, CalibrationRecord } from '../types';

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'];

// Strict in-memory caching for Google Drive OAuth access token (never persisted to localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export const initDriveAuth = (
  onAuthSuccess?: (user: { email?: string; displayName?: string; photoURL?: string }, token: string) => void,
  onAuthFailure?: (user: null) => void
) => {
  if (cachedAccessToken) {
    onAuthSuccess?.({ email: 'alexandernorpa@gmail.com', displayName: 'Alexander Norpa' }, cachedAccessToken);
  } else {
    onAuthFailure?.(null);
  }
  return () => {};
};

export const googleDriveSignIn = async (): Promise<{
  user: { email?: string; displayName?: string; photoURL?: string };
  accessToken: string;
}> => {
  return new Promise((resolve, reject) => {
    isSigningIn = true;
    const clientId = '1091097095883-0m879k3km3q136mv3k6grqipdassnt3e.apps.googleusercontent.com';

    const proceed = () => {
      try {
        const client = (window as any).google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: 'https://www.googleapis.com/auth/drive.file',
          callback: async (response: any) => {
            isSigningIn = false;
            if (response.error) {
              reject(new Error(response.error_description || response.error));
              return;
            }
            if (response.access_token) {
              cachedAccessToken = response.access_token;
              try {
                const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                  headers: { Authorization: `Bearer ${response.access_token}` },
                });
                const userInfo = userRes.ok ? await userRes.json() : {};
                resolve({
                  user: {
                    email: userInfo.email || 'alexandernorpa@gmail.com',
                    displayName: userInfo.name || 'Alexander Norpa',
                    photoURL: userInfo.picture,
                  },
                  accessToken: response.access_token,
                });
              } catch {
                resolve({
                  user: {
                    email: 'alexandernorpa@gmail.com',
                    displayName: 'Alexander Norpa',
                  },
                  accessToken: response.access_token,
                });
              }
            } else {
              reject(new Error('Gagal mendapatkan token akses Google Drive.'));
            }
          },
        });
        client.requestAccessToken({ prompt: 'select_account' });
      } catch (err: any) {
        isSigningIn = false;
        reject(err);
      }
    };

    if (!(window as any).google?.accounts?.oauth2) {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => proceed();
      script.onerror = () => {
        isSigningIn = false;
        reject(new Error('Gagal memuat pustaka Google Identity Services.'));
      };
      document.head.appendChild(script);
    } else {
      proceed();
    }
  });
};

export const getDriveAccessToken = (): string | null => cachedAccessToken;

export const clearDriveAccessToken = () => {
  cachedAccessToken = null;
};

export const googleDriveSignOut = async (): Promise<void> => {
  if (cachedAccessToken && (window as any).google?.accounts?.oauth2) {
    try {
      (window as any).google.accounts.oauth2.revoke(cachedAccessToken, () => {});
    } catch {}
  }
  cachedAccessToken = null;
};

export interface DriveSyncedPayload {
  version: number;
  updatedAt: string;
  sourceUrl: string;
  syncedBy?: string;
  tickets: Ticket[];
  evaluations?: SamplingEvaluation[];
  calibrations?: CalibrationRecord[];
}

const DRIVE_SYNC_FILENAME = 'senada_cloud_data.json';
const LEGACY_DRIVE_SYNC_FILENAME = 'senada_synced_tickets.json';

async function ensureAnyoneReaderPermission(accessToken: string, fileId: string): Promise<void> {
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.warn('Google Drive permission notice:', res.status, errText);
    }
  } catch (err) {
    console.warn('Google Drive permission error:', err);
  }
}

export async function saveSyncedDataToDrive(
  accessToken: string,
  payload: DriveSyncedPayload,
  existingFileId?: string
): Promise<{ fileId: string; fileName: string; webViewLink?: string }> {
  const metadata = {
    name: DRIVE_SYNC_FILENAME,
    mimeType: 'application/json',
    description: 'Penyimpanan data tiket, hasil sampling QA, dan hasil kalibrasi mutu aplikasi SENADA.',
  };

  const jsonBody = JSON.stringify(payload);
  const boundary = `senada_drive_boundary_${Date.now()}`;
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonBody}\r\n` +
    `--${boundary}--`;

  let targetFileId = existingFileId?.trim() || '';

  // If no existingFileId provided, check if an app-created file already exists (new or legacy filename)
  if (!targetFileId) {
    try {
      const listRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
          `(name='${DRIVE_SYNC_FILENAME}' or name='${LEGACY_DRIVE_SYNC_FILENAME}') and trashed=false`
        )}&fields=files(id,name,webViewLink)&pageSize=1`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (listRes.ok) {
        const listJson = await listRes.json();
        if (Array.isArray(listJson?.files) && listJson.files[0]?.id) {
          targetFileId = listJson.files[0].id;
        }
      }
    } catch {
      // proceed to create new file
    }
  }

  // Try PATCH update when targetFileId exists
  if (targetFileId) {
    const patchRes = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        targetFileId
      )}?uploadType=multipart&fields=id,name,webViewLink`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      }
    );

    if (patchRes.ok) {
      const updated = await patchRes.json();
      await ensureAnyoneReaderPermission(accessToken, updated.id);
      return {
        fileId: updated.id,
        fileName: updated.name || DRIVE_SYNC_FILENAME,
        webViewLink: updated.webViewLink,
      };
    }
    // If file was deleted or inaccessible, fall through to create a new file
  }

  const createRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    }
  );

  if (!createRes.ok) {
    const errBody = await createRes.text().catch(() => '');
    if (createRes.status === 401) {
      cachedAccessToken = null;
      throw new Error('Sesi Google Drive telah berakhir. Silakan klik "Sign in with Google" kembali.');
    }
    throw new Error(`Gagal menyimpan data ke Google Drive (HTTP ${createRes.status}): ${errBody || createRes.statusText}`);
  }

  const created = await createRes.json();
  await ensureAnyoneReaderPermission(accessToken, created.id);
  return {
    fileId: created.id,
    fileName: created.name || DRIVE_SYNC_FILENAME,
    webViewLink: created.webViewLink,
  };
}

export async function downloadSyncedDataFromDrive(
  fileId: string,
  accessToken?: string | null
): Promise<{
  tickets: Ticket[];
  evaluations?: SamplingEvaluation[];
  calibrations?: CalibrationRecord[];
  updatedAt?: string;
  sourceUrl?: string;
}> {
  if (!fileId || !fileId.trim()) {
    throw new Error('ID file Google Drive tidak ditemukan.');
  }

  let rawText = '';

  // 1. Direct Drive API if the current user has an active Drive OAuth token
  if (accessToken) {
    try {
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (res.ok) {
        rawText = await res.text();
      }
    } catch {
      // fall back to public proxy
    }
  }

  // 2. Backend server proxy (works across all devices, IPs, and different SENADA users without requiring Google Sign-In)
  if (!rawText) {
    try {
      const proxyRes = await fetch(`/api/proxy-drive?fileId=${encodeURIComponent(fileId)}`);
      if (proxyRes.ok) {
        const json = await proxyRes.json();
        if (json?.success && typeof json.content === 'string') {
          rawText = json.content;
        }
      }
    } catch {
      // fall back to CORS proxy for static deployments
    }
  }

  // 3. Direct Google Drive public download links (when file is shared with anyone reader)
  if (!rawText) {
    const directDownloadUrls = [
      `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`,
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`,
    ];
    for (const url of directDownloadUrls) {
      if (rawText) break;
      try {
        const res = await fetch(url, { redirect: 'follow' });
        const text = await res.text();
        if (res.ok && text.trim() && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
          rawText = text;
        }
      } catch {
        // try next
      }
    }
  }

  // 4. Static/Netlify CORS proxies fallback for cross-IP access
  if (!rawText) {
    const driveDownloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
    const corsProxies = [
      `https://api.allorigins.win/raw?url=${encodeURIComponent(driveDownloadUrl)}`,
      `https://corsproxy.io/?url=${encodeURIComponent(driveDownloadUrl)}`,
      `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(driveDownloadUrl)}`,
    ];
    for (const url of corsProxies) {
      if (rawText) break;
      try {
        const res = await fetch(url);
        const text = await res.text();
        if (res.ok && text.trim() && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
          rawText = text;
        }
      } catch {
        // try next
      }
    }
  }

  if (!rawText || !rawText.trim()) {
    throw new Error(
      'Gagal mengunduh data sinkron dari Google Drive. Pastikan file telah disimpan dengan izin pembaca publik atau hubungkan akun Google.'
    );
  }

  const parsed = JSON.parse(rawText);
  if (Array.isArray(parsed)) {
    return { tickets: parsed as Ticket[] };
  }
  if (
    parsed &&
    (Array.isArray(parsed.tickets) ||
      Array.isArray(parsed.evaluations) ||
      Array.isArray(parsed.calibrations))
  ) {
    return {
      tickets: Array.isArray(parsed.tickets) ? (parsed.tickets as Ticket[]) : [],
      evaluations: Array.isArray(parsed.evaluations)
        ? (parsed.evaluations as SamplingEvaluation[])
        : undefined,
      calibrations: Array.isArray(parsed.calibrations)
        ? (parsed.calibrations as CalibrationRecord[])
        : undefined,
      updatedAt: parsed.updatedAt,
      sourceUrl: parsed.sourceUrl,
    };
  }

  throw new Error('Format file Google Drive tidak valid.');
}

export async function deleteSyncedFileFromDrive(accessToken: string, fileId: string): Promise<void> {
  if (!fileId) return;
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok && res.status !== 404) {
    if (res.status === 401) {
      cachedAccessToken = null;
      throw new Error('Sesi Google Drive telah berakhir. Silakan masuk kembali dengan Google.');
    }
    throw new Error(`Gagal menghapus file Google Drive (HTTP ${res.status}).`);
  }
}
