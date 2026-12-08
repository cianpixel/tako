import { cachedModule, scheduleIdlePrewarm } from './idlePrewarm';
export const loadFileViewerPane = cachedModule(() =>
  import('../components/editor/FileViewerPane').then((m) => ({ default: m.FileViewerPane })),
);
export const loadDiffViewerPane = cachedModule(() =>
  import('../components/editor/DiffViewerPane').then((m) => ({ default: m.DiffViewerPane })),
);
export const loadMonacoSurface = cachedModule(
  () => import('../components/editor/MonacoCodeSurface'),
);
export function shouldWarmCodeEditor(path: string): boolean {
  const name = path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
  return (
    /\.(?:[cm]?[jt]sx?|json[cl]?|ya?ml|toml|ini|cfg|conf|txt|mdx?|html?|css|scss|less|xml|go|rs|py|rb|php|java|kt|kts|cs|c|cc|cpp|h|hpp|sh|bash|zsh|ps1|bat|cmd|sql|graphql|vue|svelte|astro|diff|patch)$/.test(
      name,
    ) || /^(?:dockerfile|makefile|cmakelists\.txt|\.gitignore|\.env(?:\..*)?)$/.test(name)
  );
}
let stop: (() => void) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
export function warmEditorOnIntent(path: string, mode = 'file'): void {
  cancelEditorPrewarm();
  if (!shouldWarmCodeEditor(path)) return;
  timer = setTimeout(() => {
    timer = undefined;
    stop = scheduleIdlePrewarm([
      mode === 'file' ? loadFileViewerPane : loadDiffViewerPane,
      loadMonacoSurface,
    ]);
  }, 120);
}

export function cancelEditorPrewarm(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  stop?.();
  stop = undefined;
}
