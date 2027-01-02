import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REFUND_TYPE_LABELS } from '../src/types';

const preview = readFileSync(new URL('../src/views/preview.ts', import.meta.url), 'utf8');
const report = readFileSync(new URL('../src/report.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

describe('refund breakdown copy', () => {
  it('uses entries wording for the Preview refunds subtitle', () => {
    expect(preview).toContain(
      "<p class=\"muted\">${summary.refunds.count} ${summary.refunds.count === 1 ? 'entry' : 'entries'} logged</p>",
    );
    expect(preview).not.toContain(
      "<p class=\"muted\">${summary.refunds.count} refund${summary.refunds.count === 1 ? '' : 's'} logged</p>",
    );
  });

  it('removes count lines from Preview breakdown cards', () => {
    expect(preview).not.toContain('refund-chip-count');
    expect(preview).not.toContain('countWord');
    expect(styles).not.toContain('.refund-chip-count');
  });

  it('labels the till category as Till without changing platform names', () => {
    expect(REFUND_TYPE_LABELS.store).toBe('Till');
    expect(REFUND_TYPE_LABELS.deliveroo).toBe('Deliveroo');
    expect(REFUND_TYPE_LABELS.ubereats).toBe('Uber Eats');
    expect(REFUND_TYPE_LABELS.justeat).toBe('Just Eat');
  });

  it('uses Till wording for PDF headings and removes summary card counts', () => {
    expect(report).toContain("drawText(page, 'Till', {");
    expect(report).toContain("drawText(page, 'Till (continued)', {");
    expect(report).toContain("drawText(page, 'Till notes', {");
    expect(report).not.toContain('Till events');
    expect(report).not.toContain('countWord');
    expect(report).not.toContain('countLabel');
    expect(report).toContain('const summaryCardH = 38;');
  });
});
