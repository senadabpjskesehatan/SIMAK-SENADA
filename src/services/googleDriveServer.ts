import {
  User,
  Indicator,
  Ticket,
  SamplingEvaluation,
  CalibrationRecord,
  GoogleSheetConfig,
  DriveServerFileName,
  DriveServerFileSummary,
  DriveServerMetadata,
} from '../types';
import { formatJakartaTime } from '../utils/dateUtils';

export const DRIVE_SERVER_FOLDER_NAME = 'SENADA_SERVER_DATA';
export const MASTER_DRIVE_EMAIL = 'alexandernorpa@gmail.com';

export const DRIVE_SERVER_FILE_NAMES: readonly DriveServerFileName[] = [
  'senada_server_config.json',
  'senada_tickets.json',
  'senada_evaluations.json',
  'senada_calibrations.json',
] as const;

export interface DriveApiFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface DriveServerDiscoveryResult {
  folder: DriveApiFileMeta | null;
  files: Partial<Record<DriveServerFileName, DriveApiFileMeta>>;
  allFiles: DriveApiFileMeta[];
}

export interface DriveServerSnapshotInput {
  version: number;
  lastUpdated?: string;
  users: User[];
  indicators: Indicator[];
  tickets: Ticket[];
  evaluations: SamplingEvaluation[];
  calibrations: CalibrationRecord[];
  sheetConfig: GoogleSheetConfig;
  deletedEvaluationIds?: string[];
}

export class DriveAuthExpiredError extends Error {
  constructor(message = 'Sesi akses Google Drive telah kedaluwarsa. Silakan masuk kembali dengan Google.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

async function driveFetch(url: string, accessToken: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new DriveAuthExpiredError();
  }
  return res;
}

async function parseDriveError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return fallback;
    const json = JSON.parse(text);
    const msg = String(json?.error?.message || fallback);
    if (
      msg.toLowerCase().includes('insufficient authentication scopes') ||
      msg.toLowerCase().includes('insufficient permission')
    ) {
      return 'Izin akses Google Drive belum lengkap atau belum dicentang saat login. Silakan putuskan koneksi lalu klik Hubungkan kembali dan pastikan izin Google Drive dicentang.';
    }
    return msg;
  } catch {
    return fallback;
  }
}

export class DriveMasterAccountMismatchError extends Error {
  detectedEmail?: string;
  constructor(detectedEmail?: string) {
    super(
      `Akses server Google Drive hanya diizinkan menggunakan akun pusat ${MASTER_DRIVE_EMAIL}` +
        (detectedEmail ? ` (terdeteksi: ${detectedEmail}).` : '.')
    );
    this.name = 'DriveMasterAccountMismatchError';
    this.detectedEmail = detectedEmail;
  }
}

export async function verifyDriveMasterAccount(accessToken: string): Promise<{
  email: string;
  displayName?: string;
}> {
  let email = '';
  let displayName: string | undefined;
  let grantedScopes = '';

  // 1. Check tokeninfo first to validate token, expiry, email, and granted scopes without needing broad Drive scopes
  const tokenInfoRes = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
  );
  if (tokenInfoRes.status === 400 || tokenInfoRes.status === 401) {
    throw new DriveAuthExpiredError();
  }
  if (tokenInfoRes.ok) {
    const info = await tokenInfoRes.json();
    if (info?.error) {
      throw new DriveAuthExpiredError();
    }
    if (info?.email && String(info.email_verified) !== 'false') {
      email = String(info.email).trim().toLowerCase();
    }
    grantedScopes = String(info?.scope || '');
  }

  // 2. Fallback / enrich displayName via OIDC userinfo endpoint (works with standard openid/email/profile scopes)
  if (!email || !displayName) {
    const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (userInfoRes.status === 401) {
      throw new DriveAuthExpiredError();
    }
    if (userInfoRes.ok) {
      const profile = await userInfoRes.json();
      if (!email && profile?.email) {
        email = String(profile.email).trim().toLowerCase();
      }
      if (!displayName && profile?.name) {
        displayName = String(profile.name).trim();
      }
    }
  }

  if (!email) {
    throw new Error(
      'Gagal memverifikasi email akun Google. Pastikan izin profil/email dan Google Drive dicentang saat login.'
    );
  }
  if (email !== MASTER_DRIVE_EMAIL) {
    throw new DriveMasterAccountMismatchError(email);
  }

  if (grantedScopes) {
    const scopeSet = new Set(grantedScopes.split(/\s+/).filter(Boolean));
    const hasDriveScope =
      scopeSet.has('https://www.googleapis.com/auth/drive.file') ||
      scopeSet.has('https://www.googleapis.com/auth/drive');
    if (!hasDriveScope) {
      throw new Error(
        'Izin akses Google Drive belum dicentang saat login. Silakan klik Hubungkan kembali lalu centang izin Google Drive.'
      );
    }
  }

  return {
    email,
    displayName,
  };
}

export async function discoverDriveServer(accessToken: string): Promise<DriveServerDiscoveryResult> {
  const folderQuery = `mimeType = 'application/vnd.google-apps.folder' and name = '${DRIVE_SERVER_FOLDER_NAME}' and trashed = false`;
  const folderParams = new URLSearchParams({
    q: folderQuery,
    fields: 'files(id,name,mimeType,modifiedTime,webViewLink)',
    orderBy: 'modifiedTime desc',
    pageSize: '10',
  });

  const folderRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?${folderParams.toString()}`,
    accessToken
  );
  if (!folderRes.ok) {
    throw new Error(await parseDriveError(folderRes, 'Gagal memeriksa folder server di Google Drive.'));
  }

  const folderData = await folderRes.json();
  const folder: DriveApiFileMeta | null =
    Array.isArray(folderData?.files) && folderData.files.length > 0 ? folderData.files[0] : null;

  if (!folder) {
    return { folder: null, files: {}, allFiles: [] };
  }

  const fileQuery = `'${folder.id}' in parents and trashed = false`;
  const fileParams = new URLSearchParams({
    q: fileQuery,
    fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)',
    orderBy: 'modifiedTime desc',
    pageSize: '50',
  });

  const filesRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?${fileParams.toString()}`,
    accessToken
  );
  if (!filesRes.ok) {
    throw new Error(await parseDriveError(filesRes, 'Gagal membaca daftar file di folder server Google Drive.'));
  }

  const filesData = await filesRes.json();
  const allFiles: DriveApiFileMeta[] = Array.isArray(filesData?.files) ? filesData.files : [];
  const files: Partial<Record<DriveServerFileName, DriveApiFileMeta>> = {};

  for (const f of allFiles) {
    if (DRIVE_SERVER_FILE_NAMES.includes(f.name as DriveServerFileName) && !files[f.name as DriveServerFileName]) {
      files[f.name as DriveServerFileName] = f;
    }
  }

  return { folder, files, allFiles };
}

function buildPayloadForFile(
  fileName: DriveServerFileName,
  snapshot: DriveServerSnapshotInput,
  nowStr: string
): unknown {
  switch (fileName) {
    case 'senada_server_config.json':
      return {
        app: 'SENADA_BPJS',
        schemaVersion: 1,
        version: snapshot.version || 1,
        lastUpdated: nowStr,
        users: snapshot.users,
        indicators: snapshot.indicators,
        sheetConfig: snapshot.sheetConfig,
        deletedEvaluationIds: snapshot.deletedEvaluationIds || [],
      };
    case 'senada_tickets.json':
      return {
        version: snapshot.version || 1,
        lastUpdated: nowStr,
        totalCount: snapshot.tickets.length,
        tickets: snapshot.tickets,
      };
    case 'senada_evaluations.json':
      return {
        version: snapshot.version || 1,
        lastUpdated: nowStr,
        totalCount: snapshot.evaluations.length,
        evaluations: snapshot.evaluations,
      };
    case 'senada_calibrations.json':
      return {
        version: snapshot.version || 1,
        lastUpdated: nowStr,
        totalCount: snapshot.calibrations.length,
        calibrations: snapshot.calibrations,
      };
  }
}

async function createJsonFileInFolder(
  accessToken: string,
  folderId: string,
  fileName: DriveServerFileName,
  payload: unknown
): Promise<DriveApiFileMeta> {
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    parents: [folderId],
    description: `SENADA Server Data File (${fileName})`,
  };
  const boundary = `senada_boundary_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(payload)}\r\n` +
    `--${boundary}--`;

  const res = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink',
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) {
    throw new Error(await parseDriveError(res, `Gagal membuat file ${fileName} di Google Drive.`));
  }
  return await res.json();
}

async function updateJsonFileInDrive(
  accessToken: string,
  fileId: string,
  fileName: DriveServerFileName,
  payload: unknown
): Promise<DriveApiFileMeta> {
  const res = await driveFetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,mimeType,size,modifiedTime,webViewLink`,
    accessToken,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    throw new Error(await parseDriveError(res, `Gagal memperbarui file ${fileName} di Google Drive.`));
  }
  return await res.json();
}

function buildMetadataSummary(
  discovery: DriveServerDiscoveryResult,
  snapshot: DriveServerSnapshotInput,
  accountEmail?: string,
  syncedAt?: string,
  syncedServerVersion?: number
): DriveServerMetadata {
  const counts: Record<DriveServerFileName, number> = {
    'senada_server_config.json': snapshot.users.length + snapshot.indicators.length,
    'senada_tickets.json': snapshot.tickets.length,
    'senada_evaluations.json': snapshot.evaluations.length,
    'senada_calibrations.json': snapshot.calibrations.length,
  };
  const files: DriveServerFileSummary[] = DRIVE_SERVER_FILE_NAMES.flatMap((name) => {
    const meta = discovery.files[name];
    if (!meta) return [];
    return [
      {
        name,
        fileId: meta.id,
        sizeBytes: meta.size ? Number(meta.size) : undefined,
        modifiedTime: meta.modifiedTime,
        webViewLink: meta.webViewLink,
        recordCount: counts[name],
      },
    ];
  });

  return {
    folderId: discovery.folder?.id || '',
    folderName: discovery.folder?.name || DRIVE_SERVER_FOLDER_NAME,
    folderUrl:
      discovery.folder?.webViewLink ||
      (discovery.folder?.id ? `https://drive.google.com/drive/folders/${discovery.folder.id}` : undefined),
    accountEmail,
    lastSyncedAt: syncedAt || formatJakartaTime(new Date()),
    ...(typeof syncedServerVersion === 'number' ? { syncedServerVersion } : {}),
    files,
  };
}

export async function createDriveServerFolderAndFiles(
  accessToken: string,
  snapshot: DriveServerSnapshotInput,
  accountEmail?: string,
  existingFolder?: DriveApiFileMeta | null,
  existingFiles?: Partial<Record<DriveServerFileName, DriveApiFileMeta>>,
  syncedServerVersion?: number
): Promise<{ discovery: DriveServerDiscoveryResult; metadata: DriveServerMetadata }> {
  let folder = existingFolder || null;
  if (!folder) {
    const createFolderRes = await driveFetch(
      'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,modifiedTime,webViewLink',
      accessToken,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({
          name: DRIVE_SERVER_FOLDER_NAME,
          mimeType: 'application/vnd.google-apps.folder',
          description: 'Folder Server Database SENADA (Tiket, Evaluasi Sampling, Kalibrasi, User & Indikator)',
        }),
      }
    );
    if (!createFolderRes.ok) {
      throw new Error(await parseDriveError(createFolderRes, 'Gagal membuat folder server di Google Drive.'));
    }
    folder = await createFolderRes.json();
  }

  const nowStr = formatJakartaTime(new Date());
  const nextFiles: Partial<Record<DriveServerFileName, DriveApiFileMeta>> = { ...(existingFiles || {}) };

  await Promise.all(
    DRIVE_SERVER_FILE_NAMES.map(async (fileName) => {
      const payload = buildPayloadForFile(fileName, snapshot, nowStr);
      const existing = nextFiles[fileName];
      const savedMeta = existing
        ? await updateJsonFileInDrive(accessToken, existing.id, fileName, payload)
        : await createJsonFileInFolder(accessToken, folder!.id, fileName, payload);
      nextFiles[fileName] = savedMeta;
    })
  );

  const discovery: DriveServerDiscoveryResult = {
    folder,
    files: nextFiles,
    allFiles: Object.values(nextFiles).filter(Boolean) as DriveApiFileMeta[],
  };
  const metadata = buildMetadataSummary(discovery, snapshot, accountEmail, nowStr, syncedServerVersion);
  return { discovery, metadata };
}

export async function saveServerDbToDrive(
  accessToken: string,
  discovery: DriveServerDiscoveryResult,
  snapshot: DriveServerSnapshotInput,
  targetFiles: DriveServerFileName[] = [...DRIVE_SERVER_FILE_NAMES],
  accountEmail?: string,
  syncedServerVersion?: number
): Promise<{ discovery: DriveServerDiscoveryResult; metadata: DriveServerMetadata }> {
  if (!discovery.folder?.id) {
    return await createDriveServerFolderAndFiles(
      accessToken,
      snapshot,
      accountEmail,
      null,
      undefined,
      syncedServerVersion
    );
  }

  const nowStr = formatJakartaTime(new Date());
  const nextFiles: Partial<Record<DriveServerFileName, DriveApiFileMeta>> = { ...discovery.files };
  const uniqueTargets = Array.from(new Set<DriveServerFileName>(targetFiles));

  await Promise.all(
    uniqueTargets.map(async (fileName) => {
      const payload = buildPayloadForFile(fileName, snapshot, nowStr);
      const existing = nextFiles[fileName];
      const savedMeta = existing
        ? await updateJsonFileInDrive(accessToken, existing.id, fileName, payload)
        : await createJsonFileInFolder(accessToken, discovery.folder!.id, fileName, payload);
      nextFiles[fileName] = savedMeta;
    })
  );

  const updatedDiscovery: DriveServerDiscoveryResult = {
    folder: discovery.folder,
    files: nextFiles,
    allFiles: Object.values(nextFiles).filter(Boolean) as DriveApiFileMeta[],
  };
  const metadata = buildMetadataSummary(
    updatedDiscovery,
    snapshot,
    accountEmail,
    nowStr,
    syncedServerVersion
  );
  return { discovery: updatedDiscovery, metadata };
}

async function downloadJsonFile(accessToken: string, fileId: string, fileName: string): Promise<any> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    accessToken
  );
  if (!res.ok) {
    throw new Error(await parseDriveError(res, `Gagal mengunduh file ${fileName} dari Google Drive.`));
  }
  const text = await res.text();
  if (!text.trim()) return null;
  return JSON.parse(text);
}

export async function loadServerDbFromDrive(
  accessToken: string,
  discovery: DriveServerDiscoveryResult,
  accountEmail?: string,
  syncedServerVersion?: number
): Promise<{
  db: DriveServerSnapshotInput;
  metadata: DriveServerMetadata;
}> {
  if (!discovery.folder?.id) {
    throw new Error('Folder server SENADA_SERVER_DATA belum ditemukan di Google Drive.');
  }

  const [configJson, ticketsJson, evalsJson, calsJson] = await Promise.all([
    discovery.files['senada_server_config.json']
      ? downloadJsonFile(accessToken, discovery.files['senada_server_config.json'].id, 'senada_server_config.json')
      : Promise.resolve(null),
    discovery.files['senada_tickets.json']
      ? downloadJsonFile(accessToken, discovery.files['senada_tickets.json'].id, 'senada_tickets.json')
      : Promise.resolve(null),
    discovery.files['senada_evaluations.json']
      ? downloadJsonFile(accessToken, discovery.files['senada_evaluations.json'].id, 'senada_evaluations.json')
      : Promise.resolve(null),
    discovery.files['senada_calibrations.json']
      ? downloadJsonFile(accessToken, discovery.files['senada_calibrations.json'].id, 'senada_calibrations.json')
      : Promise.resolve(null),
  ]);

  const snapshot: DriveServerSnapshotInput = {
    version: Number(configJson?.version || 1),
    lastUpdated: configJson?.lastUpdated || formatJakartaTime(new Date()),
    users: Array.isArray(configJson?.users) ? configJson.users : [],
    indicators: Array.isArray(configJson?.indicators) ? configJson.indicators : [],
    sheetConfig: configJson?.sheetConfig || {
      url: null,
      autoSync: false,
      totalSyncedRows: Array.isArray(ticketsJson?.tickets) ? ticketsJson.tickets.length : 0,
      status: 'idle',
    },
    deletedEvaluationIds: Array.isArray(configJson?.deletedEvaluationIds)
      ? configJson.deletedEvaluationIds
      : [],
    tickets: Array.isArray(ticketsJson?.tickets) ? ticketsJson.tickets : [],
    evaluations: Array.isArray(evalsJson?.evaluations) ? evalsJson.evaluations : [],
    calibrations: Array.isArray(calsJson?.calibrations) ? calsJson.calibrations : [],
  };

  const metadata = buildMetadataSummary(
    discovery,
    snapshot,
    accountEmail,
    configJson?.lastUpdated || discovery.folder.modifiedTime,
    syncedServerVersion
  );

  return { db: snapshot, metadata };
}

export async function trashDriveServerFolder(accessToken: string, folderId: string): Promise<void> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}`,
    accessToken,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ trashed: true }),
    }
  );
  if (!res.ok) {
    throw new Error(await parseDriveError(res, 'Gagal menghapus folder server di Google Drive.'));
  }
}
