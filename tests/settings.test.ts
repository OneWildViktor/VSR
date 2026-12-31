import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/store';
import {
  NEWER_DATA_RESTORE_PROMPT,
  buildRestoreConfirmation,
  buildRestorePrompt,
  drivePresenceMessage,
  isLocalDataNewerThanBackup,
} from '../src/backup-overlay';
import { sampleData, sampleReceipts } from './helpers';

describe('restore confirmations', () => {
  it('describes a local backup file with current and imported counts', () => {
    const imported = { data: sampleData(), receipts: sampleReceipts().slice(0, 2) };
    const message = buildRestoreConfirmation(emptyData(), 0, imported, {
      filename: 'viks-backup.zip',
    });

    expect(message).toContain('with the backup “viks-backup.zip”');
    expect(message).toContain('0 daily summaries, 0 weekly reports and 0 receipt images');
    expect(message).toContain(`${Object.keys(imported.data.entries).length} daily summaries`);
    expect(message).toContain('2 receipt images');
  });

  it('asks only when local data is more recent than the Drive backup', () => {
    const current = sampleData();
    const imported = { data: emptyData(), receipts: [] };
    const newer = buildRestorePrompt(current, [], imported, {
      fromDrive: true,
      modifiedTime: '2026-12-25T17:00:00.000Z',
    });
    const older = buildRestorePrompt(current, [], imported, {
      fromDrive: true,
      modifiedTime: '2026-12-30T15:44:00.000Z',
    });
    const sameTime = buildRestorePrompt(current, [], imported, {
      fromDrive: true,
      modifiedTime: '2026-12-25T18:00:00.000Z',
    });

    expect(newer).toBe(NEWER_DATA_RESTORE_PROMPT);
    expect(newer).toBe('Current data is more recent than this backup.\n\nDo you want to proceed?');
    expect(older).toBeNull();
    expect(sameTime).toBeNull();
  });

  it('uses receipt timestamps when deciding whether local data is newer', () => {
    const receipts = sampleReceipts();
    expect(
      isLocalDataNewerThanBackup(emptyData(), receipts, '2026-12-24T17:00:00.000Z'),
    ).toBe(true);
    expect(
      isLocalDataNewerThanBackup(emptyData(), receipts, '2026-12-24T18:00:00.000Z'),
    ).toBe(false);
    expect(isLocalDataNewerThanBackup(emptyData(), [], 'not-a-date')).toBe(false);
    expect(isLocalDataNewerThanBackup(emptyData(), [], undefined)).toBe(false);
  });

  it('still confirms local file imports with the detailed warning', () => {
    const imported = { data: emptyData(), receipts: [] };
    const message = buildRestorePrompt(sampleData(), [], imported, {
      filename: 'viks-backup.zip',
    });
    expect(message).toContain('Replace all current data and images with the backup “viks-backup.zip”?');
  });
});

describe('Google Drive account presence messages', () => {
  it('stays quiet when there are no other devices', () => {
    expect(drivePresenceMessage(null)).toBe('');
    expect(
      drivePresenceMessage({ accountId: 'account-1', otherDevices: 0, otherActiveDevices: 0 }),
    ).toBe('');
  });

  it('mentions another signed-in device', () => {
    expect(
      drivePresenceMessage({ accountId: 'account-1', otherDevices: 1, otherActiveDevices: 1 }),
    ).toBe('This Google account is also signed in on 1 other device. Only one device can be active at a time.');
  });

  it('pluralises multiple other devices', () => {
    expect(
      drivePresenceMessage({ accountId: 'account-1', otherDevices: 2, otherActiveDevices: 0 }),
    ).toBe('This Google account is also signed in on 2 other devices. Only one device can be active at a time.');
  });
});
