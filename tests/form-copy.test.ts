import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const settings = readFileSync(new URL('../src/views/settings.ts', import.meta.url), 'utf8');
const daily = readFileSync(new URL('../src/views/daily.ts', import.meta.url), 'utf8');
const weekly = readFileSync(new URL('../src/views/weekly.ts', import.meta.url), 'utf8');

describe('form copy', () => {
  it('omits redundant required annotations from form labels and hints', () => {
    for (const source of [settings, daily, weekly]) {
      expect(source).not.toMatch(/<span class="label-note">required<\/span>/);
      expect(source).not.toMatch(/<span class="label-note">[^<]*required[^<]*<\/span>/);
    }
    expect(daily).not.toContain('At least one receipt photo is required');
    expect(weekly).not.toContain('details are required');
  });

  it('keeps genuine optional and conditional annotations', () => {
    expect(daily).toContain('Order number</label>');
    expect(daily).toContain(
      '<label for="refund-explanation">Explanation <span class="label-note">for till events</span></label>',
    );
    expect(daily).toContain('<span class="label-note">optional</span>');
    expect(daily).toContain('optional · appear in the weekly report');
    expect(weekly).toContain('<span class="label-note">optional</span>');
    expect(weekly).toContain('Staff member / role <span class="label-note">optional</span>');
    expect(settings).toContain('<label for="s-store">Store name</label>');
    expect(settings).toContain('<label for="s-manager">Manager name</label>');
  });

  it('labels the sickness cover field as Notes', () => {
    expect(weekly).toContain('<label for="entry-details">Notes</label>');
  });
});
