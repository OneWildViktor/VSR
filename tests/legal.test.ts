import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function readPublicFile(name: string): string {
  return readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
}

function flat(html: string): string {
  return html.replace(/\s+/g, ' ');
}

describe('legal pages', () => {
  it('ships the privacy policy with Google Limited Use disclosure and contact details', () => {
    const privacy = readPublicFile('privacy.html');
    expect(privacy).toContain('Privacy Policy');
    expect(privacy).toContain('1 January 2027');
    expect(privacy).toContain('viktor@onewildviktor.uk');
    expect(privacy).toContain('drive.file');
    expect(privacy).toContain('Google API Services User Data Policy');
    expect(privacy).toContain('Limited Use requirements');
    expect(flat(privacy)).toContain('You can optionally connect your own Google Drive');
    expect(flat(privacy)).toContain('automatic backups and Drive report saving off');
    expect(privacy).toContain('Google Drive is optional');
    expect(flat(privacy)).toContain('automatic backups and Drive report saving are off');
    expect(privacy).not.toContain('fully offline');
    expect(privacy).not.toContain('Connecting Google Drive is required to use the App');
    expect(privacy).not.toContain('local-first reporting app');
    expect(flat(privacy)).toContain('third-party token-broker service');
    expect(flat(privacy)).toContain('Delete all data in the App deletes the local database');
    expect(flat(privacy)).toContain('not encrypted at rest');
    expect(flat(privacy)).toContain('Delete local data only');
    expect(flat(privacy)).toContain('host-only');
    expect(flat(privacy)).toContain('Clearing your browser or app storage');
    expect(flat(privacy)).toContain('Cookies and browser storage');
    expect(flat(privacy)).toContain('vsr_drive_session');
    expect(flat(privacy)).toContain('vsr_drive_state');
    expect(flat(privacy)).toContain('one-way hash of your Google Drive account identifier');
    expect(flat(privacy)).toContain('real-time connection');
    expect(flat(privacy)).toContain('random device identifier');
    expect(flat(privacy)).toContain('strictly necessary');
    expect(flat(privacy)).toContain('VSR Backups');
    expect(flat(privacy)).toContain('Saved reports');
    expect(flat(privacy)).toContain('14 weeks or older are automatically deleted');
    expect(flat(privacy)).toContain('Courier cash collection details');
    expect(flat(privacy)).toContain('courier cash collections');
    expect(privacy).not.toContain('G4S');
    expect(flat(privacy)).toContain('No encryption');
    expect(flat(privacy)).not.toContain('is not uploaded to Google Drive');
    expect(flat(privacy)).not.toContain('report-snapshots');
    for (const internal of [
      'Oracle Cloud',
      'Cloudflare',
      'Durable Object',
      'WebSocket',
      'vsr-auth.onewildviktor.uk',
    ]) {
      expect(privacy).not.toContain(internal);
    }
  });

  it('links Privacy Policy and Terms of Service from the persistent site footer', () => {
    const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    expect(index).toContain('class="site-footer"');
    expect(index).toContain('href="./privacy.html"');
    expect(index).toContain('href="./terms.html"');
    expect(index).toContain('© 2026 OneWildViktor');
    const settings = readFileSync(new URL('../src/views/settings.ts', import.meta.url), 'utf8');
    expect(settings).not.toContain('legal-footer');
    const backupOverlay = readFileSync(new URL('../src/backup-overlay.ts', import.meta.url), 'utf8');
    expect(backupOverlay).not.toContain('legal-footer');
  });

  it('ships the start screen with a local-only option and clear storage messaging', () => {
    const connect = readFileSync(new URL('../connect.html', import.meta.url), 'utf8');
    expect(connect).toContain('class="hero-title"');
    expect(connect).toContain('Vik’s Store Report');
    expect(connect).not.toContain('<h1>Get started</h1>');
    expect(connect).toContain('connect-drive-btn');
    expect(connect).not.toContain('Try the app first');
    expect(connect).toContain('Local session only');
    expect(connect).not.toContain('fully offline');
    expect(connect).toContain('connect-drive-btn');
    expect(connect).toContain('./privacy.html');
    expect(connect).toContain('./terms.html');
    expect(connect).toContain('Use another Google account');
    expect(connect).toContain('Start fresh (delete old Google Drive backup)');
    expect(connect).toContain('Keep this device’s data');
    const connectScript = readFileSync(new URL('../src/connect.ts', import.meta.url), 'utf8');
    expect(connectScript).toContain('Login with Google');
    expect(connectScript).toContain('enableOfflineMode');
  });

  it('ships the MIT license and a commercial deployment note', () => {
    const license = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
    expect(license).toContain('MIT License');
    expect(license).toContain('Copyright (c) 2026 Viktor Dimov (OneWildViktor)');
    expect(license).toContain('Permission is hereby granted, free of charge');
    expect(license).not.toContain('Noncommercial Source License');

    const commercial = readFileSync(new URL('../COMMERCIAL.md', import.meta.url), 'utf8');
    expect(commercial).toContain('MIT License');
    expect(commercial).toContain('available to hire for deployment');
    expect(commercial).toContain('viktor@onewildviktor.uk');
  });

  it('ships the terms of service with governing law and backup responsibilities', () => {
    const terms = readPublicFile('terms.html');
    expect(terms).toContain('Terms of Service');
    expect(terms).toContain('1 January 2027');
    expect(terms).toContain('viktor@onewildviktor.uk');
    expect(terms).toContain('England and Wales');
    expect(terms).toContain('cannot be reset or recovered');
    expect(flat(terms)).toContain('third-party token-broker service');
    expect(terms).toContain('MIT License');
    expect(terms).toContain('https://github.com/OneWildViktor/VSR/blob/main/LICENSE');
    expect(flat(terms)).toContain('Deployment help is available for hire');
    expect(terms).toContain('Google Drive is optional');
    expect(terms).toContain('local-only mode');
    expect(terms).not.toContain('fully offline');
    expect(flat(terms)).toContain('automatic backup file');
    expect(flat(terms)).toContain('VSR Backups');
    expect(flat(terms)).toContain('Saved reports');
    expect(flat(terms)).toContain('Delete local data only');
    expect(flat(terms)).toContain('Clearing browser or app storage');
    expect(flat(terms)).toContain('VSR Backups');
    expect(flat(terms)).toContain('Saved reports');
    expect(flat(terms)).toContain('14 weeks or older are automatically deleted');
    expect(flat(terms)).toContain('courier cash collections');
    expect(terms).not.toContain('G4S');
    expect(flat(terms)).toContain('No encryption');
    expect(flat(terms)).not.toContain('report-snapshots');
    for (const internal of [
      'Oracle Cloud',
      'Cloudflare',
      'Durable Object',
      'vsr-auth.onewildviktor.uk',
    ]) {
      expect(terms).not.toContain(internal);
    }
  });
});
