import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const connect = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');
const connectScript = readFileSync(new URL('../src/connect.ts', import.meta.url), 'utf8');
const backupOverlay = readFileSync(new URL('../src/backup-overlay.ts', import.meta.url), 'utf8');

describe('start screen', () => {
  it('drops the intro lede and shows short subtexts under each option', () => {
    expect(connect).not.toContain('class="lede"');
    expect(connect).not.toContain('Back up automatically with your own Google Drive');
    expect(connect).toContain('The default way to use VSR is alongside your own Google Drive.');
    expect(connect).toContain('This device only, no automatic backups.');
    expect(connect).toContain('A trial mode with sample data and a tutorial on how to use VSR.');
  });

  it('shows backup restoration in its own dialogs instead of extending the start card', () => {
    expect(connect).toContain('<dialog class="restore-dialog" id="restore-dialog"');
    expect(connect).toContain('<dialog class="restore-dialog" id="restore-choice-dialog"');
    expect(connectScript).toContain('restoreDialog.showModal()');
    expect(connectScript).toContain('restoreChoiceDialog.showModal()');
  });

  it('lets local-only mode return to the start screen', () => {
    expect(backupOverlay).toContain('id="drive-leave-local-btn"');
    expect(backupOverlay).toContain("window.location.replace('./connect.html?choose=1')");
    expect(connectScript).toContain("initialParams.get('choose') === '1'");
  });
});
