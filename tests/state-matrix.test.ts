import { describe, expect, it } from 'vitest';
import { parsePendingUpdate } from '../src/app-update';
import { getBackupStatusDisplay, shouldBackUpBeforeReport } from '../src/backup-status';
import {
  classifyUpdateAvailability,
  getTopbarControls,
  resolveAppMode,
  type TopbarControlInput,
  type TopbarControlState,
} from '../src/topbar-controls';

const lastBackupAt = '2026-12-30T11:42:00.000Z';

const backupState = {
  connected: true as boolean | null,
  lastBackupAt: null as string | null,
  automaticModified: undefined as string | undefined,
  pending: false,
  backingUp: false,
  conflict: null as { hasRemoteBackup: boolean; remoteModified?: string; baselineModified?: string } | null,
};

describe('update classification', () => {
  const cases: Array<[string, string | null, string, boolean, string]> = [
    ['regular mode: newer version available', 'v4.6.2-beta', 'v4.6.1-beta', false, 'available'],
    ['regular mode: already on latest version', 'v4.6.1-beta', 'v4.6.1-beta', false, 'up-to-date'],
    ['regular mode: no connection or version check failed', null, 'v4.6.1-beta', false, 'unavailable'],
    ['trial mode: update available is hidden', 'v4.6.2-beta', 'v4.6.1-beta', true, 'unavailable'],
    ['trial mode: latest version check is hidden', 'v4.6.1-beta', 'v4.6.1-beta', true, 'unavailable'],
  ];

  for (const [name, latest, current, tutorial, expected] of cases) {
    it(name, () => {
      expect(classifyUpdateAvailability(latest, current, tutorial)).toBe(expected);
    });
  }
});

describe('top-bar controls in all modes and update states', () => {
  const cases: Array<{
    name: string;
    input: TopbarControlInput;
    expected: Partial<TopbarControlState>;
  }> = [
    {
      name: 'regular mode, no update: shows backup status circle',
      input: { tutorial: false, offline: false, updateAvailable: false },
      expected: {
        mode: 'regular',
        modeControl: 'backup-status',
        showModeControl: true,
        showUpdateButton: false,
        updatesEnabled: true,
      },
    },
    {
      name: 'regular mode, update available: shows Update available button',
      input: { tutorial: false, offline: false, updateAvailable: true },
      expected: {
        mode: 'regular',
        modeControl: 'backup-status',
        showModeControl: false,
        showUpdateButton: true,
        updateLabel: 'Update available',
        updateIcon: 'download',
        updateDisabled: false,
      },
    },
    {
      name: 'regular mode, update applying: shows Updating… spinner',
      input: {
        tutorial: false,
        offline: false,
        updateAvailable: true,
        applyingUpdate: true,
      },
      expected: {
        showUpdateButton: true,
        updateLabel: 'Updating…',
        updateIcon: 'spinner',
        updateDisabled: true,
      },
    },
    {
      name: 'local-only mode, no update: shows Local only button',
      input: { tutorial: false, offline: true, updateAvailable: false },
      expected: {
        mode: 'local',
        modeControl: 'local-only',
        showModeControl: true,
        showUpdateButton: false,
        updatesEnabled: true,
      },
    },
    {
      name: 'local-only mode, update available: shows Update available button',
      input: { tutorial: false, offline: true, updateAvailable: true },
      expected: {
        mode: 'local',
        showModeControl: false,
        showUpdateButton: true,
        updateLabel: 'Update available',
        updateIcon: 'download',
      },
    },
    {
      name: 'local-only mode, update applying: shows Updating… spinner',
      input: {
        tutorial: false,
        offline: true,
        updateAvailable: true,
        applyingUpdate: true,
      },
      expected: {
        mode: 'local',
        showUpdateButton: true,
        updateLabel: 'Updating…',
        updateIcon: 'spinner',
        updateDisabled: true,
      },
    },
    {
      name: 'trial mode: shows Exit trial mode and no update button',
      input: { tutorial: true, offline: false, updateAvailable: false },
      expected: {
        mode: 'trial',
        modeControl: 'tutorial-exit',
        showModeControl: true,
        showUpdateButton: false,
        updatesEnabled: false,
      },
    },
    {
      name: 'trial mode: ignores update and offline flags',
      input: {
        tutorial: true,
        offline: true,
        updateAvailable: true,
        applyingUpdate: true,
      },
      expected: {
        mode: 'trial',
        modeControl: 'tutorial-exit',
        showModeControl: true,
        showUpdateButton: false,
        updatesEnabled: false,
      },
    },
  ];

  for (const { name, input, expected } of cases) {
    it(name, () => {
      expect(getTopbarControls(input)).toMatchObject(expected);
    });
  }

  it('resolves trial mode before local/regular mode', () => {
    expect(resolveAppMode(false, false)).toBe('regular');
    expect(resolveAppMode(false, true)).toBe('local');
    expect(resolveAppMode(true, false)).toBe('trial');
    expect(resolveAppMode(true, true)).toBe('trial');
  });
});

describe('backup status matrix', () => {
  const cases: Array<{
    name: string;
    state: Partial<typeof backupState>;
    recent?: boolean;
    expected: { tone: string; text?: string | RegExp; title?: string | RegExp };
  }> = [
    {
      name: 'regular: checking connection',
      state: { connected: null },
      expected: { tone: 'idle', text: 'Checking backup…' },
    },
    {
      name: 'regular: no backup yet',
      state: {},
      expected: { tone: 'idle', text: 'No backup yet' },
    },
    {
      name: 'regular: backup pending / due',
      state: { pending: true },
      expected: { tone: 'due', text: 'Backup due' },
    },
    {
      name: 'regular: backup ongoing (overrides pending)',
      state: { pending: true, backingUp: true },
      expected: { tone: 'busy', text: 'Backing up…' },
    },
    {
      name: 'regular: backup ongoing (overrides conflict)',
      state: { backingUp: true, conflict: { hasRemoteBackup: true } },
      expected: { tone: 'busy', text: 'Backing up…' },
    },
    {
      name: 'regular: backup done signal',
      state: { lastBackupAt },
      recent: true,
      expected: { tone: 'done', text: 'Backed up' },
    },
    {
      name: 'regular: idle with last backup date/time',
      state: { lastBackupAt },
      expected: { tone: 'idle', text: /^Last backup /, title: /^Last backup: / },
    },
    {
      name: 'regular: idle falls back to remote modified time',
      state: { automaticModified: lastBackupAt },
      expected: { tone: 'idle', text: /^Last backup / },
    },
    {
      name: 'regular: conflict pauses backup',
      state: { conflict: { hasRemoteBackup: true } },
      expected: { tone: 'paused', text: 'Backup paused' },
    },
    {
      name: 'regular: no connection pauses backup',
      state: { connected: false },
      expected: { tone: 'paused', text: 'Backup paused' },
    },
    {
      name: 'regular: no connection overrides pending due state',
      state: { connected: false, pending: true },
      expected: { tone: 'paused', text: 'Backup paused' },
    },
    {
      name: 'regular: pending overrides recent done signal',
      state: { pending: true, lastBackupAt },
      recent: true,
      expected: { tone: 'due', text: 'Backup due' },
    },
    {
      name: 'regular: no connection with previous backup still paused',
      state: { connected: false, lastBackupAt },
      expected: { tone: 'paused', text: 'Backup paused' },
    },
    {
      name: 'regular: invalid timestamp treated as no backup yet',
      state: { lastBackupAt: 'not-a-date' },
      expected: { tone: 'idle', text: 'No backup yet' },
    },
  ];

  for (const { name, state, recent = false, expected } of cases) {
    it(name, () => {
      expect(getBackupStatusDisplay({ ...backupState, ...state }, recent)).toMatchObject(expected);
    });
  }
});

describe('pre-report backup policy', () => {
  const regular = { connected: true as boolean | null, pending: false, backingUp: false };
  const options = { offline: false, tutorial: false, hasPassword: true };

  const cases: Array<{
    name: string;
    state: Partial<typeof regular>;
    settings?: Partial<typeof options>;
    expected: boolean;
  }> = [
    {
      name: 'regular: already backed up → skip backup',
      state: { pending: false },
      expected: false,
    },
    {
      name: 'regular: pending change → back up before report',
      state: { pending: true },
      expected: true,
    },
    {
      name: 'regular: backup already running → skip duplicate backup',
      state: { pending: true, backingUp: true },
      expected: false,
    },
    {
      name: 'regular: no connection → skip backup',
      state: { connected: false, pending: true },
      expected: false,
    },
    {
      name: 'regular: connection still checking → skip backup',
      state: { connected: null, pending: true },
      expected: false,
    },
    {
      name: 'regular: no encryption password → skip backup',
      state: { pending: true },
      settings: { hasPassword: false },
      expected: false,
    },
    {
      name: 'local-only mode → skip backup',
      state: { pending: true },
      settings: { offline: true },
      expected: false,
    },
    {
      name: 'trial mode → skip backup',
      state: { pending: true },
      settings: { tutorial: true },
      expected: false,
    },
  ];

  for (const { name, state, settings = {}, expected } of cases) {
    it(name, () => {
      expect(
        shouldBackUpBeforeReport({ ...regular, ...state }, { ...options, ...settings }),
      ).toBe(expected);
    });
  }
});

describe('pending update animation payload', () => {
  it('parses a valid from/to version pair', () => {
    expect(
      parsePendingUpdate(JSON.stringify({ from: 'v4.6.1-beta', to: 'v4.6.2-beta' })),
    ).toEqual({ from: 'v4.6.1-beta', to: 'v4.6.2-beta' });
  });

  it('rejects missing, malformed and incomplete payloads', () => {
    expect(parsePendingUpdate(null)).toBeNull();
    expect(parsePendingUpdate('{broken')).toBeNull();
    expect(parsePendingUpdate('{}')).toBeNull();
    expect(parsePendingUpdate(JSON.stringify({ from: 'v1', to: '' }))).toBeNull();
    expect(parsePendingUpdate(JSON.stringify({ from: '', to: 'v2' }))).toBeNull();
  });
});
