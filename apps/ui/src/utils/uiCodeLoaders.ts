import { loadFileViewerPane, loadDiffViewerPane, loadMonacoSurface } from './editorPrewarm';
import { cachedModule } from './idlePrewarm';
export const loadSettingsModal = cachedModule(() =>
  import('../components/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
export const loadCommandPalette = cachedModule(() =>
  import('../components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
export const loadCreateWorktreeModal = cachedModule(() =>
  import('../components/CreateWorktreeModal').then((m) => ({ default: m.CreateWorktreeModal })),
);
export const loadFolderPickerModal = cachedModule(() =>
  import('../components/FolderPickerModal').then((m) => ({ default: m.FolderPickerModal })),
);
export const loadAddProjectModal = cachedModule(() =>
  import('../components/AddProjectModal').then((m) => ({ default: m.AddProjectModal })),
);
export const loadDeleteWorktreeDialog = cachedModule(() =>
  import('../components/DeleteWorktreeDialog').then((m) => ({ default: m.DeleteWorktreeDialog })),
);
export const loadTabLauncherMenu = cachedModule(() =>
  import('../components/TabLauncherMenu').then((m) => ({ default: m.TabLauncherMenu })),
);
export const loadResumeAccountModal = cachedModule(() =>
  import('../components/ResumeAccountModal').then((m) => ({ default: m.ResumeAccountModal })),
);
export const loadRightInspectorSidebar = cachedModule(() =>
  import('../components/RightInspectorSidebar').then((m) => ({ default: m.RightInspectorSidebar })),
);
export const loadHistoryPanel = cachedModule(() =>
  import('../components/HistoryPanel').then((m) => ({ default: m.HistoryPanel })),
);
export const loadExplorerPanel = cachedModule(() =>
  import('../components/inspector/ExplorerPanel').then((m) => ({ default: m.ExplorerPanel })),
);
export const loadPullRequestPanel = cachedModule(() =>
  import('../components/inspector/PullRequestPanel').then((m) => ({ default: m.PullRequestPanel })),
);
export const loadSourceControl = cachedModule(() =>
  import('../components/inspector/SourceControl').then((m) => ({ default: m.SourceControl })),
);
export const loadCombinedDiffPane = cachedModule(() =>
  import('../components/editor/CombinedDiffPane').then((m) => ({ default: m.CombinedDiffPane })),
);
export const loadGitGraphPane = cachedModule(() =>
  import('../components/editor/GitGraphPane').then((m) => ({ default: m.GitGraphPane })),
);
export const loadTerminalView = cachedModule(() =>
  import('../components/TerminalView').then((m) => ({ default: m.TerminalView })),
);

// One ordered list for App, independent of which sidebars happen to be open.
// Editor and terminal engines follow all smaller UI modules.
export const startupCodeWarmers = [
  // Resume is the first likely action after launch; warm its picker first.
  loadResumeAccountModal,
  loadCommandPalette,
  loadFolderPickerModal,
  loadDeleteWorktreeDialog,
  loadCreateWorktreeModal,
  loadAddProjectModal,
  loadTabLauncherMenu,
  loadSettingsModal,
  loadRightInspectorSidebar,
  loadExplorerPanel,
  loadHistoryPanel,
  loadPullRequestPanel,
  loadSourceControl,
  loadGitGraphPane,
  loadCombinedDiffPane,
  loadFileViewerPane,
  loadDiffViewerPane,
  loadTerminalView,
  loadMonacoSurface,
];
export function onCodeIntent(load: () => Promise<unknown>) {
  const warm = () => {
    void load().catch(() => {});
  };
  return { onPointerEnter: warm, onFocus: warm };
}
