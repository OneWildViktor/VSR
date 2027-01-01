import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import { encryptionPasswordError } from './password-policy';
import { normalizeData, normalizeReceiptRecord } from './store';
import type { AppData, ReceiptRecord } from './types';

export const BACKUP_APP_ID = 'viks-weekly-report-tool';
export const LEGACY_BACKUP_APP_ID = 'store-report';
export const BACKUP_VERSION = 5;
/** Backup envelope versions this build can still import. */
const SUPPORTED_BACKUP_VERSIONS = [2, 3, 4, 5];

export const BACKUP_KDF_ITERATIONS = 600_000;
const BACKUP_KDF_HASH = 'SHA-256';
const BACKUP_KDF_NAME = 'PBKDF2-HMAC-SHA256';
const BACKUP_CIPHER = 'AES-256-GCM';
const ENVELOPE_FILENAME = 'manifest.json';
const BACKUP_MANIFEST_FILENAME = 'backup.json';
const ENCRYPTED_PREFIX = 'encrypted/';
const SALT_BYTES = 32;
const IV_BYTES = 12;
const MIN_KDF_ITERATIONS = 600_000;
const MAX_KDF_ITERATIONS = 2_000_000;
const MAX_ENVELOPE_BYTES = 100_000;

export interface ImportedBackup {
  data: AppData;
  receipts: ReceiptRecord[];
}

interface BackupManifestReceipt {
  id: string;
  name: string;
  createdAt: string;
  mime: string;
  file: string;
}

type SupportedMime = 'image/jpeg' | 'image/png' | 'image/webp';

const MAX_RECEIPT_BYTES = 12_000_000;
const MAX_ARCHIVE_ENTRY_BYTES = 16_000_000;
const MAX_ARCHIVE_TOTAL_BYTES = 50_000_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function decodeReceiptDataUrl(
  dataUrl: string,
): { bytes: Uint8Array; mime: SupportedMime; extension: string } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) return null;
  let mime = match[1].toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') return null;
  const bytes = base64ToBytes(match[2]);
  if (!bytes || bytes.length === 0) return null;
  const extension = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  return { bytes, mime, extension };
}

function normalizeMime(value: unknown): SupportedMime | null {
  if (typeof value !== 'string') return null;
  const mime = value.toLowerCase() === 'image/jpg' ? 'image/jpeg' : value.toLowerCase();
  return mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp' ? mime : null;
}

function webCrypto(): Crypto {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle) {
    throw new Error('Secure encryption is not available in this browser.');
  }
  return cryptoApi;
}

async function deriveBackupKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const cryptoApi = webCrypto();
  const keyMaterial = await cryptoApi.subtle.importKey(
    'raw',
    textEncoder.encode(password) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return cryptoApi.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: BACKUP_KDF_HASH,
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptEntry(key: CryptoKey, entryName: string, bytes: Uint8Array): Promise<Uint8Array> {
  const cryptoApi = webCrypto();
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = new Uint8Array(
    await cryptoApi.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: textEncoder.encode(entryName),
      },
      key,
      bytes as BufferSource,
    ),
  );
  const output = new Uint8Array(iv.length + encrypted.length);
  output.set(iv, 0);
  output.set(encrypted, iv.length);
  return output;
}

async function decryptEntry(
  key: CryptoKey,
  entryName: string,
  payload: Uint8Array,
): Promise<Uint8Array> {
  if (payload.length <= IV_BYTES) throw new Error('INVALID_BACKUP_PASSWORD');
  const iv = payload.subarray(0, IV_BYTES);
  const ciphertext = payload.subarray(IV_BYTES);
  try {
    return new Uint8Array(
      await webCrypto().subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: iv as BufferSource,
          additionalData: textEncoder.encode(entryName) as BufferSource,
        },
        key,
        ciphertext as BufferSource,
      ),
    );
  } catch {
    throw new Error('INVALID_BACKUP_PASSWORD');
  }
}

/**
 * Build a self-contained AES-256-GCM encrypted backup archive (.zip):
 *   manifest.json                 – envelope metadata (KDF salt/iterations, cipher)
 *   encrypted/backup.json         – app data + image manifest (no PDF password)
 *   encrypted/images/0001.jpg     – receipt photos / attachments
 *
 * Every encrypted entry uses a unique IV and AES-GCM authentication, with the
 * entry path bound as additional authenticated data. Legacy v2–v4 backups
 * remain readable by `parseBackupFile`.
 */
export async function buildBackupArchive(
  data: AppData,
  receipts: ReceiptRecord[] = [],
  now = new Date(),
  password = '',
): Promise<Uint8Array> {
  const encryptionPassword = password.trim();
  if (!encryptionPassword) {
    throw new Error('Set an encryption password before exporting a backup.');
  }
  const passwordError = encryptionPasswordError(encryptionPassword);
  if (passwordError) throw new Error(passwordError);

  const files: Record<string, Uint8Array> = Object.create(null);
  const manifestReceipts: BackupManifestReceipt[] = [];

  receipts.forEach((receipt, index) => {
    const normalized = normalizeReceiptRecord(receipt);
    if (!normalized) return;
    const decoded = decodeReceiptDataUrl(normalized.dataUrl);
    if (!decoded) return;
    const file = `images/${String(index + 1).padStart(4, '0')}.${decoded.extension}`;
    files[file] = decoded.bytes;
    manifestReceipts.push({
      id: normalized.id,
      name: normalized.name,
      createdAt: normalized.createdAt,
      mime: decoded.mime,
      file,
    });
  });

  const manifest = {
    app: BACKUP_APP_ID,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    data: {
      ...data,
      settings: { ...data.settings, pdfPassword: '' },
    },
    receipts: manifestReceipts,
  };

  const cryptoApi = webCrypto();
  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_BYTES));
  const key = await deriveBackupKey(encryptionPassword, salt, BACKUP_KDF_ITERATIONS);
  const writer = new ZipWriter(new Uint8ArrayWriter());
  const envelope = {
    app: BACKUP_APP_ID,
    version: BACKUP_VERSION,
    format: 'vsr-encrypted-backup',
    exportedAt: now.toISOString(),
    encryption: {
      cipher: BACKUP_CIPHER,
      kdf: BACKUP_KDF_NAME,
      iterations: BACKUP_KDF_ITERATIONS,
      salt: bytesToBase64(salt),
    },
  };
  await writer.add(
    ENVELOPE_FILENAME,
    new Uint8ArrayReader(textEncoder.encode(JSON.stringify(envelope, null, 2))),
    { level: 6 },
  );

  const addEncrypted = async (name: string, bytes: Uint8Array): Promise<void> => {
    const entryName = `${ENCRYPTED_PREFIX}${name}`;
    const encrypted = await encryptEntry(key, entryName, bytes);
    await writer.add(entryName, new Uint8ArrayReader(encrypted), { level: 0 });
  };
  await addEncrypted(BACKUP_MANIFEST_FILENAME, textEncoder.encode(JSON.stringify(manifest, null, 2)));
  for (const [filename, bytes] of Object.entries(files)) {
    await addEncrypted(filename, bytes);
  }
  return writer.close();
}

function looksLikeZip(bytes: Uint8Array, filename: string): boolean {
  return (
    (bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)) ||
    /\.zip$/i.test(filename)
  );
}

function mapReadError(error: unknown): Error {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Invalid password') {
    return new Error('That encryption password is incorrect.');
  }
  if (message === 'File contains encrypted entry') {
    return new Error('That backup is encrypted. Enter its encryption password to import it.');
  }
  if (
    message === 'That backup archive contains an entry that is too large.' ||
    message === 'That backup archive is too large when unpacked.'
  ) {
    return new Error(message);
  }
  return new Error('That backup archive could not be read.');
}

async function readZipEntries(
  bytes: Uint8Array,
  password?: string,
): Promise<Record<string, Uint8Array>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    const zipEntries = await reader.getEntries();
    const files: Record<string, Uint8Array> = Object.create(null);
    let declaredTotal = 0;
    let loadedTotal = 0;
    for (const entry of zipEntries) {
      if (entry.directory) continue;
      if (entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES) {
        throw new Error('That backup archive contains an entry that is too large.');
      }
      declaredTotal += entry.uncompressedSize;
      if (declaredTotal > MAX_ARCHIVE_TOTAL_BYTES) {
        throw new Error('That backup archive is too large when unpacked.');
      }
      if (entry.encrypted && !password) {
        throw new Error('File contains encrypted entry');
      }
      const data = await entry.getData(
        new Uint8ArrayWriter(),
        entry.encrypted ? { password } : undefined,
      );
      if (data.length > MAX_ARCHIVE_ENTRY_BYTES) {
        throw new Error('That backup archive contains an entry that is too large.');
      }
      loadedTotal += data.length;
      if (loadedTotal > MAX_ARCHIVE_TOTAL_BYTES) {
        throw new Error('That backup archive is too large when unpacked.');
      }
      files[entry.filename] = data;
    }
    return files;
  } finally {
    await reader.close();
  }
}

export async function backupNeedsPassword(
  input: Uint8Array | ArrayBuffer,
  filename = '',
): Promise<boolean> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!looksLikeZip(bytes, filename)) return false;
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    const entries = await reader.getEntries();
    if (entries.some((entry) => entry.encrypted)) return true;
    const envelope = entries.find((entry) => entry.filename === ENVELOPE_FILENAME);
    if (!envelope || envelope.directory || envelope.uncompressedSize > MAX_ENVELOPE_BYTES) {
      return false;
    }
    const data = await envelope.getData(new Uint8ArrayWriter());
    if (data.length > MAX_ENVELOPE_BYTES) return false;
    const parsed: unknown = JSON.parse(textDecoder.decode(data));
    return (
      isRecord(parsed) &&
      parsed.app === BACKUP_APP_ID &&
      parsed.version === BACKUP_VERSION &&
      isRecord(parsed.encryption) &&
      parsed.encryption.cipher === BACKUP_CIPHER &&
      typeof parsed.encryption.salt === 'string'
    );
  } catch {
    return false;
  } finally {
    try {
      await reader.close();
    } catch {
      // Ignore close errors for an unreadable archive; parsing reports the failure.
    }
  }
}

function parseBackupManifestEntries(
  entries: Record<string, Uint8Array>,
  archivePassword: string,
): ImportedBackup {
  const manifestBytes = entries[BACKUP_MANIFEST_FILENAME];
  if (!manifestBytes) throw new Error('That backup archive is missing its backup.json file.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(manifestBytes));
  } catch {
    throw new Error('That backup archive has an invalid backup.json file.');
  }
  if (!isRecord(parsed) || parsed.app !== BACKUP_APP_ID || !isRecord(parsed.data)) {
    throw new Error('That doesn’t look like a Vik’s Store Report backup archive.');
  }
  if (typeof parsed.version !== 'number' || !SUPPORTED_BACKUP_VERSIONS.includes(parsed.version)) {
    throw new Error('That backup was made with a different version of Vik’s Store Report.');
  }

  const data = normalizeData(parsed.data);
  if (archivePassword) {
    // New backups do not contain the password; the archive password is the restored PDF password.
    data.settings = { ...data.settings, pdfPassword: archivePassword };
  }
  const receipts: ReceiptRecord[] = [];
  const seen = new Set<string>();

  if (Array.isArray(parsed.receipts)) {
    for (const raw of parsed.receipts) {
      if (!isRecord(raw)) continue;
      const file = typeof raw.file === 'string' ? raw.file : '';
      const mime = normalizeMime(raw.mime);
      const imageBytes = file ? entries[file] : undefined;
      if (
        !mime ||
        !(imageBytes instanceof Uint8Array) ||
        imageBytes.length === 0 ||
        imageBytes.length > MAX_RECEIPT_BYTES
      ) {
        continue;
      }
      const receipt = normalizeReceiptRecord({
        id: raw.id,
        name: raw.name,
        createdAt: raw.createdAt,
        dataUrl: `data:${mime};base64,${bytesToBase64(imageBytes)}`,
      });
      if (receipt && !seen.has(receipt.id)) {
        receipts.push(receipt);
        seen.add(receipt.id);
      }
    }
  }

  return { data, receipts };
}

async function parseEncryptedEnvelope(
  entries: Record<string, Uint8Array>,
  archivePassword: string,
): Promise<ImportedBackup> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(entries[ENVELOPE_FILENAME]));
  } catch {
    throw new Error('That backup archive has an invalid manifest.json file.');
  }
  if (!isRecord(parsed) || parsed.app !== BACKUP_APP_ID) {
    throw new Error('That doesn’t look like a Vik’s Store Report backup archive.');
  }
  if (parsed.version !== BACKUP_VERSION) {
    throw new Error('That backup was made with a different version of Vik’s Store Report.');
  }
  if (!isRecord(parsed.encryption)) {
    throw new Error('That backup archive has an invalid manifest.json file.');
  }
  const encryption = parsed.encryption;
  const iterations = encryption.iterations;
  const salt = typeof encryption.salt === 'string' ? base64ToBytes(encryption.salt) : null;
  if (
    encryption.cipher !== BACKUP_CIPHER ||
    encryption.kdf !== BACKUP_KDF_NAME ||
    typeof iterations !== 'number' ||
    !Number.isSafeInteger(iterations) ||
    iterations < MIN_KDF_ITERATIONS ||
    iterations > MAX_KDF_ITERATIONS ||
    !salt ||
    salt.length < 16 ||
    salt.length > 64
  ) {
    throw new Error('That backup uses an unsupported encryption format.');
  }
  if (!archivePassword) {
    throw new Error('That backup is encrypted. Enter its encryption password to import it.');
  }

  const key = await deriveBackupKey(archivePassword, salt, iterations);
  const innerEntries: Record<string, Uint8Array> = Object.create(null);
  let totalBytes = 0;
  const encryptedNames = Object.keys(entries).filter((name) => name.startsWith(ENCRYPTED_PREFIX));
  if (!encryptedNames.includes(`${ENCRYPTED_PREFIX}${BACKUP_MANIFEST_FILENAME}`)) {
    throw new Error('That backup archive is missing its backup.json file.');
  }
  for (const entryName of encryptedNames) {
    let plaintext: Uint8Array;
    try {
      plaintext = await decryptEntry(key, entryName, entries[entryName]);
    } catch {
      throw new Error('That encryption password is incorrect.');
    }
    if (plaintext.length > MAX_ARCHIVE_ENTRY_BYTES) {
      throw new Error('That backup archive contains an entry that is too large.');
    }
    totalBytes += plaintext.length;
    if (totalBytes > MAX_ARCHIVE_TOTAL_BYTES) {
      throw new Error('That backup archive is too large when unpacked.');
    }
    const innerName = entryName.slice(ENCRYPTED_PREFIX.length);
    if (!innerName || innerName.startsWith('/') || innerName.includes('..')) continue;
    innerEntries[innerName] = plaintext;
  }
  return parseBackupManifestEntries(innerEntries, archivePassword);
}

async function parseZipBackup(bytes: Uint8Array, password = ''): Promise<ImportedBackup> {
  const archivePassword = password.trim();
  let entries: Record<string, Uint8Array>;
  try {
    entries = await readZipEntries(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message !== 'File contains encrypted entry') throw mapReadError(error);
    if (!archivePassword) {
      throw new Error('That backup is encrypted. Enter its encryption password to import it.');
    }
    try {
      const legacyEntries = await readZipEntries(bytes, archivePassword);
      return parseBackupManifestEntries(legacyEntries, archivePassword);
    } catch (legacyError) {
      if (
        legacyError instanceof Error &&
        (legacyError.message === 'That backup archive has an invalid backup.json file.' ||
          legacyError.message.startsWith('That doesn’t look like') ||
          legacyError.message.startsWith('That backup was made') ||
          legacyError.message.startsWith('That backup archive is missing'))
      ) {
        throw legacyError;
      }
      throw mapReadError(legacyError);
    }
  }
  if (entries[ENVELOPE_FILENAME]) {
    return parseEncryptedEnvelope(entries, archivePassword);
  }
  return parseBackupManifestEntries(entries, archivePassword);
}

/** Older backups were plain JSON files containing base64 image data URLs. */
function parseLegacyJsonBackup(bytes: Uint8Array): ImportedBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(bytes));
  } catch {
    throw new Error(
      'That file isn’t a valid backup. Choose a .zip backup exported by Vik’s Store Report (older .json backups are also accepted).',
    );
  }
  if (!isRecord(parsed)) {
    throw new Error('That doesn’t look like a Vik’s Store Report backup file.');
  }

  // Version 1 backups (from the earlier prototype)
  if (parsed.app === LEGACY_BACKUP_APP_ID && parsed.version === 1 && isRecord(parsed.data)) {
    return { data: normalizeData(parsed.data), receipts: [] };
  }

  if (parsed.app !== BACKUP_APP_ID || !isRecord(parsed.data)) {
    throw new Error('That doesn’t look like a Vik’s Store Report backup file.');
  }
  if (parsed.version !== 2) {
    throw new Error('That backup was made with a different version of Vik’s Store Report.');
  }

  const data = normalizeData(parsed.data);
  const receipts: ReceiptRecord[] = [];
  const seen = new Set<string>();
  if (Array.isArray(parsed.receipts)) {
    for (const raw of parsed.receipts) {
      const receipt = normalizeReceiptRecord(raw);
      if (receipt && !seen.has(receipt.id)) {
        receipts.push(receipt);
        seen.add(receipt.id);
      }
    }
  }
  return { data, receipts };
}

/**
 * Parse a backup file: either the current encrypted ZIP archive or an older JSON backup.
 * Throws an Error with a user-facing message if the file is not valid.
 */
export async function parseBackupFile(
  input: Uint8Array | ArrayBuffer,
  filename = '',
  password = '',
): Promise<ImportedBackup> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return looksLikeZip(bytes, filename)
    ? parseZipBackup(bytes, password)
    : parseLegacyJsonBackup(bytes);
}

/**
 * Try to unlock an encrypted backup with a password already saved on this device.
 * Returns null when no password is available or it does not match the backup.
 */
export async function tryParseEncryptedBackupWithPassword(
  input: Uint8Array | ArrayBuffer,
  filename = '',
  password = '',
): Promise<ImportedBackup | null> {
  if (password.trim() === '') return null;
  try {
    return await parseBackupFile(input, filename, password);
  } catch {
    return null;
  }
}
