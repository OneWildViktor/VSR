import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const driveProgress = readFileSync(new URL('../src/drive-progress.ts', import.meta.url), 'utf8');
const setupWizard = readFileSync(new URL('../src/setup-wizard.ts', import.meta.url), 'utf8');
const preview = readFileSync(new URL('../src/views/preview.ts', import.meta.url), 'utf8');
const confirmSource = readFileSync(new URL('../src/confirm.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const connectHtml = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');
const mainScript = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const backupOverlay = readFileSync(new URL('../src/backup-overlay.ts', import.meta.url), 'utf8');
const daily = readFileSync(new URL('../src/views/daily.ts', import.meta.url), 'utf8');
const weekly = readFileSync(new URL('../src/views/weekly.ts', import.meta.url), 'utf8');
const connectScript = readFileSync(new URL('../src/connect.ts', import.meta.url), 'utf8');

describe('consistent overlays', () => {
  it('uses the compact progress HUD everywhere instead of the old rings/arrows card', () => {
    for (const source of [driveProgress, preview]) {
      expect(source).toContain('drive-progress-panel');
      expect(source).toContain('drive-progress-head');
      expect(source).not.toContain('drive-progress-visual');
      expect(source).not.toContain('drive-progress-ring');
      expect(source).not.toContain('drive-progress-arrow');
    }
    expect(setupWizard).toContain('showDriveProgress');
    expect(setupWizard).not.toContain('setup-progress-overlay');
    expect(driveProgress).toContain("document.createElement('dialog')");
    expect(preview).not.toContain('tutorial-generating-spinner');
    expect(preview).toContain('tutorial-generating-overlay');
  });

  it('waits for backup and Drive report upload before enabling the report download dialog', () => {
    expect(driveProgress).toContain("mode: 'backup' | 'restore' | 'report'");
    expect(driveProgress).toContain('icons.report');
    expect(preview).toContain("showDriveProgress(\n          'report',\n          'Generating report'");
    expect(preview).not.toContain('showDriveProgressDone');
    expect(preview).not.toContain('Backing up your data');
    expect(preview).not.toContain('void uploadReportToDrive(');
    const uploadIndex = preview.indexOf('await uploadReportToDrive(');
    const linkIndex = preview.indexOf('reportDownloadLink.href = reportPdfUrl;');
    const dialogIndex = preview.indexOf('reportDialog.showModal()');
    expect(uploadIndex).toBeGreaterThan(-1);
    expect(linkIndex).toBeGreaterThan(uploadIndex);
    expect(dialogIndex).toBeGreaterThan(linkIndex);
  });

  it('replaces native browser confirm prompts with the shared glass dialog', () => {
    expect(confirmSource).toContain('export function confirmAction');
    expect(confirmSource).toContain('backup-dialog confirm-dialog');
    expect(styles).toContain('.confirm-dialog');
    expect(styles).toContain('.btn.confirm-danger');
    for (const source of [mainScript, backupOverlay, daily, weekly, connectScript]) {
      expect(source).not.toContain('window.confirm');
    }
    expect(mainScript).toContain('confirmAction({');
    expect(backupOverlay).toContain('confirmAction({');
    expect(daily).toContain('confirmAction({');
    expect(weekly).toContain('confirmAction({');
    expect(connectHtml).toContain('id="confirm-dialog"');
  });

  it('keeps transient toasts on the neutral glass surface', () => {
    expect(styles).toContain('.connection-status::before');
    expect(styles).toContain(".connection-status[data-state='offline']");
    expect(styles).toContain(".connection-status[data-state='reconnected']");
  });
});
