import { initializeApp } from 'firebase/app';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
export const configuredProjectId = firebaseConfig.projectId;
export const configuredDatabaseId = firestoreDatabaseId || '(default)';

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
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  return {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    projectId: configuredProjectId,
    databaseId: configuredDatabaseId,
  };
}

export async function testFirestoreConnection(): Promise<{ connected: boolean; error?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { connected: true };
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline') || error?.code === 'unavailable' || error?.code === 'not-found') {
      console.error('Please check your Firebase configuration.', buildFirestoreErrorInfo(error, OperationType.GET, 'test/connection'));
      return { connected: false, error: msg };
    }
    // Permission errors or missing document still mean the backend responded, unless permission-denied
    if (error?.code === 'permission-denied') {
      return { connected: false, error: msg };
    }
    return { connected: true };
  }
}
