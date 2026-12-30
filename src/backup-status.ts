import type { DriveState } from './drive-backup';

export type BackupStatusTone = 'idle' | 'due' | 'busy' | 'done' | 'paused';

export interface BackupStatusDisplay {
  /** Full visible label on wider top bars. */
  text: string;
  /** Compact visible label used on narrow screens. */
  shortText: string;
  /** Longer description for title and accessibility labels. */
  title: string;
  tone: BackupStatusTone;
}

function parseBackupDate(value?: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatBackupDateTime(value?: string | null): string {
  const date = parseBackupDate(value);
  if (!date) return '';
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFullBackupDateTime(value?: string | null): string {
  const date = parseBackupDate(value);
  if (!date) return '';
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function shouldBackUpBeforeReport(
  state: Pick<DriveState, 'connected' | 'pending' | 'backingUp'>,
  options: { offline: boolean; tutorial?: boolean; hasPassword: boolean },
): boolean {
  if (options.offline || options.tutorial || !options.hasPassword) return false;
  return state.connected === true && state.pending && !state.backingUp;
}

export function getBackupStatusDisplay(
  state: Pick<
    DriveState,
    'connected' | 'lastBackupAt' | 'automaticModified' | 'pending' | 'backingUp' | 'conflict'
  >,
  recentlyBackedUp = false,
): BackupStatusDisplay {
  const stamp = state.lastBackupAt || state.automaticModified || '';
  const dateTime = formatBackupDateTime(stamp);
  const fullTime = formatFullBackupDateTime(stamp);

  if (state.backingUp) {
    return {
      text: 'Backing up…',
      shortText: 'Backing up…',
      title: 'Backup in progress',
      tone: 'busy',
    };
  }
  if (state.conflict) {
    return {
      text: 'Backup paused',
      shortText: 'Backup paused',
      title: 'Backup paused — open the backup menu to review the conflict',
      tone: 'paused',
    };
  }
  if (state.connected === false) {
    return {
      text: 'Backup paused',
      shortText: 'Backup paused',
      title: 'Google Drive is not connected — open the backup menu to reconnect',
      tone: 'paused',
    };
  }
  if (state.pending) {
    return {
      text: 'Backup due',
      shortText: 'Backup due',
      title: 'Backup due — uploads about a minute after your last change',
      tone: 'due',
    };
  }
  if (recentlyBackedUp) {
    return {
      text: 'Backed up',
      shortText: 'Backed up',
      title: fullTime ? `Backup completed at ${fullTime}` : 'Backup completed',
      tone: 'done',
    };
  }
  if (dateTime) {
    return {
      text: `Last backup ${dateTime}`,
      shortText: dateTime,
      title: `Last backup: ${fullTime || dateTime}`,
      tone: 'idle',
    };
  }
  if (state.connected === null) {
    return {
      text: 'Checking backup…',
      shortText: 'Checking…',
      title: 'Checking backup status',
      tone: 'idle',
    };
  }
  return {
    text: 'No backup yet',
    shortText: 'No backup yet',
    title: 'No backup has been uploaded to Google Drive yet',
    tone: 'idle',
  };
}
