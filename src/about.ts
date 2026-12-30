import { esc, guardDialogBackdrop, isDialogBackdropClick } from './dom';
import { icons } from './icons';
import { APP_RELEASE } from './version';

const globeIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20M12 2a15.3 15.3 0 0 0 0 20"/></svg>`;

export function aboutDialogHtml(): string {
  return `<dialog class="backup-dialog about-dialog" id="about-dialog" aria-labelledby="about-title">
    <div class="about-card">
      <button type="button" class="about-close" id="about-close" aria-label="Close About" title="Close">${icons.x}</button>
      <div class="about-hero">
        <img class="about-logo" src="./favicon.svg" alt="">
        <p class="about-kicker">Shop report generator</p>
        <h2 class="about-title" id="about-title">Vik's Store Report</h2>
        <div class="about-meta">
          <a class="about-version" id="version-btn" href="https://github.com/OneWildViktor/VSR" target="_blank" rel="noopener noreferrer" aria-label="Version ${esc(APP_RELEASE)} — open GitHub repository">${esc(APP_RELEASE)} <span>GitHub ↗</span></a>
        </div>
      </div>
      <div class="about-footer">
        <div class="about-developer">
          <span>Built by</span>
          <strong>OneWildViktor</strong>
        </div>
        <div class="about-socials">
          <a class="about-social" href="https://onewildviktor.uk/" target="_blank" rel="noopener noreferrer" aria-label="onewildviktor.uk" title="onewildviktor.uk">${globeIcon}</a>
          <a class="about-social" href="https://x.com/onewildviktor" target="_blank" rel="noopener noreferrer" aria-label="onewildviktor on X" title="X">${icons.xSocial}</a>
        </div>
      </div>
    </div>
  </dialog>`;
}

export function initAboutDialog(root: HTMLElement): void {
  const aboutDialog = root.querySelector<HTMLDialogElement>('#about-dialog');
  const trigger = root.querySelector<HTMLButtonElement>('#site-about-btn');
  if (!aboutDialog || !trigger) return;

  guardDialogBackdrop(aboutDialog);

  const syncModalOpen = (): void => {
    document.body.classList.toggle(
      'modal-open',
      Boolean(document.querySelector('dialog[open]')) ||
        Boolean(document.querySelector('#backups-overlay:not([hidden])')),
    );
  };

  const closeAbout = (): void => {
    if (aboutDialog.open) aboutDialog.close();
  };

  trigger.addEventListener('click', () => {
    if (aboutDialog.open) {
      closeAbout();
      return;
    }
    aboutDialog.showModal();
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => root.querySelector<HTMLButtonElement>('#about-close')?.focus());
  });

  root.querySelector<HTMLButtonElement>('#about-close')?.addEventListener('click', closeAbout);
  aboutDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(aboutDialog, event)) closeAbout();
  });
  aboutDialog.addEventListener('cancel', (event) => {
    if (event.target !== aboutDialog) return;
    event.preventDefault();
    closeAbout();
  });
  aboutDialog.addEventListener('close', () => {
    syncModalOpen();
    trigger.focus();
  });
}
