import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const mainScript = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const connectHtml = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');

describe('focus styles', () => {
  it('keeps the main content container from showing a focus outline', () => {
    expect(styles).toMatch(
      /\.main:focus,\s*\.main:focus-visible\s*\{\s*outline:\s*none;/,
    );
  });
});

describe('app glass theme', () => {
  it('uses a white canvas with warm glass cards and dialogs', () => {
    expect(mainScript).toContain("import './styles.css';");
    expect(styles).toContain('--bg: #ffffff;');
    expect(styles).toMatch(/body\s*\{[^}]*background-color:\s*var\(--bg\);/s);
    expect(styles).not.toMatch(/body\s*\{[^}]*background-image:/s);
    expect(styles).toContain('--glass-card-bg:');
    expect(styles).toContain('--glass-dialog-bg:');
    expect(styles).toContain('.section-modal,');
    expect(styles).toContain('.backup-dialog,');
    expect(styles).toContain('.backups-overlay-panel,');
    expect(styles).toContain('.refund-dialog,');
    expect(styles).toContain('.about-dialog');
  });

  it('keeps a dark glass variant and accessibility fallbacks', () => {
    expect(styles).toContain(":root[data-theme='dark']");
    expect(styles).toContain('prefers-reduced-transparency: reduce');
    expect(styles).toContain('prefers-reduced-motion: reduce');
  });

  it('keeps update and boot overlays light in every theme', () => {
    expect(indexHtml).toMatch(/\.boot-screen\s*\{[^}]*position:\s*fixed;[^}]*background:\s*#ffffff;[^}]*color-scheme:\s*light;/s);
    expect(styles).toMatch(/\.update-animation\s*\{[^}]*#ffffff;[^}]*color-scheme:\s*light;/s);
    expect(styles).toMatch(/\.update-animation-bar\s*\{[^}]*background:\s*rgba\(28, 24, 23, 0\.12\);/s);
    expect(styles).toMatch(/\.update-animation-bar span\s*\{[^}]*background:\s*#1c1817;/s);
    expect(styles).not.toMatch(/\.update-animation\s*\{[^}]*var\(--bg\)/s);
    expect(styles).toContain('body:has(.boot-screen)');
  });

  it('keeps the About dialog on its light palette regardless of theme', () => {
    expect(styles).toMatch(/\.about-dialog\s*\{[^}]*color-scheme:\s*light;/s);
    expect(styles).toMatch(/\.about-dialog\s*\{[^}]*--surface:\s*#ffffff;/s);
    expect(styles).toMatch(/\.about-dialog\s*\{[^}]*--ink:\s*#211b18;/s);
  });

  it('keeps the preview summary hero light in light mode and dark in dark mode', () => {
    expect(styles).toMatch(
      /^\.summary-strip\s*\{[^}]*color:\s*var\(--ink\);[^}]*linear-gradient\(135deg, #ffffff 0%, #fdf8f4 55%, #fff1e7 100%\);/ms,
    );
    expect(styles).toMatch(
      /\.summary-label,\s*\.summary-meta dt\s*\{\s*color:\s*var\(--muted\);/s,
    );
    expect(styles).toMatch(/\.delta-pill\.up\s*\{[^}]*color:\s*var\(--positive\);/s);
    expect(styles).toMatch(/\.delta-pill\.down\s*\{[^}]*color:\s*var\(--danger\);/s);
    expect(styles).toMatch(
      /:root\[data-theme='dark'\] \.summary-strip\s*\{[^}]*linear-gradient\(135deg, #161617 0%, #1c1c1e 60%, #252527 100%\);/s,
    );
    expect(styles).toMatch(
      /:root\[data-theme='dark'\] \.summary-label,\s*:root\[data-theme='dark'\] \.summary-meta dt\s*\{\s*color:\s*rgba\(255, 255, 255, 0\.62\);/s,
    );
    expect(styles).toMatch(/:root\[data-theme='dark'\] \.delta-pill\.up\s*\{[^}]*color:\s*#b9edcd;/s);
    expect(styles).toMatch(/:root\[data-theme='dark'\] \.delta-pill\.down\s*\{[^}]*color:\s*#fca5a5;/s);
  });

  it('uses the same app icon artwork across branding surfaces', () => {
    const about = readFileSync(new URL('../src/about.ts', import.meta.url), 'utf8');
    const appUpdate = readFileSync(new URL('../src/app-update.ts', import.meta.url), 'utf8');
    const privacy = readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');
    const terms = readFileSync(new URL('../public/terms.html', import.meta.url), 'utf8');
    const favicon = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8');
    expect(mainScript).toContain(
      '<img class="brand-mark" src="./favicon.svg" alt="" aria-hidden="true">',
    );
    expect(mainScript).not.toContain('<span class="brand-mark"');
    for (const source of [about, appUpdate, privacy, terms]) {
      expect(source).toContain('favicon.svg');
    }
    expect(styles).toMatch(/\.brand-mark\s*\{[^}]*border-radius:\s*30%;/s);
    expect(styles).not.toMatch(/\.brand-mark\s*\{[^}]*background:/s);
    expect(styles).not.toMatch(/\.brand-mark\s+svg/);
    expect(favicon).toContain('stroke="#241b17"');
    expect(favicon).toContain('stroke-width="2"');
  });

  it('uses locally bundled Instrument Sans for app and login chrome', () => {
    expect(styles).toContain("'Instrument Sans'");
    expect(indexHtml).toContain("font-family: 'Instrument Sans'");
    expect(indexHtml).toContain('/fonts/instrument-sans-latin-wght-normal.woff2');
    expect(connectHtml).toContain("font-family: 'Instrument Sans'");
    expect(connectHtml).toContain('/fonts/instrument-sans-latin-wght-normal.woff2');
    expect(existsSync(new URL('../public/fonts/instrument-sans-latin-wght-normal.woff2', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../public/fonts/instrument-sans-latin-ext-wght-normal.woff2', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../public/fonts/OFL-LICENSE.txt', import.meta.url))).toBe(true);
  });
});
