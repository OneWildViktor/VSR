import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const glassTheme = readFileSync(new URL('../src/glass-theme.css', import.meta.url), 'utf8');
const mainScript = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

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
});
