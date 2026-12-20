import type { RelaySettings } from '../p2p/relaySettings';
import type { AgentId, AgentLaunchConfig, AgentPermissionMode } from '../utils/settings';
import { p2pSession, takoFetch } from '../p2p/p2pSession';
import { authenticateDesktop } from '../utils/desktopAuth';
import { canRevealLocalFile } from '../utils/localFileReveal';

type AgentSettingsPayload = {
  agentPermissionMode: AgentPermissionMode;
  agentConfigs: Record<AgentId, AgentLaunchConfig>;
};
export interface Account {
  id: string;
  provider: string;
  display_name: string;
  home_path?: string;
  source_type: string;
  identity_label?: string;
  email?: string;
  plan_label?: string;
  workspace_label?: string;
  status: 'ready' | 'expired' | 'unavailable' | 'active' | 'unknown';
  status_reason?: string;
  is_global_default: boolean;
  is_active?: boolean;
  last_checked_at?: string;
}

export interface Project {
  id: string;
  name: string;
  canonical_path: string;
  display_path: string;
  default_codex_account_id: string | null;
  default_shell?: string | null;
  git_branch?: string;
  git_dirty: boolean;
  remote_allowed: boolean;
  session_count: number;
}

export interface ProjectDefaults {
  home_path: string;
  default_create_parent: string;
  default_clone_dest: string;
  git_available: boolean;
}

export interface NestedRepoCandidate {
  path: string;
  display_name: string;
  depth: number;
}

export interface InspectFolderResult {
  selected_path: string;
  selected_path_kind: 'git_repo' | 'non_git_folder';
  repos: NestedRepoCandidate[];
}

export interface CloneTargetCheckResult {
  status: 'free' | 'taken';
  folder_name: string;
  reason?: 'other-repository' | 'not-empty';
  suggested_folder_name?: string;
}

export interface WorktreeSettings {
  workspace_dir: string;
  nest_workspaces: boolean;
  preparation_limit: number;
  refresh_base: boolean;
  copy_max_bytes: number;
  copy_max_entries: number;
  copy_timeout_seconds: number;
}
export interface WorktreePathOverride {
  base_branch?: string;
  workspace_dir: string;
  nest_workspaces?: boolean;
}
export interface WorktreeOptions {
  override: WorktreePathOverride;
  workspace_root: string;
}

export interface Worktree {
  is_managed?: boolean;
  warnings?: string[];
  base_refresh?: { status: string; base: string; message?: string };
  copy_report?: { copied_bytes: number; copied_entries: number; skipped?: string[] };
  path: string;
  canonical_path: string;
  name: string;
  branch: string;
  head?: string;
  is_main: boolean;
  dirty_count: number;
  is_git: boolean;
  locked?: boolean;
  lock_reason?: string;
  is_sparse?: boolean;
}

export interface RemoveWorktreeResult {
  removed: string;
  deleted_branch?: string;
  preserved_branch?: {
    branch: string;
    head?: string;
  };
}

export interface AccountBadge {
  id: string;
  display_name: string;
  identity_label?: string;
  status: string;
}

export interface SessionSummary {
  id: string;
  provider: string;
  native_session_id: string;
  project_id?: string | null;
  project_name?: string;
  raw_cwd?: string;
  title: string;
  model?: string;
  turn_count: number;
  availability: string;
  resumability: string;
  owner_account?: AccountBadge;
  last_account?: AccountBadge;
  workspace_default_account_id?: string | null;
  account_matches_workspace_default?: boolean | null;
  first_prompt?: string;
  latest_user_prompt?: string;
  latest_preview?: string;
  last_active_at: string;
}

export interface ResumeCandidate {
  account: AccountBadge;
  is_last_used: boolean;
  is_workspace_default: boolean;
  mode: 'native_resume' | 'account_action_required' | 'handoff_only' | 'incompatible';
  recommended: boolean;
  reason: string;
}

export interface ResumeOptions {
  session: {
    id: string;
    native_session_id: string;
    provider: string;
    title: string;
    cwd: string;
    availability: string;
  };
  last_account_id?: string | null;
  workspace_default_account_id?: string | null;
  mismatch_warning: boolean;
  candidates: ResumeCandidate[];
}

export interface TerminalInfo {
  workload_id?: string;
  id: string;
  project_id?: string | null;
  account_id?: string | null;
  account_name?: string;
  resumed_session_id?: string | null;
  native_session_id?: string;
  title: string;
  shell: string;
  command?: string;
  cwd: string;
  cols: number;
  rows: number;
  pid: number;
  status: 'running' | 'exited';
  activity_state?:
    | 'working'
    | 'monitoring'
    | 'permission'
    | 'waiting'
    | 'blocked'
    | 'unverifiable'
    | 'failed'
    | 'done'
    | 'interrupted'
    | 'unconfirmed'
    | 'idle'
    | 'exited';
  activity_turn_id?: string;
  activity_children?: { id: string; state: 'working' | 'permission' }[] | null;
  activity_revision?: number;
  activity_updated_at?: string;
  last_preview?: string;
  last_active_at?: string;
  exit_code?: number | null;
  controller_client_id?: string;
  controller_device?: 'desktop' | 'mobile' | '';
  held_at_phone_fit?: boolean;
  created_at: string;
}

export interface SleepingAgentRecord {
  terminalId: string;
  cwd: string;
  title: string;
  provider: 'codex' | 'antigravity';
  activityState?: EffectiveAgentState;
  sessionId?: string;
  nativeSessionId?: string;
  accountId?: string;
  panePeers?: string[];
  wasSplit?: boolean;
  paneTree?: import('../utils/paneTree').PaneTree;
}

/** Matches Orca's AGENT_STATUS_STALE_AFTER_MS (30 minutes of hook silence decays live working/permission to unconfirmed). */
export const AGENT_STATUS_STALE_AFTER_MS = 30 * 60 * 1000;

export type EffectiveAgentState =
  | 'working'
  | 'monitoring'
  | 'permission'
  | 'waiting'
  | 'blocked'
  | 'unverifiable'
  | 'failed'
  | 'interrupted'
  | 'unconfirmed'
  | 'done'
  | 'idle';

export function resolveEffectiveAgentState(
  term: Pick<TerminalInfo, 'status' | 'activity_state' | 'activity_updated_at' | 'last_active_at'>,
  nowMs: number = Date.now(),
): EffectiveAgentState {
  if (term.status !== 'running') {
    return 'idle';
  }
  const st = term.activity_state;
  if (st === 'working' || st === 'monitoring' || st === 'permission' || st === 'waiting' || st === 'blocked') {
    const evidenceIso = term.activity_updated_at || term.last_active_at;
    if (evidenceIso) {
      const observedMs = Date.parse(evidenceIso);
      if (Number.isFinite(observedMs) && nowMs - observedMs > AGENT_STATUS_STALE_AFTER_MS) {
        return 'unconfirmed';
      }
    }
    return st;
  }
  if (st === 'failed' || st === 'done' || st === 'interrupted' || st === 'unconfirmed' || st === 'unverifiable') {
    return st;
  }
  return 'idle';
}

export interface LogEntry {
  index: number;
  timestamp?: string;
  kind: 'user' | 'assistant' | 'tool_call' | 'tool_output';
  text: string;
  tool_name?: string;
}

export interface PairedDevice {
  id: string;
  device_name: string;
  permissions: string[];
  last_seen_at?: string;
  revoked_at?: string;
  created_at: string;
}

export interface DirectoryListing {
  current_path: string;
  parent_path: string;
  home_path: string;
  desktop_path: string;
  drives: string[];
  is_codex_home: boolean;
  is_git_repo: boolean;
  items: {
    name: string;
    path: string;
    is_codex_home: boolean;
    is_git_repo: boolean;
  }[];
}
export interface ProviderProbe {
  id: string;
  installed: boolean;
  version?: string;
  notes?: string;
  capabilities: Record<string, 'supported' | 'unsupported' | 'unknown'>;
}

export interface RateLimitWindow {
  used_percent: number;
  remaining_percent: number;
  window_minutes: number;
  resets_at?: number;
  reset_after_sec?: number;
}

export interface RateLimitBucket {
  id: string;
  name: string;
  group?: string;
  window_name?: string;
  used_percent: number;
  remaining_percent: number;
  window_minutes: number;
  resets_at?: number;
}

export interface AccountQuota {
  account_id: string;
  provider: string;
  display_name: string;
  email?: string;
  plan_label?: string;
  plan_type?: string;
  is_default: boolean;
  status: 'ok' | 'error' | 'unavailable';
  error?: string;
  session_window?: RateLimitWindow;
  weekly_window?: RateLimitWindow;
  monthly_window?: RateLimitWindow;
  credits_balance?: string;
  reset_credits?: number;
  buckets?: RateLimitBucket[];
  cached?: boolean;
  failure_kind?: string;
  updated_at: number;
}

export interface TokenAnalyticsSummary {
  range: string;
  sessions: number;
  events: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  top_model?: string;
  top_project?: string;
}

export interface DailyTokenPoint {
  day: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface BreakdownRow {
  key: string;
  label: string;
  sessions: number;
  events: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface SessionUsageRow {
  session_id: string;
  account_name?: string;
  last_active_at: string;
  project_label: string;
  model: string;
  events: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface WorkspaceTreeEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  hidden: boolean;
  ignored?: boolean;
}

export type WorkspacePathChange = { from: string; to?: string; deleted?: boolean };
export type WorkspaceHistory = { undo: { label: string; paths: string[]; removes: string[]; changes: WorkspacePathChange[] } | null; redo: { label: string; paths: string[]; removes: string[]; changes: WorkspacePathChange[] } | null };
export type WorkspaceMutationResult = { ok: boolean; path?: string; target?: string; changes: WorkspacePathChange[]; dirs: string[]; history: WorkspaceHistory };

export interface WorkspaceFileContent {
  path: string;
  content: string;
  size: number;
  mtime_ms?: number;
  is_binary: boolean;
  truncated: boolean;
}

export interface GitFileDiffResponse {
  path: string;
  original: string;
  modified: string;
  is_binary: boolean;
  is_image: boolean;
  too_large: boolean;
  original_ref?: string;
  modified_ref?: string;
  original_path?: string;
  additions: number;
  deletions: number;
  unified_diff: string;
}

export interface GitFileChange {
  path: string;
  status: string;
  orig_path?: string;
  additions?: number;
  deletions?: number;
  conflict_kind?: string;
  submodule?: boolean;
}

export interface GitStatusResponse {
  is_git: boolean;
  branch: string;
  upstream?: string;
  remote_url?: string;
  ahead: number;
  behind: number;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  untracked: GitFileChange[];
  committed?: GitFileChange[];
  conflicts?: GitFileChange[];
  operation?: 'merge' | 'rebase' | 'cherry-pick' | 'revert';
  detached?: boolean;
  error?: string;
  head_oid?: string;
}

export type WorkspaceDiffTarget = {
  path: string;
  staged: boolean;
  untracked: boolean;
  committed?: boolean;
  originalPath?: string;
  baseRef?: string;
  commit?: string;
  baseOID?: string;
  headOID?: string;
  scope?: 'all' | 'staged' | 'unstaged' | 'untracked' | 'committed';
};
export type GitActionResponse = { ok: boolean; output?: string; warning?: string; status: GitStatusResponse; history?: WorkspaceHistory };
export type GitHistoryCommit = { hash: string; parents: string[]; author: string; timestamp: number; subject: string; refs: string };
export type GitCompareResponse = {
  status: 'ready' | 'no-merge-base';
  error_message?: string;
  files: GitFileChange[];
  base_ref: string;
  base_oid: string;
  head_oid: string;
  commit?: string;
  commits_ahead?: number;
  commits_behind?: number;
  total_additions?: number;
  total_deletions?: number;
};
export type GitBranchEntry = {
  name: string;
  current: boolean;
  upstream?: string;
  remote?: boolean;
  committed_at?: number;
  worktree_path?: string;
};

export interface GitCommitSummary {
  hash: string;
  subject: string;
  author: string;
  rel_time: string;
}

export interface ListeningPortInfo {
  port: number;
  address: string;
  pid: number;
}

export interface WorkspaceChecksResponse {
  is_git: boolean;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  dirty_count: number;
  recent_commits: GitCommitSummary[];
  ports: ListeningPortInfo[];
}

export interface PRCheckItem {
  name: string;
  status: string;
  conclusion: string;
  details_url?: string;
  workflow?: string;
}

export interface WorkspacePRInfo {
  number: number;
  title: string;
  body?: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED' | string;
  is_draft: boolean;
  base_branch: string;
  head_branch: string;
  mergeable?: string;
  review_decision?: string;
  additions: number;
  deletions: number;
  changed_files: number;
  updated_at?: string;
  checks: PRCheckItem[];
}

export interface WorkspacePRResponse {
  is_git: boolean;
  branch: string;
  default_branch: string;
  is_default_branch: boolean;
  upstream?: string;
  ahead_of_default: number;
  behind_default: number;
  dirty_count: number;
  remote_web_url?: string;
  compare_url?: string;
  gh_installed: boolean;
  gh_authenticated: boolean;
  gh_error?: string;
  pr?: WorkspacePRInfo;
  recent_commits: GitCommitSummary[];
}

export interface PRDiscussionEntry {
  id: string; body: string; url: string; createdAt: string; submittedAt?: string;
  state?: string; author: { login: string };
}

export interface UsageSnapshot {
  codex_accounts: AccountQuota[];
  antigravity?: AccountQuota;
  antigravity_accounts?: AccountQuota[];
  summary: TokenAnalyticsSummary;
  daily: DailyTokenPoint[];
  model_breakdown: BreakdownRow[];
  project_breakdown: BreakdownRow[];
  recent_sessions: SessionUsageRow[];
  updated_at: number;
}

export const CLIENT_ID = (() => {
  const key = 'tako_client_id';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = 'web_' + Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem(key, id);
  }
  return id;
})();

const DEVICE_TOKEN_KEY = 'tako_device_token';

export interface HubDaemonStatus {
  relay_settings?: RelaySettings;
  linked: boolean;
  connected: boolean;
  hub_url: string;
  host_id?: string;
  owner_username?: string;
  public_key_b64?: string;
  pending_user_code?: string;
  pending_verify_url?: string;
  pending_expires_at?: number;
  last_error?: string;
  active_p2p_peers: number;
}

export interface HubQRInviteResponse {
  qr_url: string;
  invite_token: string;
  host_id: string;
  host_name: string;
  public_key: string;
  expires_at: number;
}

export interface HubPairedDeviceRow {
  id: string;
  host_id: string;
  device_name: string;
  last_seen_at: number;
  created_at: number;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isP2P = p2pSession.isActive();
  const devTok = isP2P ? null : localStorage.getItem(DEVICE_TOKEN_KEY);
  const authHeader: Record<string, string> = devTok ? { Authorization: `Bearer ${devTok}` } : {};
  const options: RequestInit = {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...authHeader, ...(init?.headers ?? {}) },
    ...init,
  };
  let res = await takoFetch(path, options);
  if (res.status === 401 && !isP2P && window.takoDesktop) {
    try {
      await authenticateDesktop();
      res = await takoFetch(path, options);
    } catch { /* Keep the original 401 if reconnection fails. */ }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && devTok && !isP2P) {
      localStorage.removeItem(DEVICE_TOKEN_KEY);
    }
    const msg = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data as T;
}

export interface WorkspaceFileMatch {
  name: string;
  path: string;
  dir: string;
  hidden: boolean;
}

export interface RailCatalogItem { id: string; name: string; description: string; version?: string; path: string; content: string; content_truncated?: boolean }

export interface WorkspaceSearchMatch {
  line: number;
  column: number;
  length: number;
  line_content: string;
}

export interface WorkspaceSearchFileResult {
  path: string;
  matches: WorkspaceSearchMatch[];
}

export interface WorkspaceSearchResponse {
  files: WorkspaceSearchFileResult[];
  total_matches: number;
  total_files: number;
  truncated: boolean;
  duration_ms: number;
}

export interface UploadedTerminalFile {
  name: string;
  path: string;
  size: number;
  mime: string;
}

export interface TakoBot { id: string; name: string; provider: string; account_id: string; project_id: string; cwd: string; instructions: string; group?: string }
export interface TakoBotRun { id: string; bot_id: string; automation_id?: string; prompt: string; status: string; terminal_id?: string; error?: string; created_at: number; finished_at?: number }
export interface WorkspaceTask { id: string; title: string; description: string; status: 'todo' | 'in-progress' | 'review' | 'done'; priority: 'low' | 'normal' | 'high' | 'urgent'; project_id?: string; cwd?: string; bot_id?: string; revision: number; created_at: number; updated_at: number }
export interface TakoAutomation { id: string; name: string; bot_id: string; prompt: string; enabled: boolean; timezone: string; rrule: string; dtstart: number; next_run_at?: number; last_run_at?: number; last_error?: string; missed_run_grace_minutes: number; workspace_mode: 'existing' | 'new_per_run'; base_branch?: string; provider?: string; account_id?: string; project_id?: string; cwd?: string; reuse_session: boolean }

export const api = {
  railCatalog: (kind: 'skills' | 'plugins') => request<{items: RailCatalogItem[]; truncated: boolean}>(`/api/v1/rail/catalog?${new URLSearchParams({kind})}`),
  listTasks: () => request<{ items: WorkspaceTask[] }>('/api/v1/tasks'),
  saveTask: (task: WorkspaceTask) => request<WorkspaceTask>(`/api/v1/tasks${task.id ? `/${encodeURIComponent(task.id)}` : ''}`, { method: task.id ? 'PUT' : 'POST', body: JSON.stringify(task) }),
  deleteTask: (task: WorkspaceTask) => request(`/api/v1/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE', body: JSON.stringify({ revision: task.revision }) }),
  listAutomations: () => request<{ items: TakoAutomation[] }>('/api/v1/mobile/automation'),
  saveAutomation: (item: TakoAutomation) => request<TakoAutomation>(`/api/v1/mobile/automation${item.id ? `/${encodeURIComponent(item.id)}` : ''}`, { method: item.id ? 'PUT' : 'POST', body: JSON.stringify(item) }),
  deleteAutomation: (id: string) => request(`/api/v1/mobile/automation/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runAutomation: (id: string) => request<TakoBotRun>(`/api/v1/mobile/automation/${encodeURIComponent(id)}/run`, { method: 'POST' }),
  listBots: () => request<{ items: TakoBot[] }>('/api/v1/mobile/bot'),
  saveBot: (bot: TakoBot) => request<TakoBot>(`/api/v1/mobile/bot${bot.id ? `/${encodeURIComponent(bot.id)}` : ''}`, { method: bot.id ? 'PUT' : 'POST', body: JSON.stringify(bot) }),
  deleteBot: (id: string) => request(`/api/v1/mobile/bot/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listBotRuns: () => request<{ items: TakoBotRun[] }>('/api/v1/mobile/run'),
  sendBotMessage: (bot_id: string, prompt: string) => request<TakoBotRun>('/api/v1/mobile/run', { method: 'POST', body: JSON.stringify({ bot_id, prompt }) }),
  stopBotRun: (id: string) => request(`/api/v1/mobile/run/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  botRunOutput: (id: string) => request<{ output: string }>(`/api/v1/mobile/run/${encodeURIComponent(id)}/output`),
  health: () => request<{ status: string; version: string; platform?: string; uptime_sec: number; active_terminals: number }>('/api/v1/health'),
  checkUpdate: () => request<{ current_version: string; latest_version?: string; available: boolean; release_url?: string; can_apply?: boolean; apply_reason?: string }>('/api/v1/update'),
  startLinuxUpdate: () => request<{ status: string; log: string }>('/api/v1/update', { method: 'POST' }),
  linuxUpdateProgress: () => request<{ status: string; log?: string; percent?: number; downloaded?: number; total?: number }>('/api/v1/update/progress'),
  capabilities: () => request<{ codex: ProviderProbe; antigravity: ProviderProbe }>('/api/v1/capabilities'),
  listSettings: () => request<{ items: Record<string, unknown> }>('/api/v1/settings'),
  putSetting: (key: string, value: unknown) =>
    request<{ key: string; value: unknown }>(`/api/v1/settings/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(value),
    }),
  batchSettings: (items: Record<string, unknown>, only_if_missing = false) =>
    request<{ written: number; items: Record<string, unknown> }>('/api/v1/settings/batch', {
      method: 'POST',
      body: JSON.stringify({ items, only_if_missing }),
    }),
  listDirs: (path?: string) =>
    request<DirectoryListing>(`/api/v1/fs/dirs${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  pickFolder: (title?: string, initial_path?: string) =>
    request<{ path: string; cancelled: boolean }>('/api/v1/fs/pick-folder', {
      method: 'POST',
      body: JSON.stringify({ title, initial_path }),
    }),
  wsTicket: () => request<{ ticket: string }>('/api/v1/ws-ticket', { method: 'POST' }),
  stopDaemon: () => request<{ status: string }>('/api/v1/daemon/stop', { method: 'POST' }),
  openExternalTerminal: (
    cwd?: string,
    account_id?: string,
    app: 'terminal' | 'explorer' | 'vscode' | 'cursor' | 'powershell' = 'terminal',
  ) =>
    request<{ status: string; cwd: string }>('/api/v1/terminals/open-external', {
      method: 'POST',
      body: JSON.stringify({ cwd, account_id, app }),
    }),

  listAccounts: () => request<{ items: Account[] }>('/api/v1/accounts'),
  exportAccounts: () => request<unknown>('/api/v1/accounts/export'),
  importAccounts: (backup: unknown) => request<{ imported: number; skipped: number; errors: string[] }>('/api/v1/accounts/import', { method: 'POST', body: JSON.stringify(backup) }),
  getActivityHistory: () => request<{ items: import('../utils/notifications').TakoNotification[] }>('/api/v1/activity/history'),
  getSleepingAgents: () => request<{ items: Record<string, SleepingAgentRecord> }>('/api/v1/workspace/sleeping-agents'),
  patchSleepingAgents: (patch: Record<string, SleepingAgentRecord | null>) => request<{ items: Record<string, SleepingAgentRecord> }>('/api/v1/workspace/sleeping-agents', { method: 'PATCH', body: JSON.stringify(patch) }),
  sleepWorkspace: (cwd: string, terminals: string[], captures: Record<string, SleepingAgentRecord>, operationId: string) => request<{ closed: string[]; failure?: string }>('/api/v1/workspace/sleep', { method: 'POST', body: JSON.stringify({ cwd, terminals, captures, operationId }) }),
  cancelWorkspaceSleep: (operationId: string, cwd?: string) => request<{ cancelled: boolean }>('/api/v1/workspace/sleep/cancel', { method: 'POST', body: JSON.stringify({ operationId, cwd }) }),
  getWorkspaceSleepStates: () => request<{items: Record<string, {cwd: string; sleeping: boolean; operationId?: string}>}>('/api/v1/workspace/sleep-states'),
  wakeWorkspace: (cwd: string) => request<{sleeping: boolean}>('/api/v1/workspace/wake', {method:'POST',body:JSON.stringify({cwd})}),
  getActivityMarks: () => request<{ marks: Record<string, { read?: boolean; cleared?: boolean }> }>('/api/v1/activity/marks'),
  patchActivityMarks: (marks: Record<string, { read?: boolean; cleared?: boolean }>) =>
    request<{ marks: Record<string, { read?: boolean; cleared?: boolean }> }>('/api/v1/activity/marks', { method: 'PATCH', body: JSON.stringify(marks) }),
  codexHistorySharing: () => request<{ enabled: boolean }>('/api/v1/accounts/codex/history-sharing'),
  setCodexHistorySharing: (enabled: boolean) => request<{ enabled: boolean }>('/api/v1/accounts/codex/history-sharing', {
    method: 'PUT', body: JSON.stringify({ enabled }),
  }),
  getUsage: (range = '30d', refresh = false) =>
    request<UsageSnapshot>(`/api/v1/usage?range=${encodeURIComponent(range)}${refresh ? '&refresh=1' : ''}`),
  createCodexAccount: (display_name: string, device_auth = false) =>
    request<{ login_terminal_id: string; terminal: TerminalInfo }>('/api/v1/accounts/codex', {
      method: 'POST',
      body: JSON.stringify({ display_name, device_auth, client_id: CLIENT_ID }),
    }),
  reloginCodexAccount: (id: string) =>
    request<{ login_terminal_id: string; terminal: TerminalInfo }>(`/api/v1/accounts/codex/${id}/relogin`, {
      method: 'POST', body: JSON.stringify({ client_id: CLIENT_ID }),
    }),
  importCodexHome: (display_name: string, home_path: string) =>
    request<Account>('/api/v1/accounts/codex/import', {
      method: 'POST',
      body: JSON.stringify({ display_name, home_path }),
    }),
  syncAntigravityAccount: () =>
    request<{ account: Account | null }>('/api/v1/accounts/antigravity/sync', {
      method: 'POST',
    }),
  addAntigravityAccount: (agent_settings?: AgentSettingsPayload) =>
    request<{ login_terminal_id: string; terminal: TerminalInfo }>('/api/v1/accounts/antigravity/add', {
      method: 'POST',
      body: JSON.stringify({ client_id: CLIENT_ID, agent_settings }),
    }),
  switchAntigravityAccount: (id: string) =>
    request<Account>(`/api/v1/accounts/antigravity/${id}/switch`, {
      method: 'POST',
    }),
  updateAccount: (id: string, patch: { display_name?: string; is_global_default?: boolean }) =>
    request<Account>(`/api/v1/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  checkAccount: (id: string) => request<Account>(`/api/v1/accounts/${id}/check`, { method: 'POST' }),
  deleteAccount: (id: string) => request<{ deleted: string }>(`/api/v1/accounts/${id}`, { method: 'DELETE' }),

  listProjects: () => request<{ items: Project[] }>('/api/v1/projects'),
  getProjectDefaults: () => request<ProjectDefaults>('/api/v1/projects/defaults'),
  inspectProjectFolder: (path: string) =>
    request<InspectFolderResult>('/api/v1/projects/inspect', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  resolveDroppedFolder: (body: { path?: string; name?: string; child_names?: string[] }) =>
    request<InspectFolderResult>('/api/v1/projects/resolve-drop', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  checkCloneTarget: (body: { url: string; destination: string; folder_name?: string }) =>
    request<CloneTargetCheckResult>('/api/v1/projects/clone/check', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cloneProject: (body: { url: string; destination: string; folder_name?: string }) =>
    request<Project>('/api/v1/projects/clone', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createNewProject: (body: { parent_path: string; name: string }) =>
    request<Project>('/api/v1/projects/create-new', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createProject: (path: string, name?: string) =>
    request<Project>('/api/v1/projects', { method: 'POST', body: JSON.stringify({ path, name }) }),
  updateProject: (id: string, patch: { name?: string; default_codex_account_id?: string | null }) =>
    request<Project>(`/api/v1/projects/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteProject: (id: string) => request<{ deleted: string }>(`/api/v1/projects/${id}`, { method: 'DELETE' }),
  listWorktrees: (projectId: string) => request<{ items: Worktree[] }>(`/api/v1/projects/${projectId}/worktrees`),
  listBranches: (projectId: string) =>
    request<{ items: string[]; remote_items?: string[] }>(`/api/v1/projects/${projectId}/branches`),
  prepareWorktree: (projectId: string, baseBranch = '') =>
    request<{ status: string }>(`/api/v1/projects/${projectId}/worktrees/prepare`, { method: 'POST', body: JSON.stringify({ base_branch: baseBranch }) }),
  getWorktreeSettings: () => request<WorktreeSettings>('/api/v1/worktree-settings'),
  putWorktreeSettings: (settings: WorktreeSettings) => request<WorktreeSettings>('/api/v1/worktree-settings', { method: 'PUT', body: JSON.stringify(settings) }),
  getWorktreeOptions: (projectId: string) => request<WorktreeOptions>(`/api/v1/projects/${projectId}/worktree-options`),
  putWorktreeOptions: (projectId: string, override: WorktreePathOverride) => request<WorktreeOptions>(`/api/v1/projects/${projectId}/worktree-options`, { method: 'PUT', body: JSON.stringify(override) }),
  createWorktree: (projectId: string, body: { branch: string; base_branch?: string; path?: string }) =>
    request<Worktree>(`/api/v1/projects/${projectId}/worktrees`, { method: 'POST', body: JSON.stringify(body) }),
  checkWorktreeRemoval: (projectId: string, path: string, force = false) =>
    request<{ requires_force: boolean; reason?: string }>(`/api/v1/projects/${projectId}/worktrees/removal-check`, {
      method: 'POST', body: JSON.stringify({ path, force }),
    }),
  removeWorktree: (projectId: string, path: string, force = false) =>
    request<RemoveWorktreeResult>(`/api/v1/projects/${projectId}/worktrees`, {
      method: 'DELETE',
      body: JSON.stringify({ path, force }),
    }),

  listSessions: (params: { project_id?: string; provider?: string; q?: string; account_id?: string }) => {
    const qs = new URLSearchParams();
    if (params.project_id) qs.set('project_id', params.project_id);
    if (params.provider) qs.set('provider', params.provider);
    if (params.q) qs.set('q', params.q);
    if (params.account_id) qs.set('account_id', params.account_id);
    return request<{ items: SessionSummary[] }>(`/api/v1/sessions?${qs.toString()}`);
  },
  rescanHistory: () => request<{ status: string }>('/api/v1/history/rescan', { method: 'POST' }),
  getSessionLog: (id: string) => request<{ items: LogEntry[] }>(`/api/v1/sessions/${id}/log?limit=150`),
  getResumeOptions: (id: string, workspaceProjectId?: string) => {
    const qs = workspaceProjectId ? `?workspace_project_id=${encodeURIComponent(workspaceProjectId)}` : '';
    return request<ResumeOptions>(`/api/v1/sessions/${id}/resume-options${qs}`);
  },
  resumeSession: (id: string, body: { account_id: string; cwd?: string; cols?: number; rows?: number; agent_settings?: AgentSettingsPayload }) =>
    request<TerminalInfo>(`/api/v1/sessions/${id}/resume`, {
      method: 'POST',
      body: JSON.stringify({ ...body, client_id: CLIENT_ID }),
    }),
  handoffSession: (id: string, body: { target_account_id: string; cwd?: string; cols?: number; rows?: number; agent_settings?: AgentSettingsPayload }) =>
    request<{ handoff_id: string; mode: string; terminal: TerminalInfo }>(`/api/v1/sessions/${id}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ ...body, client_id: CLIENT_ID }),
    }),

  listTerminals: () => request<{ items: TerminalInfo[] }>('/api/v1/terminals'),
  terminalLinkTargets: (id: string, paths: string[], cwd?: string) => request<{ items: {
    path: string; exists: boolean; directory?: boolean; cwd?: string; relative_path?: string; absolute_path?: string;
  }[] }>(`/api/v1/terminals/${encodeURIComponent(id)}/link-targets`, { method: 'POST', body: JSON.stringify({ paths, cwd }) }),
  createTerminal: (body: { project_id?: string; account_id?: string; command?: string; shell?: string; cwd?: string; title?: string; cols?: number; rows?: number }) =>
    request<TerminalInfo>('/api/v1/terminals', {
      method: 'POST',
      body: JSON.stringify({ ...body, client_id: CLIENT_ID }),
    }),
  renameTerminal: (id: string, title: string) =>
    request<TerminalInfo>(`/api/v1/terminals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  killTerminal: (id: string) => request<{ killed: string }>(`/api/v1/terminals/${id}`, { method: 'DELETE' }),
  takeControl: (id: string, fit?: { cols: number; rows: number }, device?: 'desktop' | 'mobile') =>
    request<TerminalInfo>(`/api/v1/terminals/${id}/control`, {
      method: 'POST',
      body: JSON.stringify({ client_id: CLIENT_ID, device, fit }),
    }),
  phoneControlAll: (mode: 'restore_all' | 'take_back_all') =>
    request<{ updated: number; items: TerminalInfo[] }>('/api/v1/terminals/phone-control', {
      method: 'POST',
      body: JSON.stringify({ client_id: CLIENT_ID, mode }),
    }),

  startPairing: () => request<{ pair_code: string; expires_at: string }>('/api/v1/remote/pair/start', { method: 'POST' }),
  completePairing: async (pair_code: string, device_name: string) => {
    const res = await request<{ device: PairedDevice; device_token: string }>('/api/v1/remote/pair', {
      method: 'POST',
      body: JSON.stringify({ pair_code, device_name }),
    });
    if (res.device_token) {
      localStorage.setItem(DEVICE_TOKEN_KEY, res.device_token);
    }
    return res;
  },
  listRemoteDevices: () => request<{ items: PairedDevice[] }>('/api/v1/remote/devices'),
  getRemoteNetwork: () =>
    request<{
      lan_enabled: boolean;
      listening_on_lan: boolean;
      listening_on_tailscale?: boolean;
      port: string;
      lan_urls: string[];
      tailscale_urls?: string[];
    }>('/api/v1/remote/network'),
  revokeRemoteDevice: (id: string) => request<{ revoked: string }>(`/api/v1/remote/devices/${id}`, { method: 'DELETE' }),
  getHubStatus: () => request<HubDaemonStatus>('/api/v1/remote/hub/status'),
  connectHub: (hub_url: string) =>
    request<{ user_code: string; verify_url: string; expires_at: number }>('/api/v1/remote/hub/connect', {
      method: 'POST',
      body: JSON.stringify({ hub_url }),
    }),
  disconnectHub: () => request<{ ok: boolean }>('/api/v1/remote/hub/disconnect', { method: 'POST' }),
  createHubQRInvite: () => request<HubQRInviteResponse>('/api/v1/remote/hub/invite', { method: 'POST' }),
  listHubDevices: () => request<{ items: HubPairedDeviceRow[] }>('/api/v1/remote/hub/devices'),
  revokeHubDevice: (id: string) =>
    request<{ revoked: string }>(`/api/v1/remote/hub/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  workspaceTree: (cwd: string, rel = '') => {
    const sp = new URLSearchParams({ cwd, metadata: '0' });
    if (rel) sp.set('rel', rel);
    return request<{ root: string; rel: string; items: WorkspaceTreeEntry[] }>(`/api/v1/workspace/tree?${sp.toString()}`);
  },
  workspaceFile: (cwd: string, filePath: string) => {
    const sp = new URLSearchParams({ cwd, path: filePath });
    return request<WorkspaceFileContent>(`/api/v1/workspace/file?${sp.toString()}`);
  },
  workspaceWriteFile: (
    cwd: string,
    filePath: string,
    content: string,
    opts?: { expectedMtimeMs?: number; force?: boolean },
  ) =>
    request<{ path: string; size: number; mtime_ms?: number }>('/api/v1/workspace/file', {
      method: 'PUT',
      body: JSON.stringify({
        cwd,
        path: filePath,
        content,
        ...(opts?.expectedMtimeMs !== undefined ? { expected_mtime_ms: opts.expectedMtimeMs } : {}),
        ...(opts?.force ? { force: true } : {}),
      }),
    }),
  workspaceFileOperation: (body: {
    cwd: string;
    action: 'create_file' | 'create_folder' | 'rename' | 'duplicate' | 'delete' | 'copy' | 'move' | 'undo' | 'redo';
    path: string;
    target?: string;
    paths?: string[];
    source_cwd?: string;
    permanent?: boolean;
  }) => request<WorkspaceMutationResult>('/api/v1/workspace/file-operation', {
    method: 'POST', body: JSON.stringify(body),
  }),
  workspaceHistory: (cwd: string) => request<WorkspaceHistory>(`/api/v1/workspace/file-history?${new URLSearchParams({ cwd })}`),
  workspaceWatch: (cwd: string) => request(`/api/v1/workspace/watch?${new URLSearchParams({ cwd })}`),
  workspaceDesktopAction: (cwd: string, paths: string[], action: 'copy' | 'cut' | 'open' | 'open-with') => request('/api/v1/workspace/desktop-action', { method: 'POST', body: JSON.stringify({ cwd, paths, action }) }),
  workspacePaste: (cwd: string, path: string) => request<WorkspaceMutationResult>('/api/v1/workspace/paste', { method: 'POST', body: JSON.stringify({ cwd, path }) }),
  workspaceImport: async (cwd: string, path: string, files: { file: File; path: string }[], directories: string[] = []) => {
    const data = new FormData();
    data.append('manifest', JSON.stringify({ cwd, path, files: files.map(file => file.path), directories }));
    for (const file of files) data.append('file', file.file, file.file.name);
    const token = p2pSession.isActive() ? null : localStorage.getItem(DEVICE_TOKEN_KEY);
    const response = await takoFetch('/api/v1/workspace/import', { method: 'POST', body: data, credentials: 'include', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error?.error?.message || `Import failed (HTTP ${response.status})`); }
    return response.json() as Promise<WorkspaceMutationResult>;
  },
  workspaceFileRawUrl: (cwd: string, filePath: string, ref?: string) => {
    const sp = new URLSearchParams({ cwd, path: filePath });
    if (ref) sp.set('ref', ref);
    return `/api/v1/workspace/file/raw?${sp.toString()}`;
  },
  workspaceReveal: (cwd: string, filePath: string) => {
    if (!canRevealLocalFile()) return Promise.reject(new Error('Opening remote paths in the local OS is not available.'));
    if (window.takoDesktop?.RevealWorkspaceFile) return window.takoDesktop.RevealWorkspaceFile(cwd, filePath);
    return request<{ ok: boolean }>('/api/v1/workspace/reveal', {
      method: 'POST',
      body: JSON.stringify({ cwd, path: filePath }),
    });
  },
  workspaceFindFiles: (cwd: string, q: string, opts?: { showDotfiles?: boolean; showIgnored?: boolean; limit?: number; signal?: AbortSignal }) => {
    const sp = new URLSearchParams({ cwd, q });
    if (opts?.showDotfiles === false) sp.set('show_dotfiles', '0');
    if (opts?.showIgnored === true) sp.set('show_ignored', '1');
    if (opts?.limit) sp.set('limit', String(opts.limit));
    return request<{ items: WorkspaceFileMatch[]; total: number }>(`/api/v1/workspace/files?${sp.toString()}`, {
      signal: opts?.signal,
    });
  },
  workspaceSearch: (
    cwd: string,
    q: string,
    opts?: {
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      include?: string;
      exclude?: string;
      maxResults?: number;
      signal?: AbortSignal;
    },
  ) => {
    const sp = new URLSearchParams({ cwd, q });
    if (opts?.caseSensitive) sp.set('case_sensitive', '1');
    if (opts?.wholeWord) sp.set('whole_word', '1');
    if (opts?.regex) sp.set('regex', '1');
    if (opts?.include?.trim()) sp.set('include', opts.include.trim());
    if (opts?.exclude?.trim()) sp.set('exclude', opts.exclude.trim());
    if (opts?.maxResults) sp.set('max_results', String(opts.maxResults));
    return request<WorkspaceSearchResponse>(`/api/v1/workspace/search?${sp.toString()}`, {
      signal: opts?.signal,
    }).then((res) => ({
      ...res,
      // Older daemons serialize an empty native search result as null.
      files: res.files ?? [],
    }));
  },
  workspaceGitStatus: (cwd: string) =>
    request<GitStatusResponse>(`/api/v1/workspace/git/status?${new URLSearchParams({ cwd }).toString()}`),
  workspaceGitDiff: (
    cwd: string,
    filePath: string,
    opts?: { staged?: boolean; untracked?: boolean; committed?: boolean },
  ) => {
    const sp = new URLSearchParams({ cwd, path: filePath });
    if (opts?.staged) sp.set('staged', 'true');
    if (opts?.untracked) sp.set('untracked', 'true');
    if (opts?.committed) sp.set('committed', 'true');
    return request<{ path: string; diff: string }>(`/api/v1/workspace/git/diff?${sp.toString()}`);
  },
  workspaceGitFileDiff: (
    cwd: string,
    filePath: string,
    opts?: {
      staged?: boolean;
      untracked?: boolean;
      committed?: boolean;
      originalPath?: string;
      baseRef?: string;
      commit?: string;
      baseOID?: string;
      headOID?: string;
      omitPatch?: boolean;
    },
  ) => {
    const sp = new URLSearchParams({ cwd, path: filePath });
    if (opts?.staged) sp.set('staged', 'true');
    if (opts?.untracked) sp.set('untracked', 'true');
    if (opts?.committed) sp.set('committed', 'true');
    if (opts?.originalPath) sp.set('original_path', opts.originalPath);
    if (opts?.baseRef) sp.set('base_ref', opts.baseRef);
    if (opts?.commit) sp.set('commit', opts.commit);
    if (opts?.baseOID) sp.set('base_oid', opts.baseOID);
    if (opts?.headOID) sp.set('head_oid', opts.headOID);
    if (opts?.omitPatch) sp.set('omit_patch', '1');
    return request<GitFileDiffResponse>(`/api/v1/workspace/git/file-diff?${sp.toString()}`);
  },
  workspaceGitStage: (cwd: string, paths?: string[], all?: boolean) =>
    request<GitStatusResponse>('/api/v1/workspace/git/stage', {
      method: 'POST',
      body: JSON.stringify({ cwd, paths, all }),
    }),
  workspaceGitUnstage: (cwd: string, paths?: string[], all?: boolean) =>
    request<GitStatusResponse>('/api/v1/workspace/git/unstage', {
      method: 'POST',
      body: JSON.stringify({ cwd, paths, all }),
    }),
  workspaceGitDiscard: (cwd: string, filePath: string, untracked: boolean) =>
    request<GitActionResponse>('/api/v1/workspace/git/discard', {
      method: 'POST',
      body: JSON.stringify({ cwd, path: filePath, untracked }),
    }),
  workspaceGitDiscardMany: (cwd: string, entries: { path: string; untracked: boolean }[]) => request<GitActionResponse>('/api/v1/workspace/git/discard', { method: 'POST', body: JSON.stringify({ cwd, entries }) }),
  workspaceGitResolve: (cwd: string, path: string, resolution: 'ours' | 'theirs' | 'delete' | 'resolved') => request<GitStatusResponse>('/api/v1/workspace/git/resolve', { method: 'POST', body: JSON.stringify({ cwd, path, resolution }) }),
  workspaceGitOperation: (cwd: string, action: 'continue' | 'abort', operation?: GitStatusResponse['operation']) => request<GitActionResponse>('/api/v1/workspace/git/operation', { method: 'POST', body: JSON.stringify({ cwd, action, operation }) }),
  workspaceGitHistory: (cwd: string, offset = 0, opts?: { scope?: 'all' | 'branch'; base?: string; limit?: number }) => {
    const sp = new URLSearchParams({ cwd, offset: String(offset) });
    if (opts?.scope) sp.set('scope', opts.scope);
    if (opts?.base) sp.set('base', opts.base);
    if (opts?.limit) sp.set('limit', String(opts.limit));
    return request<{ items: GitHistoryCommit[]; has_more: boolean; branch_only?: boolean }>(`/api/v1/workspace/git/history?${sp.toString()}`);
  },
  workspaceGitCompare: (cwd: string, opts?: { base?: string; commit?: string }) => request<GitCompareResponse>(`/api/v1/workspace/git/compare?${new URLSearchParams({ cwd, ...(opts?.base ? { base: opts.base } : {}), ...(opts?.commit ? { commit: opts.commit } : {}) })}`),
  workspaceGitCommit: (cwd: string, message: string, opts?: { after?: 'push' | 'sync'; stageAll?: boolean }) =>
    request<GitActionResponse>('/api/v1/workspace/git/commit', {
      method: 'POST',
      body: JSON.stringify({ cwd, message, after: opts?.after, stage_all: opts?.stageAll }),
    }),
  workspaceGitSync: (cwd: string, action: 'fetch' | 'pull' | 'pull_rebase' | 'push' | 'force_push' | 'publish' | 'sync') =>
    request<{ ok: boolean; output: string; status: GitStatusResponse }>('/api/v1/workspace/git/sync', {
      method: 'POST',
      body: JSON.stringify({ cwd, action }),
    }),
  workspaceGitBranches: (cwd: string) =>
    request<{ current: string; branches: GitBranchEntry[] }>(
      `/api/v1/workspace/git/branches?${new URLSearchParams({ cwd }).toString()}`,
    ),
  workspaceGitCheckout: (cwd: string, branch: string, create = false, remote = false) =>
    request<{ ok: boolean; branch: string; status: GitStatusResponse }>('/api/v1/workspace/git/checkout', {
      method: 'POST',
      body: JSON.stringify({ cwd, branch, create, remote }),
    }),
  workspaceGitGenerateCommitMessage: (
    payload: {
      cwd: string;
      agent?: 'auto' | 'codex' | 'antigravity';
      preferred_agent?: 'codex' | 'antigravity';
      model?: string;
      effort?: string;
      custom_prompt?: string;
    },
    signal?: AbortSignal,
  ) =>
    request<{ message: string; agent: string; model?: string }>('/api/v1/workspace/git/generate-commit-message', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),
  workspaceChecks: (cwd?: string) => {
    const sp = new URLSearchParams();
    if (cwd) sp.set('cwd', cwd);
    return request<WorkspaceChecksResponse>(`/api/v1/workspace/checks?${sp.toString()}`);
  },
  workspacePR: (cwd?: string) => {
    const sp = new URLSearchParams();
    if (cwd) sp.set('cwd', cwd);
    return request<WorkspacePRResponse>(`/api/v1/workspace/pr?${sp.toString()}`);
  },
  workspacePRCreate: (payload: { cwd: string; title: string; body?: string; base?: string; draft?: boolean }) =>
    request<{ url: string }>('/api/v1/workspace/pr/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  workspacePRComments: (cwd: string, number: number) => request<{comments: PRDiscussionEntry[]; reviews: PRDiscussionEntry[]}>(`/api/v1/workspace/pr/comments?${new URLSearchParams({cwd,number:String(number)})}`),
  workspacePRCommentCreate: (payload: {cwd: string; number: number; body: string}) => request<{url: string}>('/api/v1/workspace/pr/comments', {method:'POST',body:JSON.stringify(payload)}),
  workspacePRMerge: (cwd: string, method: 'squash' | 'merge' | 'rebase' = 'squash') =>
    request<{ status: string; output: string }>('/api/v1/workspace/pr/merge', {
      method: 'POST',
      body: JSON.stringify({ cwd, method }),
    }),
  uploadTerminalFiles: async (terminalId: string, files: File[]): Promise<{ items: UploadedTerminalFile[] }> => {
    const form = new FormData();
    for (const file of files) {
      form.append('files', file, file.name);
    }
    const devTok = p2pSession.isActive() ? null : localStorage.getItem(DEVICE_TOKEN_KEY);
    const headers: Record<string, string> = devTok ? { Authorization: `Bearer ${devTok}` } : {};
    const res = await takoFetch(`/api/v1/terminals/${encodeURIComponent(terminalId)}/upload`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    if (!Array.isArray(data.items) || data.items.length !== files.length || data.items.some((item: UploadedTerminalFile) => typeof item?.path !== 'string' || !item.path)) {
      throw new Error('The host did not confirm the uploaded files. Reconnect and try attaching the images again.');
    }
    return data as { items: UploadedTerminalFile[] };
  },
  sendNativeNotification: (payload: {
    completed_turn_id?: string;
    activity_state?: 'permission' | 'failed';
    activity_revision?: number;
    id?: string;
    title: string;
    body: string;
    silent?: boolean;
    terminal_id?: string;
    project_id?: string;
    cwd?: string;
  }) =>
    request<{ status: string }>('/api/v1/notifications/native', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
