import { describe, expect, it } from 'vitest';
import { buildBackupArchive, parseBackupFile } from '../src/backup';
import { shouldShowSetupWizard } from '../src/setup-wizard';
import { emptyData } from '../src/store';
import { sampleData, sampleReceipts } from './helpers';

describe('first-run setup wizard', () => {
  it('only appears when store, manager and password are all empty', () => {
    expect(shouldShowSetupWizard(emptyData().settings)).toBe(true);
    expect(shouldShowSetupWizard(sampleData().settings)).toBe(false);
  });

  it('skips the wizard after importing a backup instead of filling in new details', async () => {
    const bytes = await buildBackupArchive(
      sampleData(),
      sampleReceipts(),
      new Date('2026-12-29T00:00:00.000Z'),
      'Archive-Pass-42',
    );
    const imported = await parseBackupFile(
      bytes,
      'viks-weekly-report-backup-2026-12-29.zip',
      'Archive-Pass-42',
    );
    expect(shouldShowSetupWizard(imported.data.settings)).toBe(false);
  });
});
