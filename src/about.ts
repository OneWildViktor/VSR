import { esc, guardDialogBackdrop, isDialogBackdropClick } from './dom';
import { icons } from './icons';
import { APP_RELEASE } from './version';

export function aboutDialogHtml(): string {
  return `<dialog class="backup-dialog about-dialog" id="about-dialog" aria-labelledby="about-title">
    <div class="backup-dialog-card about-dialog-card">
      <button type="button" class="icon-btn small about-dialog-close" id="about-close" aria-label="Close About" title="Close">${icons.x}</button>
      <h2 class="about-dialog-title" id="about-title">About</h2>
      <div class="about-main">
        <p class="about-name-line">
          <strong>Vik's Store Report (VSR)</strong>
        </p>
        <div class="about-meta">
          <a class="about-pill about-version" id="version-btn" href="https://github.com/OneWildViktor/VSR" target="_blank" rel="noopener noreferrer" aria-label="Version ${esc(APP_RELEASE)} — open GitHub repository">${esc(APP_RELEASE)}</a>
        </div>
      </div>
      <div class="about-details">
        <p>
          Developer: <strong>OneWildViktor</strong>
          <a class="about-link about-site" href="https://onewildviktor.uk/" target="_blank" rel="noopener noreferrer" aria-label="onewildviktor.uk" title="onewildviktor.uk">${icons.siteMark}</a>
          <a class="about-link about-x" href="https://x.com/onewildviktor" target="_blank" rel="noopener noreferrer" aria-label="onewildviktor on X" title="X">${icons.xSocial}</a>
        </p>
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
