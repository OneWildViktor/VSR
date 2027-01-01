import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const connect = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');
const connectScript = readFileSync(new URL('../src/connect.ts', import.meta.url), 'utf8');
const backupOverlay = readFileSync(new URL('../src/backup-overlay.ts', import.meta.url), 'utf8');
const appUpdate = readFileSync(new URL('../src/app-update.ts', import.meta.url), 'utf8');
const mainScript = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const driveBackup = readFileSync(new URL('../src/drive-backup.ts', import.meta.url), 'utf8');

describe('start screen', () => {
  it('drops the intro lede and shows only Google and local session options', () => {
    expect(connect).not.toContain('class="lede"');
    expect(connect).not.toContain('Back up automatically with your own Google Drive');
    expect(connect).not.toContain('The default way to use VSR is alongside your own Google Drive.');
    expect(connectScript).toContain("const CONNECT_LABEL = 'Login with Google';");
    expect(connect).toContain('Local session only');
    expect(connect).not.toContain('Local storage only, no automatic backups.');
    expect(connect).not.toContain('Use on this device only');
    expect(connect).not.toContain('Try the app first');
    expect(connect).not.toContain('tutorial-start-btn');
    expect(connect).not.toContain('A trial mode with sample data and a tutorial on how to use VSR.');
    expect(connect).not.toContain('class="choice-divider"');
    expect(connect).not.toContain('class="option-hint"');
    expect(connectScript).not.toContain('startTutorial');
    expect(connectScript).not.toContain('tutorial-start-btn');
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
    expect(connect).toContain('Please use your encryption password to restore this backup.');
    expect(connect).not.toContain('This backup is encrypted. Enter its password to restore it.');
    expect(connect).toContain('aria-label="Encryption password"');
    expect(connect).not.toContain('Enter your encryption password');
    expect(connect).not.toContain('<label for="restore-password">');
  });

  it('uses the About-style hero and moves legal links outside the card', () => {
    expect(connect).not.toContain('<h1>Get started</h1>');
    expect(connect).not.toContain('Get started ·');
    expect(connect).toContain(
      '<h1 class="hero-title">Vik’s Store Report<sup class="hero-beta">beta</sup></h1>',
    );
    const heroTitleRule = connect.match(/\.hero-title\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(heroTitleRule).toContain('position: relative');
    const heroBetaRule = connect.match(/\.hero-beta\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(heroBetaRule).toContain('position: absolute');
    expect(heroBetaRule).toContain('left: 100%');
    expect(heroBetaRule).toContain('color: var(--brand-strong)');
    expect(connect).toContain('Shop report generator');
    expect(connect.indexOf('</main>')).toBeLessThan(connect.indexOf('<footer class="legal-links">'));
  });

  it('keeps the login logo static and the GitHub profile link', () => {
    expect(connect).toContain('class="hero-logo"');
    const heroLogoRule = connect.match(/\.hero-logo\s*\{[^}]*\}/s)?.[0] ?? '';
    expect(heroLogoRule).toContain('width: 88px');
    expect(heroLogoRule).not.toContain('animation');
    expect(connect).not.toContain('connect-version');
    expect(connect).not.toContain('app-update-btn');
    expect(connect).not.toContain('version-link');
    expect(connect).not.toContain('GitHub ↗');
    expect(connect).toContain('href="https://github.com/OneWildViktor"');
    expect(connect).not.toContain('href="https://github.com/OneWildViktor/VSR"');
    expect(connect).toContain('aria-label="OneWildViktor on GitHub"');
    const about = readFileSync(new URL('../src/about.ts', import.meta.url), 'utf8');
    expect(about).toContain('href="https://github.com/OneWildViktor"');
    expect(about).toContain('aria-label="OneWildViktor on GitHub"');
    expect(about).toContain('href="https://github.com/OneWildViktor/VSR"');
    expect(connectScript).not.toContain('APP_RELEASE');
    expect(connectScript).not.toContain('connect-version');
    expect(connectScript).toContain('void initAppUpdateHandler({ autoApply: true });');
  });

  it('reuses the in-app update handler without the old login dialog', () => {
    expect(connect).not.toContain('id="update-popup"');
    expect(connect).toContain('update-animation');
    expect(connect).toMatch(
      /\.update-animation-logo\s*\{[^}]*animation:\s*boot-pulse 1\.5s ease-in-out infinite;/s,
    );
    expect(connectScript).toContain("import { initAppUpdateHandler } from './app-update'");
    expect(connectScript).toContain('void initAppUpdateHandler({ autoApply: true });');
    expect(connectScript).not.toContain('showUpdatePopup');
    expect(connectScript).not.toContain('applyConnectUpdate');
    expect(appUpdate).toContain('autoApply?: boolean');
    expect(appUpdate).toContain('if (autoApplyUpdates)');
    expect(appUpdate).not.toContain("'#connect-version-link'");
  });
});

describe('backups overlay', () => {
  it('orders compact sections without counters or an Advanced section', () => {
    const password = backupOverlay.indexOf('<h3>Encryption password</h3>');
    const backupFile = backupOverlay.indexOf('<h3>Backup file</h3>');
    const driveCard = backupOverlay.indexOf('<div id="drive-card"');
    const deleteBlock = backupOverlay.indexOf('<h3>Delete everything</h3>');
    expect(password).toBeGreaterThan(-1);
    expect(password).toBeLessThan(backupFile);
    expect(backupFile).toBeLessThan(driveCard);
    expect(driveCard).toBeLessThan(deleteBlock);
    expect(backupOverlay).not.toContain('<details');
    expect(backupOverlay).not.toContain('advanced-settings');
    expect(backupOverlay).not.toContain('You have <strong>');
    expect(backupOverlay).not.toContain('backup-action-hint');
    expect(backupOverlay).toContain('<span>Export</span>');
    expect(backupOverlay).toContain('<span>Import</span>');
  });

  it('shows a concise local-only warning and delete copy', () => {
    expect(backupOverlay).not.toContain('drive-leave-local-btn');
    expect(backupOverlay).not.toContain('Leave local only');
    expect(backupOverlay).toContain('Your data stays in local storage; automatic backups are off.');
    expect(backupOverlay).toContain('Deletes all local data. This cannot be undone.');
    expect(backupOverlay).toContain('Only affects future backups and PDFs.');
  });

  it('keeps Export/Import local-only and offers export from the Drive delete dialog', () => {
    expect(backupOverlay).toContain('${offlineMode ? `<div class="backup-block backup-file-block">');
    expect(backupOverlay).toContain(
      "offlineMode ? '' : '<button type=\"button\" class=\"btn ghost\" id=\"clear-export-btn\">Export backup</button>'",
    );
    expect(backupOverlay).toContain("clearExportBtn?.addEventListener('click'");
  });

  it('checks for an existing Drive backup before keeping local data', () => {
    expect(backupOverlay).toContain('id="local-connect-conflict-dialog"');
    expect(backupOverlay).toContain('id="local-connect-keep-btn"');
    expect(backupOverlay).toContain('id="local-connect-restore-btn"');
    expect(backupOverlay).toContain('if (info.automaticFilePresent) {');
    expect(backupOverlay).toContain('openLocalConflictDialog();');
    expect(backupOverlay).toContain("skipConfirmation: true");
    expect(driveBackup).toContain('Promise<DriveBackupInfo | null>');
  });

  it('returns to the login screen after clearing data in either mode', () => {
    expect(backupOverlay).toContain('clearOfflineMode();');
    expect(backupOverlay).toContain('await disconnectDriveBackup();');
    expect(backupOverlay).toContain("window.location.replace('./connect.html?choose=1')");
    expect(connectScript).toContain("initialParams.get('choose') === '1'");
  });

  it('connects Google Drive from local mode inside the app', () => {
    expect(backupOverlay).not.toContain('startGoogleDriveAuthRedirect');
    expect(backupOverlay).toContain('await connectDriveBackup();');
    expect(backupOverlay).toContain('clearOfflineMode();');
    expect(backupOverlay).toContain('refresh();');
    expect(backupOverlay).toContain(
      "window.dispatchEvent(new CustomEvent('vsr-local-drive-connected'))",
    );
    expect(mainScript).toContain("window.addEventListener('vsr-local-drive-connected'");
    expect(mainScript).toContain('function activateRegularModeFromLocal()');
    expect(mainScript).toContain('localOnlyBtn.outerHTML =');
    expect(mainScript).toContain("showConnectionStatus('Connected to Google Drive')");
  });

  it('returns incomplete local setup back to login on refresh or reopen', () => {
    expect(connectScript).toContain("goToApp(250, './index.html?local=1')");
    expect(mainScript).toContain("currentUrl.searchParams.get('local') === '1'");
    expect(mainScript).toContain('shouldShowSetupWizard(data.settings)');
    expect(mainScript).toContain('clearOfflineMode();');
    expect(mainScript).toContain(
      "window.location.replace(new URL('./connect.html?choose=1', window.location.href).toString());",
    );
  });
});
