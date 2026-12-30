import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { CHANGELOG, parseChangelog } from '../src/changelog';

describe('changelog parser', () => {
  it('parses Keep a Changelog headings, categories and items', () => {
    const parsed = parseChangelog(`# Changelog

## [Unreleased]

### Added

- New thing

### Fixed

- Bug fix

## [1.2.3] - 2026-12-28

### Changed

- Changed thing
`);
    expect(parsed).toEqual([
      {
        version: 'Unreleased',
        unreleased: true,
        sections: [
          { title: 'Added', items: ['New thing'] },
          { title: 'Fixed', items: ['Bug fix'] },
        ],
      },
      {
        version: 'v1.2.3',
        date: '2026-12-28',
        sections: [{ title: 'Changed', items: ['Changed thing'] }],
      },
    ]);
  });

  it('ignores empty sections and releases without items', () => {
    const parsed = parseChangelog(`## [Unreleased]

## [2.0.0] - 2026-12-28

### Added
### Fixed

- One fix
`);
    expect(parsed).toEqual([
      {
        version: 'v2.0.0',
        date: '2026-12-28',
        sections: [{ title: 'Fixed', items: ['One fix'] }],
      },
    ]);
  });

  it('keeps the project changelog in sync with the current package version', () => {
    const versions = CHANGELOG.map((release) => release.version);
    expect(versions).toContain(`v${pkg.version}`);
    expect(CHANGELOG.every((release) => release.sections.length > 0)).toBe(true);
    const current = CHANGELOG.find((release) => release.version === `v${pkg.version}`);
    expect(current?.sections.some((section) => section.items.length > 0)).toBe(true);
  });
});
