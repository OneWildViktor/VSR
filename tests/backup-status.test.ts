import { describe, expect, it } from 'vitest';
import { formatBackupDateTime, getBackupStatusDisplay } from '../src/backup-status';

const idleState = {
  connected: true,
  lastBackupAt: null as string | null,
  automaticModified: undefined as string | undefined,
  pending: false,
  backingUp: false,
  conflict: null,
};

describe('top-bar backup status', () => {
  it('signals when a backup is due', () => {
    expect(getBackupStatusDisplay({ ...idleState, pending: true })).toMatchObject({
      text: 'Backup due',
      shortText: 'Backup due',
      tone: 'due',
    });
  });

  it('signals when a backup is in progress and when it has completed', () => {
    expect(getBackupStatusDisplay({ ...idleState, backingUp: true })).toMatchObject({
      text: 'Backing up…',
      tone: 'busy',
    });
    expect(getBackupStatusDisplay({ ...idleState, lastBackupAt: '2026-12-30T11:42:00.000Z' }, true)).toMatchObject({
      text: 'Backed up',
      tone: 'done',
    });
  });

  it('shows the last backup date and time when idle', () => {
    const status = getBackupStatusDisplay({
      ...idleState,
      lastBackupAt: '2026-12-30T11:42:00.000Z',
    });
    expect(status.tone).toBe('idle');
    expect(status.text).toMatch(/^Last backup /);
    expect(status.shortText.length).toBeGreaterThan(0);
    expect(status.title).toMatch(/^Last backup: /);
    expect(formatBackupDateTime('not-a-date')).toBe('');
  });

  it('signals paused backups and the absence of a backup', () => {
    expect(
      getBackupStatusDisplay({ ...idleState, conflict: { hasRemoteBackup: true } }),
    ).toMatchObject({ text: 'Backup paused', tone: 'paused' });
    expect(getBackupStatusDisplay({ ...idleState, connected: false })).toMatchObject({
      text: 'Backup paused',
      tone: 'paused',
    });
    expect(getBackupStatusDisplay(idleState)).toMatchObject({
      text: 'No backup yet',
      tone: 'idle',
    });
  });
});
