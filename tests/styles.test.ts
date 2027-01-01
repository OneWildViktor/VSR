import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const glassTheme = readFileSync(new URL('../src/glass-theme.css', import.meta.url), 'utf8');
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
    expect(mainScript).toContain("import './glass-theme.css';");
    expect(glassTheme).toContain('--bg: #ffffff;');
    expect(glassTheme).toMatch(/body\s*\{[^}]*background-color:\s*var\(--bg\);[^}]*background-image:\s*none;/s);
    expect(glassTheme).toContain('--glass-card-bg:');
    expect(glassTheme).toContain('--glass-dialog-bg:');
    expect(glassTheme).toContain('.section-modal,');
    expect(glassTheme).toContain('.backup-dialog,');
    expect(glassTheme).toContain('.backups-overlay-panel,');
    expect(glassTheme).toContain('.refund-dialog,');
    expect(glassTheme).toContain('.about-dialog');
  });

  it('keeps a dark glass variant and accessibility fallbacks', () => {
    expect(glassTheme).toContain(":root[data-theme='dark']");
    expect(glassTheme).toContain('prefers-reduced-transparency: reduce');
    expect(glassTheme).toContain('prefers-reduced-motion: reduce');
  });

  it('keeps update and boot overlays light in every theme', () => {
    expect(indexHtml).toMatch(/\.boot-screen\s*\{[^}]*position:\s*fixed;[^}]*background:\s*#ffffff;[^}]*color-scheme:\s*light;/s);
    expect(styles).toMatch(/\.update-animation\s*\{[^}]*#ffffff;[^}]*color-scheme:\s*light;/s);
    expect(styles).toMatch(/\.update-animation-bar\s*\{[^}]*background:\s*rgba\(28, 24, 23, 0\.12\);/s);
    expect(styles).toMatch(/\.update-animation-bar span\s*\{[^}]*background:\s*#1c1817;/s);
    expect(glassTheme).not.toMatch(/\.update-animation\s*\{[^}]*var\(--bg\)/s);
    expect(glassTheme).toContain('body:has(.boot-screen)');
  });

  it('keeps the About dialog on its light palette regardless of theme', () => {
    expect(glassTheme).toMatch(/\.about-dialog\s*\{[^}]*color-scheme:\s*light;/s);
    expect(glassTheme).toMatch(/\.about-dialog\s*\{[^}]*--surface:\s*#ffffff;/s);
    expect(glassTheme).toMatch(/\.about-dialog\s*\{[^}]*--ink:\s*#211b18;/s);
  });

  it('uses locally bundled Instrument Sans for app and login chrome', () => {
    expect(glassTheme).toContain("'Instrument Sans'");
    expect(indexHtml).toContain("font-family: 'Instrument Sans'");
    expect(indexHtml).toContain('./fonts/instrument-sans-latin-wght-normal.woff2');
    expect(connectHtml).toContain("font-family: 'Instrument Sans'");
    expect(connectHtml).toContain('./fonts/instrument-sans-latin-wght-normal.woff2');
    expect(existsSync(new URL('../public/fonts/instrument-sans-latin-wght-normal.woff2', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../public/fonts/instrument-sans-latin-ext-wght-normal.woff2', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../public/fonts/OFL-LICENSE.txt', import.meta.url))).toBe(true);
  });
});
