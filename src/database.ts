import {
  LEGACY_STORAGE_KEY,
  STORAGE_KEY,
  emptyData,
  normalizeData,
} from './store';
import { isTutorialMode } from './tutorial-mode';
import type { AppData, ReceiptRecord } from './types';

const DB_NAME = 'viks-weekly-report-tool';
const DB_VERSION = 2;
const DATA_STORE = 'data';
const RECEIPTS_STORE = 'receipts';
const APP_RECORD_KEY = 'app';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('The local database is not available in this environment.'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Version 1 already had the receipts store; version 2 adds the app data store.
      if (!db.objectStoreNames.contains(RECEIPTS_STORE)) {
        db.createObjectStore(RECEIPTS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(DATA_STORE)) {
        db.createObjectStore(DATA_STORE);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Could not open the local database.'));
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(
        new Error('The local database is blocked by another tab. Close it and try again.'),
      );
    };
  });
  return dbPromise;
}

function runTransaction<T>(
  storeNames: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction, setResult: (value: T) => void) => void,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        let result!: T;
        const tx = db.transaction(storeNames, mode);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error ?? new Error('The local database request failed.'));
        tx.onabort = () => reject(tx.error ?? new Error('The local database request was aborted.'));
        try {
          run(tx, (value) => {
            result = value;
          });
        } catch (error) {
          try {
            tx.abort();
          } catch {
            /* ignore */
          }
          reject(error);
        }
      }),
  );
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Serialises writes so rapid edits are persisted in order and the last change wins. */
let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite(operation: () => Promise<void>): Promise<void> {
  const result = writeQueue.then(operation);
  writeQueue = result.catch(() => undefined);
  return result;
}

/** Wait until every queued app-data write has been committed. */
function flushDatabaseWrites(): Promise<void> {
  return writeQueue;
}

function isReceiptRecord(value: unknown): value is ReceiptRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<ReceiptRecord>;
  return typeof record.id === 'string' && typeof record.dataUrl === 'string';
}

function readAppDataRecord(): Promise<unknown> {
  return runTransaction<unknown>([DATA_STORE], 'readonly', (tx, setResult) => {
    const request = tx.objectStore(DATA_STORE).get(APP_RECORD_KEY);
    request.onsuccess = () => setResult(request.result);
  });
}

function writeAppDataRecord(data: AppData): Promise<void> {
  return runTransaction<void>([DATA_STORE], 'readwrite', (tx, setResult) => {
    tx.objectStore(DATA_STORE).put(data, APP_RECORD_KEY);
    setResult(undefined);
  });
}

/** Persist the app state in the database (queued behind earlier saves). */
export function saveAppData(data: AppData): Promise<void> {
  const snapshot = cloneJson(data);
  return enqueueWrite(() => writeAppDataRecord(snapshot));
}

export interface LoadedDatabaseData {
  data: AppData;
  migratedFromLocalStorage: boolean;
}

/**
 * Load the app state from IndexedDB. On first run after upgrading from the
 * localStorage version, the old data is imported into the database and the
 * old localStorage keys are removed.
 */
export async function loadDatabaseData(): Promise<LoadedDatabaseData> {
  const stored = await readAppDataRecord();
  if (stored !== undefined) {
    return { data: normalizeData(stored), migratedFromLocalStorage: false };
  }

  let legacy: AppData | null = null;
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (raw) legacy = normalizeData(JSON.parse(raw));
  } catch (error) {
    console.warn('Could not read data from the old browser storage', error);
  }

  const data = legacy ?? emptyData();
  await saveAppData(data);
  if (legacy) {
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      /* the data is already in the database */
    }
  }
  return { data, migratedFromLocalStorage: legacy !== null };
}

/**
 * Replace the entire database contents (app data + receipt images) in a single
 * transaction. Used when importing a backup or clearing all data.
 */
export function replaceDatabaseData(data: AppData, receipts: ReceiptRecord[]): Promise<void> {
  const dataSnapshot = cloneJson(data);
  const receiptSnapshots = cloneJson(receipts);
  return enqueueWrite(() =>
    runTransaction<void>([DATA_STORE, RECEIPTS_STORE], 'readwrite', (tx, setResult) => {
      tx.objectStore(DATA_STORE).put(dataSnapshot, APP_RECORD_KEY);
      const receiptStore = tx.objectStore(RECEIPTS_STORE);
      receiptStore.clear();
      for (const receipt of receiptSnapshots) receiptStore.put(receipt);
      setResult(undefined);
    }),
  );
}

export interface DatabaseSnapshot {
  data: unknown;
  receipts: ReceiptRecord[];
}

/** Read everything from the database for a backup, after pending writes finish. */
export async function readDatabaseSnapshot(): Promise<DatabaseSnapshot> {
  await flushDatabaseWrites();
  return runTransaction<DatabaseSnapshot>(
    [DATA_STORE, RECEIPTS_STORE],
    'readonly',
    (tx, setResult) => {
      let dataValue: unknown;
      let receiptValues: unknown = [];
      let dataDone = false;
      let receiptsDone = false;
      const finish = () => {
        if (!dataDone || !receiptsDone) return;
        setResult({
          data: dataValue,
          receipts: Array.isArray(receiptValues)
            ? receiptValues.filter(isReceiptRecord)
            : [],
        });
      };
      const dataRequest = tx.objectStore(DATA_STORE).get(APP_RECORD_KEY);
      dataRequest.onsuccess = () => {
        dataValue = dataRequest.result;
        dataDone = true;
        finish();
      };
      const receiptsRequest = tx.objectStore(RECEIPTS_STORE).getAll();
      receiptsRequest.onsuccess = () => {
        receiptValues = receiptsRequest.result;
        receiptsDone = true;
        finish();
      };
    },
  );
}

export function putReceipt(record: ReceiptRecord): Promise<void> {
  if (isTutorialMode()) {
    return import('./tutorial-receipts').then(({ putTutorialReceipt }) => {
      putTutorialReceipt(record);
    });
  }
  const snapshot = cloneJson(record);
  return enqueueWrite(() =>
    runTransaction<void>([RECEIPTS_STORE], 'readwrite', (tx, setResult) => {
      tx.objectStore(RECEIPTS_STORE).put(snapshot);
      setResult(undefined);
    }),
  );
}

export async function getReceipt(id: string): Promise<ReceiptRecord | undefined> {
  if (isTutorialMode()) {
    const { getTutorialReceipt } = await import('./tutorial-receipts');
    return getTutorialReceipt(id);
  }
  return runTransaction<ReceiptRecord | undefined>([RECEIPTS_STORE], 'readonly', (tx, setResult) => {
    const request = tx.objectStore(RECEIPTS_STORE).get(id);
    request.onsuccess = () => {
      const value: unknown = request.result;
      setResult(isReceiptRecord(value) ? value : undefined);
    };
  });
}

/** Fetch several receipts at once. Missing ids are simply absent from the map. */
export async function getReceipts(ids: string[]): Promise<Map<string, ReceiptRecord>> {
  if (isTutorialMode()) {
    const { getTutorialReceipts } = await import('./tutorial-receipts');
    return getTutorialReceipts(ids);
  }
  const unique = [...new Set(ids)];
  const map = new Map<string, ReceiptRecord>();
  if (unique.length === 0) return map;
  return runTransaction<Map<string, ReceiptRecord>>([RECEIPTS_STORE], 'readonly', (tx, setResult) => {
    const store = tx.objectStore(RECEIPTS_STORE);
    for (const id of unique) {
      const request = store.get(id);
      request.onsuccess = () => {
        const value: unknown = request.result;
        if (isReceiptRecord(value)) map.set(value.id, value);
      };
    }
    setResult(map);
  });
}

export async function getAllReceipts(): Promise<ReceiptRecord[]> {
  return runTransaction<ReceiptRecord[]>([RECEIPTS_STORE], 'readonly', (tx, setResult) => {
    const request = tx.objectStore(RECEIPTS_STORE).getAll();
    request.onsuccess = () => {
      const value: unknown = request.result;
      setResult(Array.isArray(value) ? value.filter(isReceiptRecord) : []);
    };
  });
}

export function deleteReceipts(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return Promise.resolve();
  if (isTutorialMode()) {
    return import('./tutorial-receipts').then(({ deleteTutorialReceipts }) => {
      deleteTutorialReceipts(unique);
    });
  }
  return enqueueWrite(() =>
    runTransaction<void>([RECEIPTS_STORE], 'readwrite', (tx, setResult) => {
      const store = tx.objectStore(RECEIPTS_STORE);
      for (const id of unique) store.delete(id);
      setResult(undefined);
    }),
  );
}

export { APP_RECORD_KEY, DATA_STORE, DB_NAME, DB_VERSION, RECEIPTS_STORE };
