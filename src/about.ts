import { applyAppUpdate, checkForAppUpdate } from './app-update';
import { esc, guardDialogBackdrop, isDialogBackdropClick } from './dom';
import { icons } from './icons';
import { isTutorialMode } from './tutorial-mode';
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
          <button type="button" class="about-pill" id="check-updates-btn">${icons.refresh}<span>Check for updates</span></button>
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
  </dialog>

  <dialog class="backup-dialog update-check-dialog" id="update-check-dialog" aria-labelledby="update-check-title">
    <div class="backup-dialog-card update-check-card" id="update-check-card" data-state="checking">
      <button type="button" class="icon-btn update-check-close" id="update-check-close" aria-label="Close update check" title="Close">${icons.x}</button>
      <div class="update-check-visual" aria-hidden="true">
        <span class="update-check-ring"></span>
        <span class="update-check-icon" id="update-check-icon">${icons.spinner}</span>
      </div>
      <h2 id="update-check-title">Checking for updates…</h2>
      <p class="muted" id="update-check-message">Looking for the latest version of Vik’s Store Report.</p>
      <div class="backup-dialog-actions update-check-actions" id="update-check-actions" hidden>
        <button type="button" class="btn ghost" id="update-check-ok">OK</button>
        <button type="button" class="btn primary" id="update-check-update-btn" hidden>Update now</button>
      </div>
    </div>
  </dialog>`;
}

export function initAboutDialog(root: HTMLElement): void {
  const aboutDialog = root.querySelector<HTMLDialogElement>('#about-dialog');
  const trigger = root.querySelector<HTMLButtonElement>('#site-about-btn');
  const updateCheckDialog = root.querySelector<HTMLDialogElement>('#update-check-dialog');
  const updateCheckCard = root.querySelector<HTMLDivElement>('#update-check-card');
  const updateCheckIcon = root.querySelector<HTMLSpanElement>('#update-check-icon');
  const updateCheckTitle = root.querySelector<HTMLHeadingElement>('#update-check-title');
  const updateCheckMessage = root.querySelector<HTMLParagraphElement>('#update-check-message');
  const updateCheckActions = root.querySelector<HTMLDivElement>('#update-check-actions');
  const updateCheckOk = root.querySelector<HTMLButtonElement>('#update-check-ok');
  const updateCheckUpdateBtn = root.querySelector<HTMLButtonElement>('#update-check-update-btn');
  const updateCheckClose = root.querySelector<HTMLButtonElement>('#update-check-close');
  const checkUpdatesBtn = root.querySelector<HTMLButtonElement>('#check-updates-btn');
  if (
    !aboutDialog ||
    !trigger ||
    !updateCheckDialog ||
    !updateCheckCard ||
    !updateCheckIcon ||
    !updateCheckTitle ||
    !updateCheckMessage ||
    !updateCheckActions ||
    !updateCheckOk ||
    !updateCheckUpdateBtn ||
    !updateCheckClose ||
    !checkUpdatesBtn
  ) {
    return;
  }

  guardDialogBackdrop(aboutDialog);
  guardDialogBackdrop(updateCheckDialog);

  const tutorialMode = isTutorialMode();
  if (tutorialMode) {
    checkUpdatesBtn.disabled = true;
    checkUpdatesBtn.title = 'Updates are disabled in tutorial mode';
    checkUpdatesBtn.setAttribute('aria-disabled', 'true');
  }

  const syncModalOpen = (): void => {
    document.body.classList.toggle('modal-open', Boolean(document.querySelector('dialog[open]')));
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

  let updateCheckRun = 0;

  const closeUpdateCheck = (): void => {
    if (updateCheckDialog.open) updateCheckDialog.close();
  };

  const runUpdateCheck = async (): Promise<void> => {
    const run = ++updateCheckRun;
    updateCheckCard.dataset.state = 'checking';
    updateCheckIcon.innerHTML = icons.spinner;
    updateCheckTitle.textContent = 'Checking for updates…';
    updateCheckMessage.textContent = 'Looking for the latest version of Vik’s Store Report.';
    updateCheckActions.hidden = true;
    updateCheckOk.hidden = false;
    updateCheckUpdateBtn.hidden = true;
    if (!updateCheckDialog.open) {
      updateCheckDialog.showModal();
      document.body.classList.add('modal-open');
    }
    const result = await checkForAppUpdate();
    if (run !== updateCheckRun || !updateCheckDialog.open || !updateCheckCard.isConnected) return;
    if (result === 'available') {
      updateCheckCard.dataset.state = 'available';
      updateCheckIcon.innerHTML = icons.check;
      updateCheckTitle.textContent = 'Update available';
      updateCheckMessage.textContent = 'A new version of Vik’s Store Report is ready to install.';
      updateCheckActions.hidden = false;
      updateCheckOk.hidden = true;
      updateCheckUpdateBtn.hidden = false;
      requestAnimationFrame(() => updateCheckUpdateBtn.focus());
    } else if (result === 'up-to-date') {
      updateCheckCard.dataset.state = 'done';
      updateCheckIcon.innerHTML = icons.check;
      updateCheckTitle.textContent = 'You’re on the latest version';
      updateCheckMessage.textContent = `Version '${APP_RELEASE}' is up to date.`;
      updateCheckActions.hidden = false;
      updateCheckOk.hidden = false;
      updateCheckUpdateBtn.hidden = true;
      requestAnimationFrame(() => updateCheckOk.focus());
    } else {
      updateCheckCard.dataset.state = 'error';
      updateCheckIcon.innerHTML = icons.alert;
      updateCheckTitle.textContent = 'Couldn’t check for updates';
      updateCheckMessage.textContent = 'Check your connection and try again.';
      updateCheckActions.hidden = false;
      updateCheckOk.hidden = false;
      updateCheckUpdateBtn.hidden = true;
      requestAnimationFrame(() => updateCheckOk.focus());
    }
  };

  checkUpdatesBtn.addEventListener('click', () => {
    if (tutorialMode) return;
    void runUpdateCheck();
  });
  updateCheckClose.addEventListener('click', closeUpdateCheck);
  updateCheckOk.addEventListener('click', closeUpdateCheck);
  updateCheckUpdateBtn.addEventListener('click', () => {
    closeUpdateCheck();
    void applyAppUpdate();
  });
  updateCheckDialog.addEventListener('click', (event) => {
    if (isDialogBackdropClick(updateCheckDialog, event)) closeUpdateCheck();
  });
  updateCheckDialog.addEventListener('cancel', (event) => {
    if (event.target !== updateCheckDialog) return;
    event.preventDefault();
    closeUpdateCheck();
  });
  updateCheckDialog.addEventListener('close', () => {
    updateCheckRun += 1;
    syncModalOpen();
    if (aboutDialog.open) checkUpdatesBtn.focus();
  });
}
