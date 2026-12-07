import { transformSync } from 'esbuild';

// TypeScript 7 supplies the native type checker, without the old JS compiler API.
// Keep VM-based tests independent of that API; production still uses Vite/Oxc.
export function transpile(source, { format = 'esm' } = {}) {
  const { code } = transformSync(source, { loader: 'ts', target: 'es2022', format });
  // Existing VM fixtures expose an exports object and custom require resolver.
  // Scope each CommonJS module independently; fixtures can replace exports.
  const outputText = format === 'cjs'
    ? `(function(module, exports) {\n${code}\nObject.assign(exports, module.exports);\n})({exports: {}}, exports);`
    : code;
  return { outputText };
}
