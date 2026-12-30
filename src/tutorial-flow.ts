import { prefersReducedMotion } from './dom';
import { formatMoney } from './format';
import {
  exitTutorial,
  tutorialMissingDate,
  unlockTutorialEditing,
} from './tutorial-mode';
import { TUTORIAL_RECEIPT_IDS, TUTORIAL_SUNDAY_TAKINGS } from './tutorial-constants';
import { getTutorialReceipt } from './tutorial-receipts';

type TutorialPhase =
  | 'intro'
  | 'entry'
  | 'opening'
  | 'amount'
  | 'update'
  | 'weekly'
  | 'weekly-loading'
  | 'reasons'
  | 'reasons-opening'
  | 'section-explain'
  | 'section-closing'
  | 'g4s'
  | 'g4s-opening'
  | 'g4s-receipt'
  | 'g4s-save'
  | 'g4s-saving'
  | 'preview'
  | 'preview-loading'
  | 'preview-explore'
  | 'preview-top'
  | 'preview-generate'
  | 'preview-encrypt-opening'
  | 'preview-encrypt'
  | 'preview-generating'
  | 'preview-ready'
  | 'complete'
  | 'done';

/** Prefixes shown while the tutorial visibly types an amount into an input. */
export function amountTypingSequence(value: string): string[] {
  const trimmed = value.trim();
  const steps: string[] = [];
  for (let index = 1; index <= trimmed.length; index += 1) {
    const prefix = trimmed.slice(0, index);
    if (!/^\d+(?:\.\d+)?$/.test(prefix)) continue;
    if (steps[steps.length - 1] === prefix) continue;
    steps.push(prefix);
  }
  return steps;
}

function actionButton(action: 'next', label: string, className: string): string {
  return `<button type="button" class="${className}" data-tutorial-action="${action}">${label}</button>`;
}

export function startTutorialFlow(): void {
  if (
    document.querySelector('.tutorial-flow-root') ||
    document.querySelector('.tutorial-inline-popup')
  ) {
    return;
  }

  const targetDate = tutorialMissingDate();
  let phase: TutorialPhase = 'intro';
  let root: HTMLDivElement | null = null;
  let card: HTMLElement | null = null;
  let inlineCard: HTMLElement | null = null;
  let overlayTarget: HTMLElement | null = null;
  let activeModal: HTMLDialogElement | null = null;
  let grossInput: HTMLInputElement | null = null;
  let saveButton: HTMLButtonElement | null = null;
  let modalOverlay: HTMLDivElement | null = null;
  let modalSpotlightTarget: HTMLElement | null = null;
  let modalScrollContainer: HTMLElement | null = null;
  let previewScrollHandler: (() => void) | null = null;
  let typeTimer: number | undefined;

  const positionOverlay = (): void => {
    if (!root || !overlayTarget || !overlayTarget.isConnected) return;
    const spotlight = root.querySelector<HTMLDivElement>('.tutorial-flow-spotlight');
    const flowCard = root.querySelector<HTMLElement>('.tutorial-flow-card');
    if (!spotlight || !flowCard) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = overlayTarget.getBoundingClientRect();
    const targetVisible =
      rect.bottom > 8 && rect.top < vh - 8 && rect.right > 8 && rect.left < vw - 8;
    const pad = 6;
    const margin = 12;
    const cardWidth = Math.min(flowCard.offsetWidth || 340, vw - margin * 2);
    const cardHeight = flowCard.offsetHeight || 180;

    if (!targetVisible) {
      root.style.backgroundColor = 'rgba(18, 14, 13, 0.62)';
      spotlight.hidden = true;
      flowCard.style.left = `${Math.round(Math.max(margin, (vw - cardWidth) / 2))}px`;
      flowCard.style.top = `${Math.round(Math.max(margin, vh - cardHeight - margin))}px`;
      return;
    }
    root.style.backgroundColor = '';
    const left = Math.max(8, rect.left - pad);
    const top = Math.max(8, rect.top - pad);
    const right = Math.min(vw - 8, rect.right + pad);
    const bottom = Math.min(vh - 8, rect.bottom + pad);

    spotlight.hidden = false;
    spotlight.style.left = `${left}px`;
    spotlight.style.top = `${top}px`;
    spotlight.style.width = `${Math.max(0, right - left)}px`;
    spotlight.style.height = `${Math.max(0, bottom - top)}px`;

    const gap = 14;
    let cardLeft = Math.min(
      Math.max(margin, rect.left + rect.width / 2 - cardWidth / 2),
      vw - cardWidth - margin,
    );
    let cardTop: number;
    if (bottom + gap + cardHeight <= vh - margin) {
      cardTop = bottom + gap;
    } else if (top - gap - cardHeight >= margin) {
      cardTop = top - gap - cardHeight;
    } else {
      cardLeft = Math.max(margin, (vw - cardWidth) / 2);
      cardTop = Math.max(margin, vh - cardHeight - margin);
    }
    flowCard.style.left = `${Math.round(cardLeft)}px`;
    flowCard.style.top = `${Math.round(cardTop)}px`;
  };

  const positionModalSpotlight = (): void => {
    if (
      !activeModal ||
      !modalOverlay ||
      !modalSpotlightTarget ||
      !modalSpotlightTarget.isConnected
    ) {
      return;
    }
    const modalRect = activeModal.getBoundingClientRect();
    const targetRect = modalSpotlightTarget.getBoundingClientRect();
    const width = activeModal.clientWidth;
    const height = activeModal.clientHeight;
    const contentLeft = modalRect.left + activeModal.clientLeft;
    const contentTop = modalRect.top + activeModal.clientTop;
    const pad = 6;
    const holeLeft = Math.max(0, Math.min(width, targetRect.left - contentLeft - pad));
    const holeTop = Math.max(0, Math.min(height, targetRect.top - contentTop - pad));
    const holeRight = Math.max(
      holeLeft,
      Math.min(width, targetRect.right - contentLeft + pad),
    );
    const holeBottom = Math.max(
      holeTop,
      Math.min(height, targetRect.bottom - contentTop + pad),
    );
    const holeWidth = holeRight - holeLeft;
    const holeHeight = holeBottom - holeTop;

    const boxes = modalOverlay.querySelectorAll<HTMLElement>('.tutorial-modal-dim');
    const setBox = (
      el: HTMLElement | undefined,
      left: number,
      top: number,
      boxWidth: number,
      boxHeight: number,
    ): void => {
      if (!el) return;
      const visible = boxWidth > 0 && boxHeight > 0;
      el.style.display = visible ? 'block' : 'none';
      if (!visible) return;
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.style.width = `${Math.round(boxWidth)}px`;
      el.style.height = `${Math.round(boxHeight)}px`;
    };

    setBox(boxes[0], 0, 0, width, holeTop);
    setBox(boxes[1], 0, holeBottom, width, height - holeBottom);
    setBox(boxes[2], 0, holeTop, holeLeft, holeHeight);
    setBox(boxes[3], holeRight, holeTop, width - holeRight, holeHeight);

    const ring = modalOverlay.querySelector<HTMLElement>('.tutorial-modal-ring');
    if (ring) {
      ring.style.left = `${Math.round(holeLeft)}px`;
      ring.style.top = `${Math.round(holeTop)}px`;
      ring.style.width = `${Math.round(holeWidth)}px`;
      ring.style.height = `${Math.round(holeHeight)}px`;
    }
  };

  const mountModalSpotlight = (
    modal: HTMLDialogElement,
    target: HTMLElement,
  ): void => {
    modalSpotlightTarget = target;
    if (!modalOverlay || !modalOverlay.isConnected) {
      modalOverlay = document.createElement('div');
      modalOverlay.className = 'tutorial-modal-overlay';
      modalOverlay.setAttribute('aria-hidden', 'true');
      modalOverlay.innerHTML = `
        <div class="tutorial-modal-dim"></div>
        <div class="tutorial-modal-dim"></div>
        <div class="tutorial-modal-dim"></div>
        <div class="tutorial-modal-dim"></div>
        <div class="tutorial-modal-ring"></div>
      `;
    }
    if (modalOverlay.parentElement !== modal) modal.appendChild(modalOverlay);

    if (!modalScrollContainer || !modalScrollContainer.isConnected) {
      if (modalScrollContainer) {
        modalScrollContainer.removeEventListener('scroll', positionModalSpotlight);
      }
      modalScrollContainer = modal.querySelector<HTMLElement>('.section-modal-body');
      modalScrollContainer?.addEventListener('scroll', positionModalSpotlight, {
        passive: true,
      });
    }
    window.addEventListener('resize', positionModalSpotlight);
    positionModalSpotlight();
    requestAnimationFrame(positionModalSpotlight);
  };

  const clearOverlay = (): void => {
    root?.remove();
    root = null;
    card = null;
    overlayTarget = null;
    window.removeEventListener('resize', positionOverlay);
    window.removeEventListener('scroll', positionOverlay, true);
  };

  const detachModalSpotlight = (): void => {
    window.removeEventListener('resize', positionModalSpotlight);
    modalScrollContainer?.removeEventListener('scroll', positionModalSpotlight);
    modalOverlay?.remove();
    modalOverlay = null;
    modalSpotlightTarget = null;
    modalScrollContainer = null;
  };

  const clearModalCard = (): void => {
    inlineCard?.remove();
    inlineCard = null;
    activeModal?.classList.remove('is-tutorial-choice');
    activeModal?.removeAttribute('data-tutorial-editable');
    activeModal?.querySelectorAll('.is-tutorial-target, .tutorial-target-field').forEach((element) => {
      element.classList.remove('is-tutorial-target', 'tutorial-target-field');
    });
    detachModalSpotlight();
    activeModal = null;
  };

  const clearDailyStepUi = (): void => {
    if (typeTimer !== undefined) {
      window.clearTimeout(typeTimer);
      typeTimer = undefined;
    }
    grossInput?.closest('.field')?.classList.remove('tutorial-target-field');
    if (saveButton?.isConnected) saveButton.disabled = false;
    clearModalCard();
    grossInput = null;
    saveButton = null;
  };

  const cleanup = (): void => {
    if (phase === 'done') return;
    phase = 'done';
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('keydown', onDocumentKeydown, true);
    document.removeEventListener('pointerdown', blockOutsidePointer, true);
    document.removeEventListener('mousedown', blockOutsidePointer, true);
    document.removeEventListener('touchstart', blockOutsidePointer, true);
    window.removeEventListener('vsr-daily-saved', onDailySaved);
    if (previewScrollHandler) {
      window.removeEventListener('scroll', previewScrollHandler);
      previewScrollHandler = null;
    }
    document.body.classList.remove('modal-open', 'tutorial-flow-active');

    clearOverlay();
    clearDailyStepUi();
  };

  const onDailySaved = (event: Event): void => {
    if (phase !== 'update') return;
    const date = (event as CustomEvent<{ date?: string }>).detail?.date;
    if (date !== targetDate) return;
    clearDailyStepUi();
    showWeeklyStep();
  };

  const startUpdateStep = (): void => {
    if (phase !== 'amount' || !activeModal || !saveButton || !inlineCard) return;
    phase = 'update';
    inlineCard.querySelector('.tutorial-flow-actions')?.remove();
    grossInput?.closest('.field')?.classList.remove('tutorial-target-field');
    saveButton.disabled = false;
    saveButton.classList.add('is-tutorial-target');

    const title = inlineCard.querySelector<HTMLElement>('.tutorial-flow-title');
    const body = inlineCard.querySelector<HTMLElement>('.tutorial-flow-body');
    if (title) title.textContent = 'Press Update daily summary';
    if (body) {
      body.innerHTML = `Sunday’s takings are filled in. Press the highlighted <strong>Update daily summary</strong> button to save the day.`;
    }
    mountModalSpotlight(activeModal, saveButton);
  };

  const showInlineCard = (
    copy: { eyebrow: string; title: string; body: string },
    includeNext: boolean,
    onNext?: () => void,
  ): HTMLElement | null => {
    if (!activeModal) return null;
    inlineCard?.remove();
    const foot = activeModal.querySelector<HTMLElement>(
      '.daily-modal-foot, .section-modal-foot, .backup-dialog-actions',
    );
    if (!foot) return null;
    inlineCard = document.createElement('section');
    inlineCard.className = 'tutorial-inline-popup';
    inlineCard.setAttribute('aria-label', 'Tutorial step');
    const actionsHtml = includeNext
      ? `<div class="tutorial-flow-actions">
           ${actionButton('next', 'Next', 'btn primary small')}
         </div>`
      : '';
    inlineCard.innerHTML = `
      <div class="tutorial-flow-copy">
        <p class="tutorial-flow-eyebrow">${copy.eyebrow}</p>
        <h2 class="tutorial-flow-title">${copy.title}</h2>
        <p class="tutorial-flow-body">${copy.body}</p>
      </div>
      ${actionsHtml}
    `;
    if (includeNext) {
      const nextBtn = inlineCard.querySelector<HTMLButtonElement>('[data-tutorial-action="next"]');
      if (nextBtn) nextBtn.disabled = true;
    }
    inlineCard.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
        '[data-tutorial-action]',
      );
      if (!button) return;
      event.stopPropagation();
      const action = button.dataset.tutorialAction;
      if (action === 'exit') {
        cleanup();
        exitTutorial();
      } else if (action === 'next' && !button.disabled) {
        onNext?.();
      }
    });
    foot.insertAdjacentElement('beforebegin', inlineCard);
    return inlineCard;
  };

  const beginAmountStep = (
    modal: HTMLDialogElement,
    gross: HTMLInputElement,
  ): void => {
    if (phase !== 'opening') return;
    clearOverlay();

    activeModal = modal;
    grossInput = gross;
    saveButton = modal.querySelector<HTMLButtonElement>('#daily-save-btn');
    phase = 'amount';

    const field = gross.closest<HTMLElement>('.field');
    field?.classList.add('tutorial-target-field');
    if (saveButton) saveButton.disabled = true;
    gross.blur();

    const cardEl = showInlineCard(
      {
        eyebrow: 'Tutorial · Missing info',
        title: 'Entering Sunday’s takings',
        body: 'Watch the Daily takings field as we enter the missing amount.',
      },
      true,
      startUpdateStep,
    );
    if (!cardEl) {
      cleanup();
      return;
    }
    mountModalSpotlight(modal, field ?? gross);

    const sequence = amountTypingSequence(TUTORIAL_SUNDAY_TAKINGS);
    gross.value = '';
    gross.dispatchEvent(new Event('input', { bubbles: true }));
    let sequenceIndex = 0;
    const delay = prefersReducedMotion() ? 0 : 110;

    const typeNext = (): void => {
      if (phase !== 'amount') return;
      if (sequenceIndex >= sequence.length) {
        const body = cardEl.querySelector<HTMLElement>('.tutorial-flow-body');
        const nextBtn = cardEl.querySelector<HTMLButtonElement>(
          '[data-tutorial-action="next"]',
        );
        const formatted = formatMoney(Number(TUTORIAL_SUNDAY_TAKINGS), 'GBP');
        if (body) {
          body.innerHTML = `We’ve entered <strong>${formatted}</strong>. Press <strong>Next</strong> to continue.`;
        }
        if (nextBtn) {
          nextBtn.disabled = false;
          nextBtn.focus({ preventScroll: true });
        }
        return;
      }
      gross.value = sequence[sequenceIndex] ?? '';
      gross.dispatchEvent(new Event('input', { bubbles: true }));
      sequenceIndex += 1;
      typeTimer = window.setTimeout(typeNext, delay);
    };
    if (delay === 0) {
      gross.value = TUTORIAL_SUNDAY_TAKINGS;
      gross.dispatchEvent(new Event('input', { bubbles: true }));
      sequenceIndex = sequence.length;
      typeNext();
    } else {
      typeTimer = window.setTimeout(typeNext, 220);
    }
  };

  const waitForEditor = (attempt = 0): void => {
    if (phase !== 'opening') return;
    const modal = document.querySelector<HTMLDialogElement>('#daily-modal[open]');
    const gross = document.querySelector<HTMLInputElement>('#d-gross');
    if (modal && gross) {
      beginAmountStep(modal, gross);
      return;
    }
    if (attempt < 30) {
      window.requestAnimationFrame(() => waitForEditor(attempt + 1));
    } else {
      cleanup();
    }
  };

  const isAllowedInteractionTarget = (target: Element): boolean => {
    if (root?.contains(target) || inlineCard?.contains(target)) return true;
    if (target.closest('.image-overlay')) return true;
    if (phase === 'preview-ready' && target.closest('#report-ready-dialog')) return true;

    switch (phase) {
      case 'entry':
        return Boolean(
          target.closest(`.entry-main[data-pick="${CSS.escape(targetDate)}"]`),
        );
      case 'update':
        return Boolean(target.closest('#daily-save-btn'));
      case 'weekly':
        return Boolean(target.closest('.tab[data-tab="weekly"]'));
      case 'reasons':
        return Boolean(target.closest('[data-section-toggle="reasons"]'));
      case 'section-explain':
        return Boolean(
          (document.querySelector('#entry-dialog[open]') && target.closest('#entry-dialog')) ||
            activeModal?.contains(target),
        );
      case 'g4s':
        return Boolean(target.closest('#open-g4s-btn'));
      case 'g4s-receipt':
        return Boolean(target.closest('.receipt-pick'));
      case 'g4s-save':
        return Boolean(target.closest('#g4s-save'));
      case 'preview':
        return Boolean(target.closest('.tab[data-tab="preview"]'));
      case 'preview-explore':
        return Boolean(target.closest('[data-receipt-slot]'));
      case 'preview-top':
        return Boolean(target.closest('#back-to-top'));
      case 'preview-generate':
        return Boolean(target.closest('#generate-pdf'));
      case 'preview-encrypt':
        return Boolean(target.closest('#pdf-encryption-yes, #pdf-encryption-no'));
      case 'complete':
        return Boolean(root?.contains(target));
      default:
        return false;
    }
  };

  const blockOutsidePointer = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (isAllowedInteractionTarget(target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };

  const onDocumentClick = (event: MouseEvent): void => {
    const target = event.target as Element | null;
    if (!target) return;

    if (target.closest('.image-overlay')) return;
    if (root?.contains(target) || inlineCard?.contains(target)) return;
    if (phase === 'preview-ready' && target.closest('#report-ready-dialog')) return;

    if (phase === 'entry') {
      const entry = target.closest<HTMLButtonElement>(
        `.entry-main[data-pick="${CSS.escape(targetDate)}"]`,
      );
      if (entry) {
        phase = 'opening';
        window.setTimeout(() => waitForEditor(), 0);
        return;
      }
    } else if (phase === 'update') {
      const update = target.closest<HTMLButtonElement>('#daily-save-btn');
      if (update && !update.disabled) return;
    } else if (phase === 'weekly') {
      const weeklyTab = target.closest<HTMLButtonElement>('.tab[data-tab="weekly"]');
      if (weeklyTab) {
        phase = 'weekly-loading';
        clearOverlay();
        window.setTimeout(() => waitForWeeklyReasons(), 0);
        return;
      }
    } else if (phase === 'reasons') {
      const reasonsToggle = target.closest<HTMLButtonElement>(
        '[data-section-toggle="reasons"]',
      );
      if (reasonsToggle) {
        phase = 'reasons-opening';
        clearOverlay();
        window.setTimeout(() => waitForReasonsModal(), 0);
        return;
      }
    } else if (phase === 'section-explain') {
      if (document.querySelector('#entry-dialog[open]')) {
        if (target.closest('#entry-dialog')) return;
      } else {
        const closing =
          target === activeModal ||
          target.closest('#section-modal-done') ||
          target.closest('#section-modal-close');
        if (closing) {
          phase = 'section-closing';
          clearModalCard();
          window.setTimeout(() => waitForSectionClosed(), 0);
          return;
        }
        if (activeModal?.contains(target)) return;
      }
    } else if (phase === 'g4s') {
      const g4sButton = target.closest<HTMLButtonElement>('#open-g4s-btn');
      if (g4sButton) {
        phase = 'g4s-opening';
        clearOverlay();
        window.setTimeout(() => waitForG4sDialog(), 0);
        return;
      }
    } else if (phase === 'g4s-receipt') {
      const receiptPick = target.closest<HTMLElement>('.receipt-pick');
      if (receiptPick) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        attachTutorialG4sReceipt();
        return;
      }
    } else if (phase === 'g4s-save') {
      const saveButton = target.closest<HTMLButtonElement>('#g4s-save');
      if (saveButton && !saveButton.disabled) {
        phase = 'g4s-saving';
        const title = inlineCard?.querySelector<HTMLElement>('.tutorial-flow-title');
        const body = inlineCard?.querySelector<HTMLElement>('.tutorial-flow-body');
        if (title) title.textContent = 'Saving collection';
        if (body) body.innerHTML = 'The courier receipt is attached. Saving the G4S collection…';
        window.setTimeout(() => waitForG4sSaved(), 0);
        return;
      }
    } else if (phase === 'preview') {
      const previewTab = target.closest<HTMLButtonElement>('.tab[data-tab="preview"]');
      if (previewTab) {
        phase = 'preview-loading';
        clearOverlay();
        window.setTimeout(() => waitForPreviewLoaded(), 0);
        return;
      }
    } else if (phase === 'preview-explore') {
      const receiptSlot = target.closest('[data-receipt-slot]');
      if (receiptSlot) return;
    } else if (phase === 'preview-top') {
      const backToTop = target.closest<HTMLButtonElement>('#back-to-top');
      if (backToTop) {
        showPreviewGenerateStep();
        return;
      }
    } else if (phase === 'preview-generate') {
      const generateButton = target.closest<HTMLButtonElement>('#generate-pdf');
      if (generateButton && !generateButton.disabled) {
        phase = 'preview-encrypt-opening';
        clearOverlay();
        window.setTimeout(() => waitForEncryptionDialog(), 0);
        return;
      }
    } else if (phase === 'preview-encrypt') {
      const choice = target.closest<HTMLButtonElement>(
        '#pdf-encryption-yes, #pdf-encryption-no',
      );
      if (choice && !choice.disabled) {
        phase = 'preview-generating';
        clearModalCard();
        window.setTimeout(() => waitForReportReady(), 0);
        return;
      }
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  };

  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (document.querySelector('.image-overlay')) return;
      if (phase === 'preview-ready' && document.querySelector('#report-ready-dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    }
    if (event.key === 'Tab') {
      const active = document.activeElement;
      const inFlowCard = active instanceof Element && (root?.contains(active) || inlineCard?.contains(active));
      if (inFlowCard) {
        const container = inlineCard?.contains(active) ? inlineCard : root;
        const focusables = container
          ? [
              ...container.querySelectorAll<HTMLElement>(
                'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
              ),
            ]
          : [];
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const index = focusables.indexOf(active as HTMLElement);
        const next = event.shiftKey
          ? focusables[(index - 1 + focusables.length) % focusables.length]
          : focusables[(index + 1) % focusables.length];
        if (next) next.focus({ preventScroll: true });
        event.preventDefault();
        return;
      }
      const inAllowedDialog =
        active instanceof Element &&
        (activeModal?.contains(active) ||
          (phase === 'preview-ready' && Boolean(active.closest('#report-ready-dialog'))));
      if (!inAllowedDialog) {
        const focusTarget =
          inlineCard?.querySelector<HTMLElement>('button:not(:disabled)') ??
          activeModal?.querySelector<HTMLElement>(
            'textarea:not(:disabled), input:not(:disabled), select:not(:disabled), button:not(:disabled)',
          ) ??
          root?.querySelector<HTMLElement>('button:not(:disabled), .tutorial-flow-card');
        focusTarget?.focus({ preventScroll: true });
        event.preventDefault();
      }
      return;
    }
    if (event.key !== 'Enter') return;
    if (phase === 'amount' || phase === 'opening') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    }
    if (phase === 'update' && document.activeElement !== saveButton) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };

  const bindOverlayActions = (
    overlayCard: HTMLElement | null,
    onNext?: () => void,
  ): void => {
    overlayCard?.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
        '[data-tutorial-action]',
      );
      if (!button) return;
      event.stopPropagation();
      const action = button.dataset.tutorialAction;
      if (action === 'exit') {
        cleanup();
        exitTutorial();
      } else if (action === 'next') {
        onNext?.();
      }
    });
  };

  const attachOverlay = (
    target: HTMLElement,
    html: string,
    focusSelector: string,
    onNext?: () => void,
  ): void => {
    clearOverlay();
    overlayTarget = target;
    root = document.createElement('div');
    root.className = 'tutorial-flow-root';
    root.innerHTML = html;
    document.body.appendChild(root);
    card = root.querySelector<HTMLElement>('.tutorial-flow-card');
    bindOverlayActions(card, onNext);
    window.addEventListener('resize', positionOverlay);
    window.addEventListener('scroll', positionOverlay, true);
    requestAnimationFrame(() => {
      positionOverlay();
      root
        ?.querySelector<HTMLElement>(focusSelector)
        ?.focus({ preventScroll: true });
    });
  };

  const showDailyIntroStep = (): void => {
    const dailyTab = document.querySelector<HTMLButtonElement>('.tab[data-tab="daily"]');
    if (!dailyTab) {
      showEntryStep();
      return;
    }
    attachOverlay(
      dailyTab,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Daily</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Start in Daily</h2>
        <p class="tutorial-flow-body">Daily is where you log each day’s takings, orders, cash reconciliation and refunds. Weekly reports build from these entries.</p>
        <div class="tutorial-flow-actions">
          <button type="button" class="btn primary small" data-tutorial-action="next">Next</button>
        </div>
      </section>
      `,
      '[data-tutorial-action="next"]',
      () => {
        phase = 'entry';
        showEntryStep();
      },
    );
  };

  const showEntryStep = (): void => {
    const entry = document.querySelector<HTMLButtonElement>(
      `.entry-main[data-pick="${CSS.escape(targetDate)}"]`,
    );
    if (!entry) {
      cleanup();
      return;
    }
    entry.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    attachOverlay(
      entry,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Missing info</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Sunday’s takings are missing</h2>
        <p class="tutorial-flow-body">Tap the highlighted <strong>Missing info</strong> entry for Sunday to open it.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Tap the entry to continue</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const showWeeklyStep = (): void => {
    const weeklyTab = document.querySelector<HTMLButtonElement>('.tab[data-tab="weekly"]');
    if (!weeklyTab) {
      cleanup();
      return;
    }
    phase = 'weekly';
    attachOverlay(
      weeklyTab,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Weekly</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Next, open Weekly</h2>
        <p class="tutorial-flow-body">Weekly is where you review the week’s performance and complete the report sections used in your PDF report. Press the highlighted <strong>Weekly</strong> tab to open it.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Press the Weekly tab to continue</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const showReasonsStep = (): void => {
    const reasonsSection = document.querySelector<HTMLElement>(
      '.note-section[data-note-section="reasons"]',
    );
    if (!reasonsSection) {
      cleanup();
      return;
    }
    phase = 'reasons';
    reasonsSection.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    attachOverlay(
      reasonsSection,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Weekly</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Reasons is at the bottom of Weekly</h2>
        <p class="tutorial-flow-body">We’ve jumped to the <strong>Reasons for being up or down vs previous week</strong> section at the bottom of Weekly. Tap it to open the report section.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Tap Reasons to continue</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const waitForWeeklyReasons = (attempt = 0): void => {
    if (phase !== 'weekly-loading') return;
    const reasonsSection = document.querySelector<HTMLElement>(
      '.note-section[data-note-section="reasons"]',
    );
    if (reasonsSection && location.hash === '#weekly') {
      showReasonsStep();
      return;
    }
    if (attempt < 40) {
      window.requestAnimationFrame(() => waitForWeeklyReasons(attempt + 1));
    } else {
      cleanup();
    }
  };

  const showSectionExplainStep = (): void => {
    const modal = document.querySelector<HTMLDialogElement>('#section-modal[open]');
    if (!modal) {
      cleanup();
      return;
    }
    activeModal = modal;
    phase = 'section-explain';
    modal.setAttribute('data-tutorial-editable', 'true');
    const cardEl = showInlineCard(
      {
        eyebrow: 'Tutorial · Report sections',
        title: 'Edit your report sections',
        body: 'These sections are visible and editable — change any notes you like. They save automatically and go into your PDF report. After you’re done editing, press <strong>Done</strong>.',
      },
      false,
    );
    if (!cardEl) {
      cleanup();
      return;
    }
    const doneButton = modal.querySelector<HTMLButtonElement>('#section-modal-done');
    if (!doneButton) {
      cleanup();
      return;
    }
    doneButton.classList.add('is-tutorial-target');
  };

  const waitForReasonsModal = (attempt = 0): void => {
    if (phase !== 'reasons-opening') return;
    const modal = document.querySelector<HTMLDialogElement>('#section-modal[open]');
    if (modal?.querySelector('#section-modal-body [data-report-field="reasons"]')) {
      showSectionExplainStep();
      return;
    }
    if (attempt < 40) {
      window.requestAnimationFrame(() => waitForReasonsModal(attempt + 1));
    } else {
      cleanup();
    }
  };

  const showG4sStep = (): void => {
    const g4sButton = document.querySelector<HTMLButtonElement>('#open-g4s-btn');
    if (!g4sButton) {
      cleanup();
      return;
    }
    phase = 'g4s';
    g4sButton.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    attachOverlay(
      g4sButton,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · G4S</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Check the G4S warning</h2>
        <p class="tutorial-flow-body">This highlighted <strong>G4S weekly collection</strong> warning is missing the courier receipt photo. Tap it to see what needs fixing.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Tap the G4S warning to continue</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const waitForSectionClosed = (attempt = 0): void => {
    if (phase !== 'section-closing') return;
    if (!document.querySelector('#section-modal[open]')) {
      showG4sStep();
      return;
    }
    if (attempt < 40) {
      window.requestAnimationFrame(() => waitForSectionClosed(attempt + 1));
    } else {
      cleanup();
    }
  };

  const showG4sExplanationStep = (dialog: HTMLDialogElement): void => {
    const receiptPick = dialog.querySelector<HTMLElement>('.receipt-pick');
    const dateField = dialog
      .querySelector<HTMLSelectElement>('#g4s-date')
      ?.closest<HTMLElement>('.field');
    const amountField = dialog
      .querySelector<HTMLInputElement>('#g4s-amount')
      ?.closest<HTMLElement>('.field');
    if (!receiptPick || !dateField || !amountField) {
      cleanup();
      return;
    }
    activeModal = dialog;
    phase = 'g4s-receipt';
    dateField.classList.add('tutorial-target-field');
    amountField.classList.add('tutorial-target-field');
    const dateInput = dialog.querySelector<HTMLSelectElement>('#g4s-date');
    const amountInput = dialog.querySelector<HTMLInputElement>('#g4s-amount');
    if (dateInput) dateInput.disabled = true;
    if (amountInput) amountInput.disabled = true;
    const cardEl = showInlineCard(
      {
        eyebrow: 'Tutorial · G4S',
        title: 'What the G4S section is for',
        body: 'The highlighted <strong>collection date</strong> is the day the courier collected the cash, and <strong>total amount collected</strong> is the amount they took. For this example both are already filled in. Now press <strong>Add receipt photo</strong> to attach the courier receipt.',
      },
      false,
    );
    if (!cardEl) {
      cleanup();
      return;
    }
    receiptPick.classList.add('is-tutorial-target');
  };

  const waitForG4sDialog = (attempt = 0): void => {
    if (phase !== 'g4s-opening') return;
    const dialog = document.querySelector<HTMLDialogElement>('#g4s-dialog[open]');
    if (dialog) {
      showG4sExplanationStep(dialog);
      return;
    }
    if (attempt < 40) {
      window.requestAnimationFrame(() => waitForG4sDialog(attempt + 1));
    } else {
      cleanup();
    }
  };

  const showG4sSaveFallback = (dialog: HTMLDialogElement): void => {
    if (!inlineCard) {
      cleanup();
      return;
    }
    phase = 'g4s-save';
    const title = inlineCard.querySelector<HTMLElement>('.tutorial-flow-title');
    const body = inlineCard.querySelector<HTMLElement>('.tutorial-flow-body');
    if (title) title.textContent = 'Save the collection';
    if (body) {
      body.innerHTML =
        'The courier receipt is attached. Press the highlighted <strong>Save collection</strong> button to finish.';
    }
    const saveButton = dialog.querySelector<HTMLButtonElement>('#g4s-save');
    saveButton?.classList.add('is-tutorial-target');
    saveButton?.focus({ preventScroll: true });
  };

  const attachTutorialG4sReceipt = (): void => {
    const record = getTutorialReceipt(TUTORIAL_RECEIPT_IDS.g4sCourier);
    if (!record || !activeModal || !inlineCard) {
      cleanup();
      return;
    }
    const dialog = activeModal;
    dialog.dispatchEvent(
      new CustomEvent('vsr-tutorial-g4s-receipt', { detail: { record } }),
    );
    if (phase !== 'g4s-receipt') return;

    dialog.querySelector('.receipt-pick')?.classList.remove('is-tutorial-target');
    const title = inlineCard.querySelector<HTMLElement>('.tutorial-flow-title');
    const body = inlineCard.querySelector<HTMLElement>('.tutorial-flow-body');
    phase = 'g4s-save';
    if (title) title.textContent = 'Save the collection';
    if (body) {
      body.innerHTML =
        'The courier receipt is attached. Press the highlighted <strong>Save collection</strong> button to finish.';
    }
    const saveButton = dialog.querySelector<HTMLButtonElement>('#g4s-save');
    saveButton?.classList.add('is-tutorial-target');
    saveButton?.focus({ preventScroll: true });
  };

  const showPreviewStep = (): void => {
    const previewTab = document.querySelector<HTMLButtonElement>('.tab[data-tab="preview"]');
    if (!previewTab) {
      cleanup();
      return;
    }
    phase = 'preview';
    attachOverlay(
      previewTab,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Preview</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Explore Preview</h2>
        <p class="tutorial-flow-body">Preview is where you review the finished weekly report — check the figures, refunds and attachments, then generate the PDF when ready. Press the highlighted <strong>Preview</strong> tab to explore it.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Press the Preview tab to explore</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const waitForG4sSaved = (attempt = 0): void => {
    if (phase !== 'g4s-saving') return;
    const dialog = document.querySelector<HTMLDialogElement>('#g4s-dialog[open]');
    if (!dialog) {
      clearModalCard();
      showPreviewStep();
      return;
    }
    if (attempt < 120) {
      window.requestAnimationFrame(() => waitForG4sSaved(attempt + 1));
    } else if (activeModal) {
      showG4sSaveFallback(activeModal);
    } else {
      cleanup();
    }
  };

  const showPreviewTopStep = (): void => {
    if (phase !== 'preview-explore') return;
    if (previewScrollHandler) {
      window.removeEventListener('scroll', previewScrollHandler);
      previewScrollHandler = null;
    }
    const backToTop = document.querySelector<HTMLButtonElement>('#back-to-top');
    if (!backToTop) {
      cleanup();
      return;
    }
    phase = 'preview-top';
    attachOverlay(
      backToTop,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Preview</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Back to the top</h2>
        <p class="tutorial-flow-body">You’ve reached the bottom. Press the highlighted <strong>Back to the top</strong> button to return to the top and generate the report.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Press Back to the top to continue</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const showPreviewGenerateStep = (): void => {
    if (phase !== 'preview-top') return;
    if (previewScrollHandler) {
      window.removeEventListener('scroll', previewScrollHandler);
      previewScrollHandler = null;
    }
    const generateButton = document.querySelector<HTMLButtonElement>('#generate-pdf');
    if (!generateButton) {
      cleanup();
      return;
    }
    document.querySelector('#preview-explore-card')?.remove();
    generateButton.hidden = false;
    const hint = generateButton
      .closest('.preview-generate')
      ?.querySelector<HTMLElement>('.preview-generate-hint');
    if (hint) hint.hidden = false;
    phase = 'preview-generate';
    attachOverlay(
      generateButton,
      `
      <div class="tutorial-flow-spotlight" aria-hidden="true" hidden></div>
      <section class="tutorial-flow-card" role="dialog" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <p class="tutorial-flow-eyebrow">Tutorial · Preview</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Generate the report</h2>
        <p class="tutorial-flow-body">Now press the highlighted <strong>Generate report</strong> button to create your PDF report. You’ll choose whether to encrypt it next.</p>
        <div class="tutorial-flow-actions">
          <span class="tutorial-flow-hint">Press Generate report to continue</span>
        </div>
      </section>
      `,
      '.tutorial-flow-card',
    );
  };

  const showPreviewExploreStep = (): void => {
    clearOverlay();
    phase = 'preview-explore';
    window.scrollTo(0, 0);
    const generateButton = document.querySelector<HTMLButtonElement>('#generate-pdf');
    const generateContainer = generateButton?.closest<HTMLElement>('.preview-generate');
    if (!generateButton || !generateContainer) {
      cleanup();
      return;
    }
    generateButton.hidden = true;
    const hint = generateContainer.querySelector<HTMLElement>('.preview-generate-hint');
    if (hint) hint.hidden = true;
    generateContainer.querySelector('#preview-explore-card')?.remove();
    const exploreCard = document.createElement('section');
    exploreCard.id = 'preview-explore-card';
    exploreCard.className = 'preview-explore-card';
    exploreCard.setAttribute('role', 'note');
    exploreCard.innerHTML = `
      <p class="eyebrow">Tutorial · Preview</p>
      <h2>Explore this page</h2>
      <p>This is your report preview. It brings together your week’s figures, charts, refunds, attachments and report notes so you can check everything before creating the PDF. Scroll through to review it all.</p>
    `;
    generateContainer.appendChild(exploreCard);

    const onScroll = (): void => {
      if (phase !== 'preview-explore') return;
      const doc = document.documentElement;
      if (window.innerHeight + window.scrollY >= doc.scrollHeight - 24) {
        showPreviewTopStep();
      }
    };
    previewScrollHandler = onScroll;
    window.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(() => {
      if (phase !== 'preview-explore') return;
      const doc = document.documentElement;
      if (doc.scrollHeight <= window.innerHeight + 24) {
        showPreviewTopStep();
      }
    });
  };

  const waitForPreviewLoaded = (attempt = 0): void => {
    if (phase !== 'preview-loading') return;
    const previewReady = document.querySelector(
      '#preview-content .summary-strip, #preview-content .empty-card',
    );
    if (location.hash === '#preview' && previewReady && document.querySelector('#generate-pdf')) {
      showPreviewExploreStep();
      return;
    }
    if (attempt < 60) {
      window.requestAnimationFrame(() => waitForPreviewLoaded(attempt + 1));
    } else {
      cleanup();
    }
  };

  const showEncryptionStep = (dialog: HTMLDialogElement): void => {
    const encryptButton = dialog.querySelector<HTMLButtonElement>('#pdf-encryption-yes');
    const noEncryptionButton = dialog.querySelector<HTMLButtonElement>('#pdf-encryption-no');
    const actions = dialog.querySelector<HTMLElement>('.backup-dialog-actions');
    if (!encryptButton || !noEncryptionButton || !actions) {
      cleanup();
      return;
    }
    activeModal = dialog;
    phase = 'preview-encrypt';
    dialog.classList.add('is-tutorial-choice');
    const cardEl = showInlineCard(
      {
        eyebrow: 'Tutorial · PDF encryption',
        title: 'Choose how to generate the PDF',
        body: 'You can encrypt the report using the password you set earlier: <strong>1234</strong>. Or choose <strong>No encryption</strong> to generate it without a password. Either choice is fine — choose one to continue.',
      },
      false,
    );
    if (!cardEl) {
      cleanup();
      return;
    }
    encryptButton.classList.add('is-tutorial-target');
    noEncryptionButton.classList.add('is-tutorial-target');
    mountModalSpotlight(dialog, actions);
    encryptButton.focus({ preventScroll: true });
  };

  const waitForEncryptionDialog = (attempt = 0): void => {
    if (phase !== 'preview-encrypt-opening') return;
    const dialog = document.querySelector<HTMLDialogElement>('#pdf-encryption-dialog[open]');
    if (dialog) {
      showEncryptionStep(dialog);
      return;
    }
    if (attempt < 60) {
      window.requestAnimationFrame(() => waitForEncryptionDialog(attempt + 1));
    } else {
      cleanup();
    }
  };

  const showTutorialComplete = (): void => {
    clearOverlay();
    phase = 'complete';
    document.body.classList.add('modal-open', 'tutorial-complete');
    root = document.createElement('div');
    root.className = 'tutorial-flow-root is-complete';
    root.style.backgroundColor = 'rgba(18, 14, 13, 0.68)';
    root.innerHTML = `
      <section class="tutorial-flow-card tutorial-flow-card-centered" role="dialog" aria-modal="true" aria-labelledby="tutorial-flow-title" tabindex="-1">
        <span class="tutorial-complete-check" aria-hidden="true">✓</span>
        <p class="tutorial-flow-eyebrow">Tutorial complete</p>
        <h2 class="tutorial-flow-title" id="tutorial-flow-title">Congratulations — you’ve completed the tutorial!</h2>
        <p class="tutorial-flow-body">Press <strong>Start exploring</strong> to try the sample data and change anything you like. Google Drive and backup options are disabled in tutorial mode, so nothing is saved or uploaded. Use <strong>Exit trial mode</strong> in the top bar whenever you’re ready to leave.</p>
        <div class="tutorial-flow-actions">
          <button type="button" class="btn primary" data-tutorial-action="explore">Start exploring</button>
        </div>
      </section>
    `;
    document.body.appendChild(root);
    card = root.querySelector<HTMLElement>('.tutorial-flow-card');
    const exploreButton = root.querySelector<HTMLButtonElement>(
      '[data-tutorial-action="explore"]',
    );
    exploreButton?.addEventListener('click', (event) => {
      event.stopPropagation();
      unlockTutorialEditing();
      cleanup();
    });
    exploreButton?.focus({ preventScroll: true });
  };

  const waitForReportReady = (attempt = 0): void => {
    if (phase !== 'preview-generating') return;
    const dialog = document.querySelector<HTMLDialogElement>('#report-ready-dialog[open]');
    if (dialog) {
      phase = 'preview-ready';
      dialog.addEventListener(
        'close',
        () => {
          if (phase === 'preview-ready') showTutorialComplete();
        },
        { once: true },
      );
      return;
    }
    if (attempt < 200) {
      window.setTimeout(() => waitForReportReady(attempt + 1), 100);
    } else {
      cleanup();
    }
  };

  document.body.classList.add('tutorial-flow-active');
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('keydown', onDocumentKeydown, true);
  document.addEventListener('pointerdown', blockOutsidePointer, true);
  document.addEventListener('mousedown', blockOutsidePointer, true);
  document.addEventListener('touchstart', blockOutsidePointer, true);
  window.addEventListener('vsr-daily-saved', onDailySaved);
  showDailyIntroStep();
}
