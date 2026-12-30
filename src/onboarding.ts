const ONBOARDING_KEY = 'vsr:onboarding:v1';

interface TourStep {
  target: string | null;
  title: string;
  body: string;
  final?: boolean;
}

const STEPS: TourStep[] = [
  {
    target: '.tab[data-tab="daily"]',
    title: 'Daily',
    body: 'Log your daily takings, orders, cash reconciliation and refunds here.',
  },
  {
    target: '.tab[data-tab="weekly"]',
    title: 'Weekly',
    body: 'Edit report sections such as reasons, highlights, staff updates and maintenance here.',
  },
  {
    target: '.tab[data-tab="preview"]',
    title: 'Preview',
    body: 'Generate your weekly PDF report and review its warnings here.',
  },
  {
    target: '.tab[data-tab="settings"]',
    title: 'Settings',
    body: 'Change the store name, manager and cash deposit options you just set here.',
  },
  {
    target: '#backup-status-btn, #offline-mode-btn',
    title: 'Backups & data',
    body: 'Manage your backups, export or import data, change your encryption password and delete data here — in both Google Drive and local-only modes.',
    final: true,
  },
];

export function markOnboardingSeen(): void {
  try {
    localStorage.setItem(ONBOARDING_KEY, '1');
  } catch {
    // Private mode or blocked storage: the tour can simply show again later.
  }
}

export function shouldShowOnboarding(hasData: boolean): boolean {
  if (hasData) {
    markOnboardingSeen();
    return false;
  }
  try {
    return localStorage.getItem(ONBOARDING_KEY) !== '1';
  } catch {
    return true;
  }
}

export function startOnboardingTour(): void {
  if (document.querySelector('.onboarding-tour')) return;

  let index = 0;
  const root = document.createElement('div');
  root.className = 'onboarding-tour';
  root.innerHTML = `
    <div class="tour-blocker"></div>
    <div class="tour-spotlight" hidden></div>
    <section class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" tabindex="-1">
      <p class="tour-count" aria-live="polite"></p>
      <h2 id="tour-title" class="tour-title"></h2>
      <p class="tour-body"></p>
      <div class="tour-actions"></div>
    </section>
  `;
  document.body.appendChild(root);

  const blocker = root.querySelector<HTMLDivElement>('.tour-blocker')!;
  const spotlight = root.querySelector<HTMLDivElement>('.tour-spotlight')!;
  const card = root.querySelector<HTMLElement>('.tour-card')!;
  const countEl = root.querySelector<HTMLParagraphElement>('.tour-count')!;
  const titleEl = root.querySelector<HTMLHeadingElement>('.tour-title')!;
  const bodyEl = root.querySelector<HTMLParagraphElement>('.tour-body')!;
  const actionsEl = root.querySelector<HTMLDivElement>('.tour-actions')!;

  let currentTarget: HTMLElement | null = null;

  const positionCard = (): void => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const target = currentTarget;
    if (!target || !target.isConnected) {
      spotlight.hidden = true;
      blocker.classList.remove('is-spotlit');
      card.classList.add('is-centered');
      card.style.left = '';
      card.style.top = '';
      return;
    }

    card.classList.remove('is-centered');
    const rect = target.getBoundingClientRect();
    const pad = 6;
    const left = Math.max(8, rect.left - pad);
    const top = Math.max(8, rect.top - pad);
    const right = Math.min(vw - 8, rect.right + pad);
    const bottom = Math.min(vh - 8, rect.bottom + pad);

    spotlight.hidden = false;
    blocker.classList.add('is-spotlit');
    spotlight.style.left = `${left}px`;
    spotlight.style.top = `${top}px`;
    spotlight.style.width = `${Math.max(0, right - left)}px`;
    spotlight.style.height = `${Math.max(0, bottom - top)}px`;

    const gap = 14;
    const margin = 12;
    const cardW = Math.min(card.offsetWidth || 340, vw - margin * 2);
    const cardH = card.offsetHeight || 180;
    let cardLeft = Math.min(
      Math.max(margin, rect.left + rect.width / 2 - cardW / 2),
      vw - cardW - margin,
    );
    let cardTop: number;
    if (bottom + gap + cardH <= vh - margin) {
      cardTop = bottom + gap;
    } else if (top - gap - cardH >= margin) {
      cardTop = top - gap - cardH;
    } else {
      cardLeft = Math.max(margin, (vw - cardW) / 2);
      cardTop = Math.max(margin, vh - cardH - margin);
    }
    card.style.left = `${Math.round(cardLeft)}px`;
    card.style.top = `${Math.round(cardTop)}px`;
  };

  const close = (): void => {
    markOnboardingSeen();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', positionCard);
    window.removeEventListener('scroll', positionCard, true);
    root.remove();
  };

  const renderStep = (): void => {
    const step = STEPS[index];
    countEl.textContent = `Step ${index + 1} of ${STEPS.length}`;
    titleEl.textContent = step.title;
    bodyEl.textContent = step.body;

    if (step.final) {
      actionsEl.innerHTML = `
        <button type="button" class="btn ghost small" data-tour-action="back">Back</button>
        <span class="tour-nav">
          <button type="button" class="btn primary small" data-tour-action="done">Done</button>
        </span>
      `;
    } else {
      actionsEl.innerHTML = `
        <button type="button" class="btn ghost small" data-tour-action="skip">Skip tour</button>
        <span class="tour-nav">
          <button type="button" class="btn ghost small" data-tour-action="back"${index === 0 ? ' disabled' : ''}>Back</button>
          <button type="button" class="btn primary small" data-tour-action="next">Next</button>
        </span>
      `;
    }

    currentTarget = step.target ? document.querySelector<HTMLElement>(step.target) : null;
    if (currentTarget) {
      currentTarget.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
    requestAnimationFrame(() => {
      positionCard();
      const primary = actionsEl.querySelector<HTMLButtonElement>('.btn.primary');
      (primary ?? card).focus();
    });
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...card.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === card) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  card.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-tour-action]');
    if (!button) return;
    const action = button.dataset.tourAction;
    if (action === 'skip' || action === 'done') {
      close();
    } else if (action === 'back' && index > 0) {
      index -= 1;
      renderStep();
      positionCard();
    } else if (action === 'next' && index < STEPS.length - 1) {
      index += 1;
      renderStep();
      positionCard();
    }
  });

  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', positionCard);
  window.addEventListener('scroll', positionCard, true);
  renderStep();
  positionCard();
}
