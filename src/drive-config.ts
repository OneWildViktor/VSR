/** Cloudflare Worker that brokers Google OAuth tokens for Drive backups. */
const configuredDriveAuthBase = (import.meta.env.VITE_DRIVE_AUTH_BASE ?? '').trim();
export const DRIVE_AUTH_BASE = (
  configuredDriveAuthBase || 'https://vsr-auth.example.com'
).replace(/\/+$/, '');
/** Same-origin API/Gateway base; falls back to DRIVE_AUTH_BASE for local dev. */
const configuredDriveAuthApiBase = (import.meta.env.VITE_DRIVE_AUTH_API_BASE ?? '').trim();
export const DRIVE_AUTH_API_BASE = (configuredDriveAuthApiBase || DRIVE_AUTH_BASE).replace(
  /\/+$/,
  '',
);

export const DRIVE_BACKUP_FOLDER = 'VSR Backups';
export const DRIVE_AUTO_BACKUP_FILENAME = 'automatic-backup.zip';
export const DRIVE_SAVED_REPORTS_FOLDER = 'Saved reports';
