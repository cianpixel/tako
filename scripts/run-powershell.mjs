import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage: node scripts/run-powershell.mjs <script.ps1> [arguments]');
  process.exit(1);
}

// pwsh -> pnpm/Node -> powershell.exe bypasses PowerShell 7's automatic
// WinPSModulePath adjustment. Let Windows PowerShell construct its own defaults
// rather than trying to load incompatible PS7 modules from the inherited path.
// Only the child's environment changes; the calling shell is left untouched.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'),
);
const result = spawnSync(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...args],
  { env, stdio: 'inherit' },
);
if (result.error) {
  console.error(`Unable to start Windows PowerShell: ${result.error.message}`);
}
process.exit(result.status ?? 1);
