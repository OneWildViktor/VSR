export type AppMode = 'regular' | 'local' | 'trial';
export type ModeControl = 'backup-status' | 'local-only' | 'tutorial-exit';

export interface TopbarControlInput {
  tutorial: boolean;
  offline: boolean;
  updateAvailable: boolean;
  applyingUpdate?: boolean;
}

export interface TopbarControlState {
  mode: AppMode;
  modeControl: ModeControl;
  showModeControl: boolean;
  showUpdateButton: boolean;
  updatesEnabled: boolean;
  updateDisabled: boolean;
  updateLabel: string;
  updateIcon: 'download' | 'spinner';
  updateTitle: string;
  updateAriaLabel: string;
}

export function resolveAppMode(tutorial: boolean, offline: boolean): AppMode {
  if (tutorial) return 'trial';
  return offline ? 'local' : 'regular';
}

export function classifyUpdateAvailability(
  latestRelease: string | null,
  currentRelease: string,
  tutorial: boolean,
): 'available' | 'up-to-date' | 'unavailable' {
  if (tutorial || !latestRelease) return 'unavailable';
  return latestRelease === currentRelease ? 'up-to-date' : 'available';
}

export function getTopbarControls(input: TopbarControlInput): TopbarControlState {
  const mode = resolveAppMode(input.tutorial, input.offline);
  if (mode === 'trial') {
    return {
      mode,
      modeControl: 'tutorial-exit',
      showModeControl: true,
      showUpdateButton: false,
      updatesEnabled: false,
      updateDisabled: false,
      updateLabel: '',
      updateIcon: 'download',
      updateTitle: '',
      updateAriaLabel: '',
    };
  }

  const applying = Boolean(input.applyingUpdate);
  return {
    mode,
    modeControl: mode === 'local' ? 'local-only' : 'backup-status',
    showModeControl: !input.updateAvailable,
    showUpdateButton: input.updateAvailable,
    updatesEnabled: true,
    updateDisabled: applying,
    updateLabel: applying ? 'Updating…' : 'Update available',
    updateIcon: applying ? 'spinner' : 'download',
    updateTitle: applying ? 'Updating…' : 'App Update — click to install',
    updateAriaLabel: applying ? 'Updating app' : 'App update available. Update now.',
  };
}
