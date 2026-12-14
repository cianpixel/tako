import { Worktree } from '../api/client';

/**
 * Pool of ocean/cephalopod-themed workspace names (Tako, tailored for Tako).
 * When the user creates a new workspace without typing a branch/workspace name,
 * we automatically suggest an unused name from this pool so creating an isolated
 * Git worktree + agent session takes a single click or Enter key.
 */
export const TAKO_WORKSPACE_NAMES = [
  'octopus',
  'nautilus',
  'kraken',
  'mantis',
  'manta',
  'narwhal',
  'beluga',
  'dolphin',
  'marlin',
  'sailfish',
  'tuna',
  'salmon',
  'halibut',
  'snapper',
  'grouper',
  'barracuda',
  'sturgeon',
  'tarpon',
  'bonito',
  'mackerel',
  'anchovy',
  'sardine',
  'herring',
  'capelin',
  'pompano',
  'amberjack',
  'cobia',
  'wahoo',
  'mahimahi',
  'swordfish',
  'stingray',
  'eagle-ray',
  'hammerhead',
  'thresher',
  'mako',
  'leopard',
  'whale-shark',
  'sunfish',
  'triggerfish',
  'parrotfish',
  'angelfish',
  'clownfish',
  'damselfish',
  'wrasses',
  'lionfish',
  'scorpionfish',
  'stonefish',
  'pufferfish',
  'boxfish',
  'seahorse',
  'pipefish',
  'seadragon',
  'cuttlefish',
  'squid',
  'argonaut',
  'spirula',
  'vampire-squid',
  'bobtail',
  'firefly-squid',
  'humboldt',
  'abalone',
  'conch',
  'scallop',
  'oyster',
  'mussel',
  'clam',
  'cockle',
  'whelk',
  'periwinkle',
  'limpet',
  'chiton',
  'nudibranch',
  'sea-hare',
  'lobster',
  'crayfish',
  'shrimp',
  'prawn',
  'krill',
  'amphipod',
  'isopod',
  'barnacle',
  'copepod',
  'hermit-crab',
  'king-crab',
  'snow-crab',
  'blue-crab',
  'dungeness',
  'fiddler-crab',
  'horseshoe',
  'sea-star',
  'brittle-star',
  'feather-star',
  'sea-urchin',
  'sand-dollar',
  'sea-cucumber',
  'sea-lily',
  'moon-jelly',
  'box-jelly',
  'lions-mane',
  'compass-jelly',
  'comb-jelly',
  'sea-anemone',
  'staghorn',
  'brain-coral',
  'sea-fan',
  'sea-pen',
  'kelp',
  'sargassum',
  'poseidon',
  'triton',
  'abyssal',
  'pelagic',
  'benthic',
  'hadal',
  'coral',
  'reef',
  'atoll',
  'lagoon',
  'fjord',
  'estuary',
] as const;

export function normalizePathKey(p?: string | null): string {
  if (!p) return '';
  if (/^\/+$/u.test(p.trim())) return '\\';
  const path = p.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const wsl = path.match(/^\/\/(?:wsl\.localhost|wsl\$)\/(.+)$/i);
  if (wsl) return `\\\\wsl.localhost\\${wsl[1].replace(/\//g, '\\')}`;
  const normalized = path.replace(/\//g, '\\');
  return path.startsWith('/') && !path.startsWith('//') ? normalized : normalized.toLowerCase();
}

export function pathsMatch(a?: string | null, b?: string | null): boolean {
  const ka = normalizePathKey(a);
  const kb = normalizePathKey(b);
  return ka.length > 0 && ka === kb;
}

export function pathBasename(p: string): string {
  const clean = p.trim().replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx === -1 ? clean : clean.slice(idx + 1);
}

export function suggestWorkspaceName(existingWorktrees: Worktree[], existingBranches: string[] = []): string {
  const used = new Set<string>();
  for (const wt of existingWorktrees) {
    if (wt.name) used.add(wt.name.toLowerCase());
    if (wt.branch) used.add(wt.branch.toLowerCase());
    if (wt.path) used.add(pathBasename(wt.path).toLowerCase());
  }
  for (const b of existingBranches) {
    used.add(b.toLowerCase());
  }

  let tier = 1;
  while (tier < 50) {
    const candidates = TAKO_WORKSPACE_NAMES.map((raw) => {
      const base = raw.toLowerCase();
      return tier === 1 ? base : `${base}-${tier}`;
    }).filter((name) => !used.has(name));

    if (candidates.length > 0) {
      return candidates[Math.floor(Math.random() * candidates.length)];
    }
    tier += 1;
  }
  return `workspace-${Date.now().toString(36)}`;
}

export const SETUP_SCRIPTS_STORAGE_KEY = 'tako_project_setup_scripts_v1';

export function loadProjectSetupScript(projectId: string): string {
  try {
    const raw = localStorage.getItem(SETUP_SCRIPTS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    return typeof parsed[projectId] === 'string' ? parsed[projectId] : '';
  } catch {
    return '';
  }
}

export function normalizeProjectSetupScript(script: string): string {
  return script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('; ');
}

export function slugifyBranchName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._/-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[./-]+|[./-]+$/g, '')
    .slice(0, 56);
}
