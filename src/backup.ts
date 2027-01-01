import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import { normalizeData, normalizeReceiptRecord } from './store';
import type { AppData, ReceiptRecord } from './types';

export const BACKUP_APP_ID = 'viks-weekly-report-tool';
export const LEGACY_BACKUP_APP_ID = 'store-report';
export const BACKUP_VERSION = 4;
/** Backup envelope versions this build can still import. */
const SUPPORTED_BACKUP_VERSIONS = [2, 3, 4];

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
const MAX_ARCHIVE_ENTRY_BYTES = 250_000_000;
const MAX_ARCHIVE_TOTAL_BYTES = 500_000_000;
const AES_256_STRENGTH = 3 as const;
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

/**
 * Build a self-contained AES-256 encrypted backup archive (.zip):
 *   backup.json      – app data + image manifest (without the PDF password)
 *   images/0001.jpg  – receipt photos / attachments as binary files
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

  const files: Record<string, Uint8Array> = {};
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

  const writer = new ZipWriter(new Uint8ArrayWriter());
  const entryOptions = {
    password: encryptionPassword,
    encryptionStrength: AES_256_STRENGTH,
    level: 6,
  };
  await writer.add(
    'backup.json',
    new Uint8ArrayReader(textEncoder.encode(JSON.stringify(manifest, null, 2))),
    entryOptions,
  );
  for (const [filename, bytes] of Object.entries(files)) {
    await writer.add(filename, new Uint8ArrayReader(bytes), entryOptions);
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

async function readZipEntries(
  bytes: Uint8Array,
  password?: string,
): Promise<Record<string, Uint8Array>> {
  const reader = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    const zipEntries = await reader.getEntries();
    const files: Record<string, Uint8Array> = {};
    let totalBytes = 0;
    for (const entry of zipEntries) {
      if (entry.directory) continue;
      if (entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES) {
        throw new Error('That backup archive contains an entry that is too large.');
      }
      totalBytes += entry.uncompressedSize;
      if (totalBytes > MAX_ARCHIVE_TOTAL_BYTES) {
        throw new Error('That backup archive is too large when unpacked.');
      }
      if (entry.encrypted && !password) {
        throw new Error('File contains encrypted entry');
      }
      const data = await entry.getData(
        new Uint8ArrayWriter(),
        entry.encrypted ? { password } : undefined,
      );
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
    return entries.some((entry) => entry.encrypted);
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

async function parseZipBackup(bytes: Uint8Array, password = ''): Promise<ImportedBackup> {
  const archivePassword = password.trim();
  let entries: Record<string, Uint8Array>;
  try {
    entries = await readZipEntries(bytes, archivePassword || undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'Invalid password') {
      throw new Error('That encryption password is incorrect.');
    }
    if (message === 'File contains encrypted entry') {
      throw new Error('That backup is encrypted. Enter its encryption password to import it.');
    }
    if (
      message === 'That backup archive contains an entry that is too large.' ||
      message === 'That backup archive is too large when unpacked.'
    ) {
      throw new Error(message);
    }
    throw new Error('That backup archive could not be read.');
  }

  const manifestBytes = entries['backup.json'];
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
      if (!mime || !imageBytes || imageBytes.length === 0 || imageBytes.length > MAX_RECEIPT_BYTES) {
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
 * Parse a backup file: either the current ZIP archive or an older JSON backup.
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
