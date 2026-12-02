import * as monaco from 'monaco-editor';

export const TAKO_MONACO_THEME = 'tako-dark';

let initialized = false;

export function ensureMonacoSetup(): typeof monaco {
  if (initialized) return monaco;
  initialized = true;

  const globalScope = self as unknown as {
    MonacoEnvironment?: monaco.Environment;
  };

  globalScope.MonacoEnvironment = {
    getWorker(_workerId: string, label: string) {
      if (label === 'json') {
        return new Worker(new URL('monaco-editor/language/json/json.worker.js', import.meta.url), {
          type: 'module',
        });
      }
      if (label === 'css' || label === 'scss' || label === 'less') {
        return new Worker(new URL('monaco-editor/language/css/css.worker.js', import.meta.url), {
          type: 'module',
        });
      }
      if (label === 'html' || label === 'handlebars' || label === 'razor') {
        return new Worker(new URL('monaco-editor/language/html/html.worker.js', import.meta.url), {
          type: 'module',
        });
      }
      if (label === 'typescript' || label === 'javascript') {
        return new Worker(
          new URL('monaco-editor/language/typescript/ts.worker.js', import.meta.url),
          { type: 'module' },
        );
      }
      return new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url), {
        type: 'module',
      });
    },
  };

  // Match Orca's standalone editor behavior: disable cross-file semantic/syntax
  // error squiggles because workspace-wide node_modules/tsconfig aren't loaded
  // into Monaco's in-memory FS, while keeping full JSX/TSX tokenization & folding.
  const compilerOpts: monaco.typescript.CompilerOptions = {
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    allowNonTsExtensions: true,
    allowJs: true,
    jsx: monaco.typescript.JsxEmit.Preserve,
    esModuleInterop: true,
    noEmit: true,
  };

  monaco.typescript.typescriptDefaults.setCompilerOptions(compilerOpts);
  monaco.typescript.javascriptDefaults.setCompilerOptions(compilerOpts);

  const diagOpts: monaco.typescript.DiagnosticsOptions = {
    noSemanticValidation: true,
    noSyntaxValidation: true,
    noSuggestionDiagnostics: true,
  };
  monaco.typescript.typescriptDefaults.setDiagnosticsOptions(diagOpts);
  monaco.typescript.javascriptDefaults.setDiagnosticsOptions(diagOpts);

  monaco.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: 'ignore',
  });

  monaco.editor.defineTheme(TAKO_MONACO_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6a737d', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'c586c0' },
      { token: 'string', foreground: 'ce9178' },
      { token: 'number', foreground: 'b5cea8' },
      { token: 'type', foreground: '4ec9b0' },
    ],
    colors: {
      'editor.background': '#141414',
      'editor.foreground': '#e4e4e7',
      'editorGutter.background': '#141414',
      'editorLineNumber.foreground': '#52525b',
      'editorLineNumber.activeForeground': '#d4d4d8',
      'editor.lineHighlightBackground': '#ffffff08',
      'editor.lineHighlightBorder': '#00000000',
      'editor.selectionBackground': '#3b82f638',
      'editor.inactiveSelectionBackground': '#3b82f620',
      'editorIndentGuide.background1': '#ffffff10',
      'editorIndentGuide.activeBackground1': '#ffffff24',
      'editorWidget.background': '#1c1c1e',
      'editorWidget.border': '#ffffff18',
      'input.background': '#141414',
      'input.border': '#ffffff18',
      'diffEditor.insertedTextBackground': '#2ea04326',
      'diffEditor.removedTextBackground': '#f8514926',
      'diffEditor.insertedLineBackground': '#2ea04318',
      'diffEditor.removedLineBackground': '#f8514918',
      'diffEditor.diagonalFill': '#ffffff0a',
      'diffEditorGutter.insertedLineBackground': '#2ea04328',
      'diffEditorGutter.removedLineBackground': '#f8514928',
      'scrollbarSlider.background': '#ffffff14',
      'scrollbarSlider.hoverBackground': '#ffffff26',
      'scrollbarSlider.activeBackground': '#ffffff36',
    },
  });

  return monaco;
}

export function resolveMonacoLanguage(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/');
  const base = (norm.split('/').pop() || '').toLowerCase();
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile';
  if (base === 'makefile' || base === 'gnumakefile') return 'makefile';
  if (base === '.gitignore' || base === '.dockerignore' || base === '.worktreeinclude') return 'ini';
  if (base === '.env' || base.startsWith('.env.')) return 'ini';

  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot + 1) : '';
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'json':
    case 'jsonc':
    case 'jsonl':
      return 'json';
    case 'go':
      return 'go';
    case 'py':
    case 'pyw':
      return 'python';
    case 'rs':
      return 'rust';
    case 'css':
      return 'css';
    case 'scss':
      return 'scss';
    case 'less':
      return 'less';
    case 'html':
    case 'htm':
      return 'html';
    case 'xml':
    case 'svg':
    case 'plist':
    case 'csproj':
    case 'vcxproj':
      return 'xml';
    case 'md':
    case 'markdown':
    case 'mdx':
      return 'markdown';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'toml':
    case 'ini':
    case 'cfg':
    case 'conf':
      return 'ini';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'shell';
    case 'ps1':
    case 'psm1':
    case 'psd1':
      return 'powershell';
    case 'bat':
    case 'cmd':
      return 'bat';
    case 'sql':
      return 'sql';
    case 'c':
    case 'h':
      return 'c';
    case 'cpp':
    case 'hpp':
    case 'cc':
    case 'cxx':
      return 'cpp';
    case 'cs':
      return 'csharp';
    case 'java':
      return 'java';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'swift':
      return 'swift';
    case 'php':
      return 'php';
    case 'rb':
      return 'ruby';
    case 'lua':
      return 'lua';
    case 'dart':
      return 'dart';
    case 'graphql':
    case 'gql':
      return 'graphql';
    default:
      return 'plaintext';
  }
}
