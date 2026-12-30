import changelogMarkdown from '../CHANGELOG.md?raw';

export interface ChangelogSection {
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  /** Display label such as "Unreleased" or "v2.3.0-beta". */
  version: string;
  /** Release date from the markdown heading, when present. */
  date?: string;
  unreleased?: boolean;
  sections: ChangelogSection[];
}

/**
 * Parse Keep a Changelog markdown into the grouped shape used by the in-app
 * "What's new" overlay. Categories map to standard Keep a Changelog headings
 * (Added, Changed, Deprecated, Removed, Fixed, Security).
 */
export function parseChangelog(markdown: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let release: ChangelogRelease | null = null;
  let section: ChangelogSection | null = null;

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    const releaseMatch = /^##\s+(.+?)\s*$/.exec(line);
    if (releaseMatch) {
      const heading = releaseMatch[1].trim();
      if (/^\[?unreleased\]?$/i.test(heading)) {
        release = { version: 'Unreleased', unreleased: true, sections: [] };
        releases.push(release);
        section = null;
        continue;
      }
      const parsed = /^\[?([^\]]+?)\]?(?:\s+-\s+(.+))?$/.exec(heading);
      if (!parsed) {
        release = null;
        section = null;
        continue;
      }
      const rawVersion = parsed[1].trim().replace(/^v/i, '');
      if (!/^\d+\.\d+\.\d+(?:[-+].+)?$/.test(rawVersion)) {
        release = null;
        section = null;
        continue;
      }
      release = {
        version: `v${rawVersion}`,
        date: parsed[2]?.trim(),
        sections: [],
      };
      releases.push(release);
      section = null;
      continue;
    }

    const sectionMatch = /^###\s+(.+?)\s*$/.exec(line);
    if (sectionMatch && release) {
      section = { title: sectionMatch[1].trim(), items: [] };
      release.sections.push(section);
      continue;
    }

    const itemMatch = /^[-*]\s+(.+?)\s*$/.exec(line);
    if (itemMatch && section) {
      section.items.push(itemMatch[1]);
    }
  }

  return releases
    .map((entry) => ({
      ...entry,
      sections: entry.sections.filter((part) => part.items.length > 0),
    }))
    .filter((entry) => entry.sections.length > 0);
}

/** Release notes rendered from CHANGELOG.md. */
export const CHANGELOG: ChangelogRelease[] = parseChangelog(changelogMarkdown);
