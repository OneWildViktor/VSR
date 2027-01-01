import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const mainScript = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const appUpdate = readFileSync(new URL('../src/app-update.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const connect = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');

describe('app boot screen', () => {
  it('shows an immediate static app icon before the app shell renders', () => {
    expect(index).toContain('class="boot-screen"');
    expect(index).toContain('class="boot-logo"');
    expect(index).not.toContain('boot-pulse');
    expect(index).not.toContain('boot-spinner');
    expect(index).not.toContain('boot-title');
    expect(index).toContain('Loading Vik’s Store Report');
  });

  it('shows the pulsing app icon and bottom loading bar for updates', () => {
    expect(appUpdate).toContain('update-animation-logo');
    expect(appUpdate).toContain('update-animation-bar');
    expect(appUpdate).not.toContain('update-animation-spinner');
    expect(appUpdate).not.toContain('update-version');
    expect(styles).toContain('.update-animation-logo');
    expect(styles).toContain('.update-animation-bar');
    expect(styles).toMatch(
      /\.update-animation-logo\s*\{[^}]*animation:\s*boot-pulse 1\.5s ease-in-out infinite;/s,
    );
    expect(styles).toContain('animation: update-animation-progress 1.1s ease-out forwards !important');
    expect(styles).toContain('animation: boot-pulse 1.5s ease-in-out infinite !important');
    expect(connect).toContain('.update-animation-logo');
    expect(connect).toMatch(
      /\.update-animation-logo\s*\{[^}]*animation:\s*boot-pulse 1\.5s ease-in-out infinite;/s,
    );
    expect(connect).toContain('.update-animation-bar');
  });

  it('shows the pending update animation before bootstrap finishes', () => {
    expect(appUpdate).toContain('export function showPendingUpdateAnimation(): void');
    expect(mainScript).toContain('showPendingUpdateAnimation();');
    expect(mainScript.indexOf('showPendingUpdateAnimation();')).toBeLessThan(
      mainScript.indexOf('await acquireInstanceLock'),
    );
  });
});
