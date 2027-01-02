import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const preview = readFileSync(new URL('../src/views/preview.ts', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const tutorialFlow = readFileSync(new URL('../src/tutorial-flow.ts', import.meta.url), 'utf8');

describe('Preview report CTA placement', () => {
  it('renders the Generate report action after the review content, not in the page head', () => {
    const headStart = preview.indexOf('<section class="page-head preview-head">');
    expect(headStart).toBeGreaterThan(-1);
    const headEnd = preview.indexOf('</section>', headStart);
    const headMarkup = preview.slice(headStart, headEnd);
    expect(headMarkup).toContain('Review &amp; export');
    expect(headMarkup).not.toContain('preview-actions');
    expect(headMarkup).not.toContain('generate-pdf');
    expect(headMarkup).not.toContain('preview-generate-hint');

    const provisionalIndex = preview.indexOf('${provisionalWarning}');
    const contentIndex = preview.indexOf('<div id="preview-content"></div>');
    const actionsIndex = preview.indexOf('<div class="preview-actions">');
    const generateIndex = preview.indexOf('id="generate-pdf"');
    const hintIndex = preview.indexOf('preview-generate-hint');
    const errorIndex = preview.indexOf('id="preview-generate-error"');
    expect(provisionalIndex).toBeGreaterThan(headStart);
    expect(provisionalIndex).toBeLessThan(contentIndex);
    expect(actionsIndex).toBeGreaterThan(contentIndex);
    expect(generateIndex).toBeGreaterThan(actionsIndex);
    expect(hintIndex).toBeGreaterThan(actionsIndex);
    expect(errorIndex).toBeGreaterThan(actionsIndex);
    expect(preview.split('id="generate-pdf"')).toHaveLength(2);
  });

  it('keeps the existing Generate report wiring', () => {
    expect(preview).toContain(
      "const generateBtn = root.querySelector<HTMLButtonElement>('#generate-pdf')!;",
    );
    expect(preview).toContain("generateBtn.addEventListener('click', () => {");
    expect(preview).toContain('openPdfEncryptionDialog();');
    expect(preview).toContain('await uploadReportToDrive(filename, bytes);');
    expect(preview).toContain('generateBtn.disabled = true;');
  });
});

describe('Preview back-to-top removal', () => {
  it('removes the Back to the top control, listener, and styles', () => {
    expect(preview).not.toContain('back-to-top');
    expect(preview).not.toContain('Back to the top');
    expect(preview).not.toContain('prefersReducedMotion');
    expect(styles).not.toContain('.preview-back-to-top');
    expect(styles).not.toMatch(/\.preview-actions\s*\{[^}]*padding-top:\s*22px/s);
  });
});

describe('Preview tutorial wiring', () => {
  it('removes the obsolete back-to-top tutorial phase', () => {
    expect(tutorialFlow).not.toContain('preview-top');
    expect(tutorialFlow).not.toContain('showPreviewTopStep');
    expect(tutorialFlow).not.toContain('back-to-top');
    expect(tutorialFlow).not.toContain('Back to the top');
  });

  it('shows the explore card at the top and advances to the moved generate CTA', () => {
    expect(tutorialFlow).toMatch(
      /const previewContent = document\.querySelector<HTMLElement>\('#preview-content'\);[\s\S]*?anchor\.parentElement\?\.insertBefore\(exploreCard, anchor\);/,
    );
    expect(tutorialFlow).not.toContain('generateContainer.appendChild(exploreCard)');
    expect(tutorialFlow).toMatch(
      /const showPreviewGenerateStep = \(\): void => \{\s*if \(phase !== 'preview-explore'\) return;/,
    );
    expect(tutorialFlow).toMatch(
      /const showPreviewGenerateStep = \(\): void => \{[\s\S]*?generateButton\.scrollIntoView\(\{\s*block: 'center',/,
    );
    expect(tutorialFlow).toMatch(
      /const onScroll = \(\): void => \{[\s\S]*?showPreviewGenerateStep\(\);/,
    );
    expect(tutorialFlow).toMatch(
      /if \(doc\.scrollHeight <= window\.innerHeight \+ 24\) \{\s*showPreviewGenerateStep\(\);/,
    );
  });
});
