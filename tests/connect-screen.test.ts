import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const connect = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');
const connectScript = readFileSync(new URL('../src/connect.ts', import.meta.url), 'utf8');
const backupOverlay = readFileSync(new URL('../src/backup-overlay.ts', import.meta.url), 'utf8');

describe('start screen', () => {
  it('drops the intro lede and only explains trial mode', () => {
    expect(connect).not.toContain('class="lede"');
    expect(connect).not.toContain('Back up automatically with your own Google Drive');
    expect(connect).not.toContain('The default way to use VSR is alongside your own Google Drive.');
    expect(connect).toContain('Local session only');
    expect(connect).not.toContain('Local storage only, no automatic backups.');
    expect(connect).not.toContain('Use on this device only');
    expect(connect).toContain('A trial mode with sample data and a tutorial on how to use VSR.');
    expect((connect.match(/class="option-hint"/g) ?? []).length).toBe(1);
  });

  it('shows backup restoration in its own dialogs instead of extending the start card', () => {
    expect(connect).toContain('<dialog class="restore-dialog" id="restore-dialog"');
    expect(connect).toContain('<dialog class="restore-dialog" id="restore-choice-dialog"');
    expect(connectScript).toContain('restoreDialog.showModal()');
    expect(connectScript).toContain('restoreChoiceDialog.showModal()');
  });

  it('styles both backup choice actions with equal weight', () => {
    expect(connect).toMatch(/class="btn secondary" id="keep-local-btn"/);
    expect(connect).toMatch(/class="btn secondary" id="replace-drive-btn"/);
    expect(connect).toContain('id="restore-choice-dialog" aria-labelledby="restore-choice-title" tabindex="-1"');
    expect(connectScript).toContain('restoreChoiceDialog.focus()');
  });

  it('keeps the encrypted backup password prompt short and title-free', () => {
    expect(connect).toContain('This backup is encrypted. Enter its password to restore it.');
    expect(connect).toContain('aria-label="Encryption password"');
    expect(connect).not.toContain('Enter your encryption password');
    expect(connect).not.toContain('<label for="restore-password">');
  });
});

describe('local-only overlay', () => {
  it('shows backup and data actions without an Advanced section', () => {
    expect(backupOverlay).toContain('backupDetailBlocks');
    expect(backupOverlay).toContain(
      '${offlineMode ? backupDetailBlocks : `<details class="advanced-settings backup-advanced">',
    );
    expect(backupOverlay).toContain('Stored only in local storage. Automatic backups are off.');
    expect(backupOverlay).toContain('data stays in local storage');
  });

  it('removes the redundant Leave local only action', () => {
    expect(backupOverlay).not.toContain('drive-leave-local-btn');
    expect(backupOverlay).not.toContain('Leave local only');
  });

  it('returns to the login screen after clearing local-only data', () => {
    expect(backupOverlay).toContain('clearOfflineMode();');
    expect(backupOverlay).toContain("window.location.replace('./connect.html?choose=1')");
    expect(connectScript).toContain("initialParams.get('choose') === '1'");
  });
});
