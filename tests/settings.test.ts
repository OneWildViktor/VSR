import { describe, expect, it } from 'vitest';
import { emptyData } from '../src/store';
import { buildRestoreConfirmation, drivePresenceMessage } from '../src/backup-overlay';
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

  it('describes a Google Drive restore with its backup date and time', () => {
    const current = sampleData();
    const imported = { data: emptyData(), receipts: [] };
    const message = buildRestoreConfirmation(current, 3, imported, {
      fromDrive: true,
      modifiedTime: '2026-12-29T10:00:00.000Z',
    });

    expect(message).toMatch(/^Restore Google Drive backup from /);
    expect(message).toContain(
      `${Object.keys(current.entries).length} daily summaries`,
    );
    expect(message).toContain('3 receipt images on this device');
    expect(message).toContain('0 daily summaries, 0 weekly reports and 0 receipt images');
  });

  it('falls back to a clear heading when the Drive backup time is unavailable', () => {
    const message = buildRestoreConfirmation(emptyData(), 0, { data: emptyData(), receipts: [] }, {
      fromDrive: true,
    });

    expect(message).toMatch(/^Restore the latest Google Drive backup\?/);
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
