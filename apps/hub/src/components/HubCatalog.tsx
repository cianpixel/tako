import {HubOverlayPresence} from './HubOverlayPresence';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CalendarClock,
  Check,
  ChevronRight,
  ChevronDown,
  Gauge,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import type { HubHostInfo } from '@tako/remote/hubStore';
import { HubPortalDialog, HubField } from './HubPortalDialog';
import type { HomeTabId } from './HubHomeIcons';
import type { HubAgent, HubQuota, HubUsage, useHubComputers } from '../useHubComputers';
import { AntigravityIcon, OpenAIIcon } from './HubProviderIcons';

type BotRecord = {
  _hostId?: string;
  updated_at?: number;
  id: string;
  name: string;
  provider: string;
  account_id: string;
  project_id: string;
  cwd: string;
  instructions: string;
  group?: string;
};
type Automation = {
  workspace_mode?: 'existing' | 'new_per_run';
  base_branch?: string;
  provider?: string;
  account_id?: string;
  project_id?: string;
  cwd?: string;
  reuse_session?: boolean;
  id: string;
  name: string;
  bot_id: string;
  prompt: string;
  enabled: boolean;
  timezone: string;
  rrule: string;
  dtstart: number;
  next_run_at?: number;
  missed_run_grace_minutes: number;
};
type Run = {
  id: string;
  bot_id: string;
  automation_id?: string;
  prompt: string;
  status: string;
  terminal_id?: string;
  error?: string;
  created_at: number;
};
type Option = { id: string; name?: string; display_name?: string; provider?: string };
type Data = ReturnType<typeof useHubComputers>;
type Props = {
  tab: Exclude<HomeTabId, 'feed'>;
  active: boolean;
  hosts: HubHostInfo[];
  data: Data;
  onOpen: (
    host: HubHostInfo,
    target?: { terminalId?: string; sessionId?: string; projectId?: string; cwd?: string },
  ) => void;
};
const titleOf = (tab: Props['tab']) => tab[0].toUpperCase() + tab.slice(1);
const when = (value?: number | string) =>
  value ? new Date(value).toLocaleString() : 'Not scheduled';

/** Tabs retain their own selection, filters and open content while hidden. */
export function HubCatalog({ tab, active, hosts, data, onOpen }: Props) {
  const [picked, setPicked] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customSchedule, setCustomSchedule] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [bots, setBots] = useState<BotRecord[]>([]);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [editor, setEditor] = useState<BotRecord | Automation | null>(null);
  const [remove, setRemove] = useState<BotRecord | Automation | null>(null);
  const [accounts, setAccounts] = useState<Option[]>([]);
  const [projects, setProjects] = useState<Option[]>([]);
  const [selectedBot, setSelectedBot] = useState<BotRecord | null>(null);
  const [pendingBot, setPendingBot] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [output, setOutput] = useState<Record<string, string>>({});
  const host =
    hosts.find((item) => item.id === picked) || hosts.find((item) => item.online) || hosts[0];
  const snapshot = host ? data.computers[host.id] : undefined;
  const latestHost = useRef(host?.id);
  const outputFlights = useRef(new Set<string>());
  latestHost.current = host?.id;
  useEffect(() => {
    if (!active || !selectedBot || !host) return;
    let cancelled = false;
    for (const run of runs) {
      if (
        run.bot_id !== selectedBot.id ||
        !run.terminal_id ||
        !['completed', 'failed'].includes(run.status) ||
        output[run.id] !== undefined ||
        outputFlights.current.has(run.id)
      )
        continue;
      outputFlights.current.add(run.id);
      void data
        .request<{ output: string }>(host, '/api/v1/mobile/run/' + run.id + '/output')
        .then((value) => {
          if (!cancelled) setOutput((old) => ({ ...old, [run.id]: assistantText(value.output) }));
        })
        .catch((failure) => {
          if (!cancelled)
            setError(failure instanceof Error ? failure.message : 'Could not read the response.');
        })
        .finally(() => outputFlights.current.delete(run.id));
    }
    return () => {
      cancelled = true;
    };
  }, [active, selectedBot?.id, host?.id, runs, output]);
  const load = async () => {
    if (!host || !host.online) return;
    setLoading(true);
    setLoadError('');
    try {
      if (tab === 'usage') {
        await data.refresh(true);
      } else if (tab === 'agents') {
        await data.refresh();
      } else {
        if (tab === 'bots' && !picked) {
          const entries = await Promise.all(
            hosts.map(async (computer) => {
              if (!computer.online) return { computer, error: 'Computer is offline.' };
              try {
                const [b, r] = await Promise.all([
                  data.request<{ items: BotRecord[] }>(computer, '/api/v1/mobile/bot'),
                  data.request<{ items: Run[] }>(computer, '/api/v1/mobile/run'),
                ]);
                return {
                  computer,
                  bots: b.items.map((bot) => ({ ...bot, _hostId: computer.id })),
                  runs: r.items,
                };
              } catch (failure) {
                return {
                  computer,
                  error: failure instanceof Error ? failure.message : 'Could not load bots.',
                };
              }
            }),
          );
          if (latestHost.current !== host.id) return;
          setBots((old) =>
            entries.flatMap(
              (entry) => entry.bots || old.filter((bot) => bot._hostId === entry.computer.id),
            ),
          );
          setRuns(entries.flatMap((entry) => entry.runs || []));
          const errors = entries
            .filter((entry) => entry.error)
            .map((entry) => entry.computer.name + ': ' + entry.error);
          setLoadError(errors.join('\n'));
          setLoaded(true);
          return;
        }
        const [b, a, r] = await Promise.all([
          data.request<{ items: BotRecord[] }>(host, '/api/v1/mobile/bot'),
          data.request<{ items: Automation[] }>(host, '/api/v1/mobile/automation'),
          data.request<{ items: Run[] }>(host, '/api/v1/mobile/run'),
        ]);
        if (latestHost.current !== host.id) return;
        setBots(b.items);
        setAutomations(
          a.items.map((value) => ({
            ...value,
            bot_id: value.bot_id.startsWith('automation:') ? '' : value.bot_id,
          })),
        );
        setRuns(r.items);
      }
      if (latestHost.current === host.id) setLoaded(true);
    } catch (failure) {
      if (latestHost.current === host.id)
        setLoadError(failure instanceof Error ? failure.message : 'Could not load this computer.');
    } finally {
      if (latestHost.current === host.id) setLoading(false);
    }
  };
  useEffect(() => {
    if (!active) return;
    void load();
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === 'visible') void load();
      },
      tab === 'usage' ? 30000 : 10000,
    );
    return () => window.clearInterval(timer);
  }, [active, host?.id, tab, picked]);
  useEffect(() => {
    setBots([]);
    setAutomations([]);
    setRuns([]);
    setSelectedBot(null);
    setEditor(null);
    setRemove(null);
    setOutput({});
    setLoaded(false);
    setError('');
  }, [picked]);
  useEffect(() => {
    if (pendingBot && loaded) {
      const bot = bots.find((item) => item.id === pendingBot);
      if (bot) {
        setSelectedBot(bot);
        setPendingBot(null);
      }
    }
  }, [pendingBot, bots, loaded]);
  useEffect(() => {
    if (tab !== 'agents' && tab !== 'bots' && !picked && hosts.length)
      setPicked((hosts.find((item) => item.online) || hosts[0]).id);
  }, [hosts, tab, picked]);
  const agentRows = useMemo(() => {
    const rows: { host: HubHostInfo; agent: HubAgent; terminal: boolean }[] = [];
    for (const computer of Object.values(data.computers)) {
      const live = computer.terminals || [];
      const sessionIds = new Set(live.map((item) => item.resumed_session_id));
      for (const agent of live)
        if (agent.status === 'running') rows.push({ host: computer.host, agent, terminal: true });
      for (const agent of computer.sessions || [])
        if (!sessionIds.has(agent.id)) rows.push({ host: computer.host, agent, terminal: false });
    }
    return rows
      .filter(
        (row) =>
          (!picked || row.host.id === picked) &&
          `${row.agent.title} ${row.agent.project_name} ${row.host.name}`
            .toLowerCase()
            .includes(query.toLowerCase()) &&
          (filter === 'all' ||
            (filter === 'needs-you'
              ? row.agent.activity_state === 'permission'
              : row.agent.activity_state === 'working')),
      )
      .sort(
        (a, b) =>
          Number(b.agent.activity_state === 'permission') -
            Number(a.agent.activity_state === 'permission') ||
          Number(b.agent.activity_state === 'working') -
            Number(a.agent.activity_state === 'working') ||
          new Date(b.agent.last_active_at || 0).getTime() -
            new Date(a.agent.last_active_at || 0).getTime(),
      );
  }, [data.computers, picked, query, filter]);
  const begin = async (value?: BotRecord | Automation) => {
    setCustomSchedule(
      !!value && 'rrule' in value && !/FREQ=(DAILY|WEEKLY|HOURLY)/.test(value.rrule),
    );
    if (!host) return;
    setError('');
    try {
      const [a, p] = await Promise.all([
        data.request<{ items: Option[] }>(host, '/api/v1/accounts'),
        data.request<{ items: Option[] }>(host, '/api/v1/projects'),
      ]);
      if (latestHost.current !== host.id) return;
      setAccounts(a.items);
      setProjects(p.items);
      setEditor(
        value ||
          (tab === 'bots' || tab === 'agents'
            ? {
                id: '',
                name: tab === 'agents' ? 'New agent' : '',
                provider: 'codex',
                account_id: a.items.find((item) => item.provider === 'codex')?.id || '',
                project_id: p.items[0]?.id || '',
                cwd: '',
                instructions: '',
              }
            : {
                id: '',
                name: '',
                bot_id: '',
                provider: 'codex',
                account_id: a.items.find((item) => item.provider === 'codex')?.id || '',
                project_id: p.items[0]?.id || '',
                cwd: '',
                reuse_session: false,
                prompt: '',
                enabled: true,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0',
                dtstart: Date.now(),
                missed_run_grace_minutes: 15,
                workspace_mode: 'existing',
                base_branch: '',
              }),
      );
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Could not load account and project options.',
      );
    }
  };
  const mutate = async (path: string, method: string, body?: unknown) => {
    if (!host || mutation.current) return false;
    mutation.current = true;
    setBusy(true);
    setError('');
    try {
      await data.request(host, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Could not save. Refresh before retrying.',
      );
      return false;
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };
  const newRun = async () => {
    if (!selectedBot || !prompt.trim()) return;
    if (
      await mutate('/api/v1/mobile/run', 'POST', { bot_id: selectedBot.id, prompt: prompt.trim() })
    ) {
      setPrompt('');
      void load();
    }
  };
  const list = tab === 'bots' ? bots : automations;
  const relevant = list
    .filter((item) =>
      `${item.name} ${'instructions' in item ? item.instructions : item.prompt}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort((a, b) => {
      if (tab !== 'bots') return a.name.localeCompare(b.name);
      const score = (item: BotRecord) => {
        const activity = runs.filter((run) => run.bot_id === item.id);
        const needs = activity.some((run) =>
          Object.values(data.computers).some((pc) =>
            pc.terminals?.some(
              (terminal) =>
                terminal.id === run.terminal_id && terminal.activity_state === 'permission',
            ),
          ),
        );
        return {
          needs,
          time: Math.max(item.updated_at || 0, ...activity.map((run) => run.created_at)),
        };
      };
      const left = score(a as BotRecord),
        right = score(b as BotRecord);
      return (
        Number(right.needs) - Number(left.needs) ||
        right.time - left.time ||
        a.name.localeCompare(b.name)
      );
    });
  useEffect(() => {
    if (!active || !host) return;
    let timer: number | undefined;
    const change = (event: Event) => {
      if ((event as CustomEvent).detail?.hostId !== host.id || timer) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void load();
      }, 100);
    };
    window.addEventListener('tako:catalog-updated', change);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('tako:catalog-updated', change);
    };
  }, [active, host?.id, tab]);
  const Icon =
    tab === 'bots'
      ? Bot
      : tab === 'agents'
        ? SquareTerminal
        : tab === 'usage'
          ? Gauge
          : CalendarClock;
  return (
    <section className="hub-catalog">
      <div className="hub-page-heading">
        <h1>{titleOf(tab)}</h1>
        <button
          type="button"
          className="hub-icon-button"
          aria-label={`Refresh ${tab}`}
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw size={20} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
      <div className="hub-catalog-tools">
        <button
          type="button"
          className="hub-computer-line"
          aria-label={`${titleOf(tab)} computer`}
          onClick={() => setPickerOpen(true)}
        >
          {(tab === 'agents' || tab === 'bots') && !picked
            ? 'All computers'
            : host?.name || 'Choose computer'}
          <ChevronDown size={12} />
        </button>

        {tab !== 'usage' && (
          <label className="hub-search">
            <Search size={17} />
            <input
              aria-label={`Search ${tab}`}
              placeholder="Search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
      </div>
      {tab === 'agents' && (
        <div className="hub-catalog-filter">
          {[
            ['all', 'All'],
            ['working', 'Working'],
            ['needs-you', 'Needs you'],
          ].map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {tab === 'agents' && host && (
        <button
          type="button"
          className="hub-catalog-create hub-button"
          disabled={!host.online}
          onClick={() => void begin()}
        >
          <Plus size={24} />
          <span>New agent</span>
        </button>
      )}
      {!host ? (
        <div className="hub-empty">
          <Icon size={40} />
          <h2>Connect your computer</h2>
          <p>Pair a computer from Feed to see {tab}.</p>
        </div>
      ) : (
        <>
          {!host.online && (
            <p className="hub-settings-hint" role="status">
              {host.name} is offline. Showing retained data.
            </p>
          )}
          {(loadError || error) && (
            <p className="hub-catalog-error" role="alert">
              {(loadError || error).includes('404')
                ? 'Update Tako on this PC to enable Bots and Automations.'
                : loadError || error}
            </p>
          )}
          {snapshot?.state === 'error' && (
            <p className="hub-catalog-error" role="alert">
              {snapshot.error}
            </p>
          )}
          {loading && !loaded && (
            <p className="hub-catalog-wait" role="status">
              <Loader2 size={20} className="animate-spin" />
              Loading {tab}â€¦
            </p>
          )}
          {tab === 'agents' && (
            <div className="hub-setting-group">
              {agentRows.map(({ host: pc, agent, terminal }) => (
                <button
                  type="button"
                  className="hub-setting-row hub-agent-row"
                  key={pc.id + ':' + agent.id}
                  disabled={!pc.online}
                  onClick={() =>
                    onOpen(pc, {
                      ...(terminal ? { terminalId: agent.id } : { sessionId: agent.id }),
                      projectId: agent.project_id,
                      cwd: agent.cwd || agent.raw_cwd,
                    })
                  }
                >
                  <span className={`hub-agent-state is-${agent.activity_state || 'done'}`}>
                    {agent.activity_state === 'working' ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <Check size={14} />
                    )}
                  </span>
                  <span>
                    <strong>{agent.title || 'Untitled agent'}</strong>
                    <small>
                      {agent.last_preview ||
                        agent.latest_preview ||
                        agent.project_name ||
                        agent.provider}
                    </small>
                    <small>
                      {pc.name} Â· {agent.activity_state || 'Done'}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))}
              {!busy && agentRows.length === 0 && (
                <div className="hub-empty">
                  <SquareTerminal size={36} />
                  <h2>No matching agents</h2>
                  <p>Start an agent on your computer or change the filter.</p>
                </div>
              )}
            </div>
          )}
          {tab === 'usage' && (
            <UsageSummary
              value={snapshot?.usage}
              all={Object.values(data.computers).flatMap((item) =>
                item.usage ? [item.usage] : [],
              )}
            />
          )}
          {(tab === 'bots' || tab === 'automations') && (
            <>
              <div className="hub-setting-group">
                {relevant.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className="hub-setting-row"
                    onClick={() =>
                      tab === 'bots'
                        ? (() => {
                            const bot = item as BotRecord;
                            if (bot._hostId && bot._hostId !== host.id) {
                              setPendingBot(bot.id);
                              setPicked(bot._hostId);
                            } else setSelectedBot(bot);
                          })()
                        : void begin(item)
                    }
                  >
                    <Icon size={22} />
                    <span>
                      <strong>{item.name}</strong>
                      <small>
                        {'instructions' in item
                          ? [
                              item.group || item.provider,
                              (item as BotRecord)._hostId
                                ? hosts.find((host) => host.id === (item as BotRecord)._hostId)
                                    ?.name
                                : '',
                            ]
                              .filter(Boolean)
                              .join(' Â· ')
                          : ((item as Automation).enabled ? 'On' : 'Off') +
                            ' Â· ' +
                            when((item as Automation).next_run_at)}
                      </small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
              {!loading && loaded && relevant.length === 0 && !loadError && (
                <div className="hub-empty">
                  <Icon size={40} />
                  <h2>No {tab} yet</h2>
                  <p>
                    {tab === 'bots'
                      ? 'Create a bot on this computer to give it recurring work.'
                      : 'Schedule work to run on this computer, even when your phone is closed.'}
                  </p>
                </div>
              )}
              <button
                type="button"
                className="hub-catalog-create hub-button hub-primary"
                disabled={!host.online || !loaded || !!loadError}
                onClick={() => void begin()}
              >
                <Plus size={24} />
                <span>New {tab === 'bots' ? 'bot' : 'automation'}</span>
              </button>
            </>
          )}
        </>
      )}
      <HubOverlayPresence>{pickerOpen && (
        <HubPortalDialog
          title="Choose computer"
          description="Select the computer to show."
          variant="actions"
          onClose={() => setPickerOpen(false)}
          onSubmit={(event) => event.preventDefault()}
        >
          <div className="hub-setting-group">
            {(tab === 'agents' || tab === 'bots') && (
              <button
                type="button"
                className="hub-setting-row"
                onClick={() => {
                  setPicked('');
                  setPickerOpen(false);
                }}
              >
                <span>All computers</span>
                {!picked && <Check size={17} />}
              </button>
            )}
            {hosts.map((value) => (
              <button
                type="button"
                key={value.id}
                className="hub-setting-row"
                onClick={() => {
                  setPicked(value.id);
                  setPickerOpen(false);
                }}
              >
                <span>
                  <strong>{value.name}</strong>
                  <small>{value.online ? 'Online' : 'Offline'}</small>
                </span>
                {value.id === (picked || host?.id) && <Check size={17} />}
              </button>
            ))}
          </div>
        </HubPortalDialog>
      )}</HubOverlayPresence>
      <HubOverlayPresence>{editor && host && (
        <HubPortalDialog
          title={
            (editor.id ? 'Edit ' : 'New ') +
            (tab === 'bots' ? 'bot' : tab === 'agents' ? 'agent' : 'automation')
          }
          description={host.name}
          busy={busy}
          onClose={() => setEditor(null)}
          onSubmit={(event) => {
            event.preventDefault();
            if (tab === 'agents') {
              if (mutation.current) return;
              mutation.current = true;
              setBusy(true);
              setError('');
              void data
                .request<{ terminal_id: string; cwd: string }>(host, '/api/v1/mobile/agent', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(editor),
                })
                .then((result) => {
                  setEditor(null);
                  onOpen(host, {
                    terminalId: result.terminal_id,
                    projectId: editor.project_id,
                    cwd: result.cwd,
                  });
                })
                .catch((failure) => setError(String(failure)))
                .finally(() => {
                  mutation.current = false;
                  setBusy(false);
                });
              return;
            }
            void (async () => {
              if (
                await mutate(
                  '/api/v1/mobile/' +
                    (tab === 'bots' ? 'bot' : 'automation') +
                    (editor.id ? '/' + editor.id : ''),
                  editor.id ? 'PUT' : 'POST',
                  editor,
                )
              ) {
                setEditor(null);
                void load();
              }
            })();
          }}
          footer={
            <>
              <button
                type="button"
                className="hub-button"
                onClick={() => setEditor(null)}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="hub-button hub-primary"
                disabled={busy || !editor.name.trim()}
              >
                {busy ? 'Savingâ€¦' : 'Save'}
              </button>
            </>
          }
        >
          <HubField
            label="Name"
            value={editor.name}
            onChange={(event) => setEditor({ ...editor, name: event.target.value })}
          />
          {'instructions' in editor ? (
            <>
              <label className="hub-field">
                <span>Provider</span>
                <select
                  value={editor.provider}
                  onChange={(event) =>
                    setEditor({ ...editor, provider: event.target.value, account_id: '' })
                  }
                >
                  <option value="codex">Codex</option>
                  <option value="antigravity">Antigravity</option>
                </select>
              </label>
              <label className="hub-field">
                <span>Account</span>
                <select
                  required
                  value={editor.account_id}
                  onChange={(event) => setEditor({ ...editor, account_id: event.target.value })}
                >
                  <option value="">Choose account</option>
                  {accounts
                    .filter((item) => item.provider === editor.provider)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.display_name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="hub-field">
                <span>Project</span>
                <select
                  value={editor.project_id}
                  onChange={(event) => setEditor({ ...editor, project_id: event.target.value })}
                >
                  <option value="">Choose folder instead</option>
                  {projects.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {!editor.project_id && (
                <HubField
                  label="Working folder"
                  value={editor.cwd}
                  onChange={(event) => setEditor({ ...editor, cwd: event.target.value })}
                />
              )}
              <label className="hub-field">
                <span>Instructions</span>
                <textarea
                  value={editor.instructions}
                  onChange={(event) => setEditor({ ...editor, instructions: event.target.value })}
                />
              </label>
              <HubField
                label="Group"
                value={editor.group || ''}
                onChange={(event) => setEditor({ ...editor, group: event.target.value })}
              />
            </>
          ) : (
            <>
              <label className="hub-field">
                <span>Bot</span>
                <select
                  value={editor.bot_id}
                  onChange={(event) => setEditor({ ...editor, bot_id: event.target.value })}
                >
                  <option value="">New agent for this automation</option>
                  {bots.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {!editor.bot_id && (
                <>
                  <label className="hub-field">
                    <span>Provider</span>
                    <select
                      value={editor.provider || 'codex'}
                      onChange={(event) =>
                        setEditor({ ...editor, provider: event.target.value, account_id: '' })
                      }
                    >
                      <option value="codex">Codex</option>
                      <option value="antigravity">Antigravity</option>
                    </select>
                  </label>
                  <label className="hub-field">
                    <span>Account</span>
                    <select
                      required
                      value={editor.account_id || ''}
                      onChange={(event) => setEditor({ ...editor, account_id: event.target.value })}
                    >
                      <option value="">Choose account</option>
                      {accounts
                        .filter((item) => item.provider === (editor.provider || 'codex'))
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.display_name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="hub-field">
                    <span>Project</span>
                    <select
                      value={editor.project_id || ''}
                      onChange={(event) => setEditor({ ...editor, project_id: event.target.value })}
                    >
                      <option value="">Choose folder instead</option>
                      {projects.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!editor.project_id && (
                    <HubField
                      label="Working folder"
                      value={editor.cwd || ''}
                      onChange={(event) => setEditor({ ...editor, cwd: event.target.value })}
                    />
                  )}
                </>
              )}
              <label className="hub-field">
                <span>Prompt</span>
                <textarea
                  required
                  value={editor.prompt}
                  onChange={(event) => setEditor({ ...editor, prompt: event.target.value })}
                />
              </label>
              <label className="hub-field">
                <span>Repeat</span>
                <select
                  value={
                    customSchedule
                      ? 'CUSTOM'
                      : /FREQ=(DAILY|WEEKLY|HOURLY)/.exec(editor.rrule)?.[1] || 'CUSTOM'
                  }
                  onChange={(event) => {
                    setCustomSchedule(event.target.value === 'CUSTOM');
                    if (event.target.value !== 'CUSTOM')
                      setEditor({
                        ...editor,
                        rrule: makeRule(event.target.value, ruleTime(editor.rrule)),
                      });
                  }}
                >
                  <option value="DAILY">Daily</option>
                  <option value="WEEKLY">Weekly</option>
                  <option value="HOURLY">Hourly</option>
                  <option value="CUSTOM">Custom recurrence</option>
                </select>
              </label>
              {!customSchedule && !editor.rrule.includes('FREQ=HOURLY') && (
                <HubField
                  label="Time"
                  type="time"
                  value={ruleTime(editor.rrule)}
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      rrule: makeRule(
                        /FREQ=(DAILY|WEEKLY)/.exec(editor.rrule)?.[1] || 'DAILY',
                        event.target.value,
                        /BYDAY=([A-Z,]+)/.exec(editor.rrule)?.[1],
                      ),
                    })
                  }
                />
              )}
              {!customSchedule && editor.rrule.includes('FREQ=HOURLY') && (
                <HubField
                  label="Minute past the hour"
                  type="number"
                  min={0}
                  max={59}
                  value={/BYMINUTE=(\d+)/.exec(editor.rrule)?.[1] || '0'}
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      rrule: makeRule(
                        'HOURLY',
                        '00:' + String(Number(event.target.value)).padStart(2, '0'),
                      ),
                    })
                  }
                />
              )}
              {!customSchedule && editor.rrule.includes('FREQ=WEEKLY') && (
                <label className="hub-field">
                  <span>Day</span>
                  <select
                    value={/BYDAY=([A-Z,]+)/.exec(editor.rrule)?.[1] || 'MO'}
                    onChange={(event) =>
                      setEditor({
                        ...editor,
                        rrule: makeRule('WEEKLY', ruleTime(editor.rrule), event.target.value),
                      })
                    }
                  >
                    {[
                      ['MO', 'Monday'],
                      ['TU', 'Tuesday'],
                      ['WE', 'Wednesday'],
                      ['TH', 'Thursday'],
                      ['FR', 'Friday'],
                      ['SA', 'Saturday'],
                      ['SU', 'Sunday'],
                    ].map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <details open={customSchedule || undefined}>
                <summary>Advanced schedule</summary>
                <HubField
                  label="Recurrence (RRULE)"
                  value={editor.rrule}
                  onChange={(event) => setEditor({ ...editor, rrule: event.target.value })}
                />
                <HubField
                  label="Missed run grace (minutes)"
                  type="number"
                  min={0}
                  max={1440}
                  value={editor.missed_run_grace_minutes}
                  onChange={(event) =>
                    setEditor({ ...editor, missed_run_grace_minutes: Number(event.target.value) })
                  }
                />
              </details>
              <HubField
                label="Timezone"
                value={editor.timezone}
                onChange={(event) => setEditor({ ...editor, timezone: event.target.value })}
              />
              <label className="hub-field">
                <span>Workspace</span>
                <select
                  value={editor.workspace_mode || 'existing'}
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      workspace_mode: event.target.value as 'existing' | 'new_per_run',
                    })
                  }
                >
                  <option value="existing">Use existing workspace</option>
                  <option value="new_per_run">New worktree for each run</option>
                </select>
              </label>
              {editor.workspace_mode === 'new_per_run' && (
                <HubField
                  label="Base branch"
                  value={editor.base_branch || ''}
                  onChange={(event) => setEditor({ ...editor, base_branch: event.target.value })}
                  placeholder="Default branch"
                />
              )}
              <label className="hub-field hub-toggle-field">
                <span>Enabled</span>
                <input
                  type="checkbox"
                  checked={editor.enabled}
                  onChange={(event) => setEditor({ ...editor, enabled: event.target.checked })}
                />
              </label>
              <label className="hub-field hub-toggle-field">
                <span>Reuse the previous agent session</span>
                <input
                  type="checkbox"
                  checked={!!editor.reuse_session}
                  onChange={(event) =>
                    setEditor({ ...editor, reuse_session: event.target.checked })
                  }
                />
              </label>
              {editor.id && (
                <button
                  type="button"
                  className="hub-button"
                  disabled={busy}
                  onClick={() =>
                    void (async () => {
                      if (await mutate('/api/v1/mobile/automation/' + editor.id + '/run', 'POST'))
                        void load();
                    })()
                  }
                >
                  Run now
                </button>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="hub-catalog-error">
              {error}
            </p>
          )}
          {editor.id && (
            <button
              type="button"
              className="hub-button hub-danger-hover"
              onClick={() => {
                setRemove(editor);
                setEditor(null);
              }}
            >
              <Trash2 size={16} />
              Remove {tab === 'bots' ? 'bot' : 'automation'}
            </button>
          )}
        </HubPortalDialog>
      )}</HubOverlayPresence>
      <HubOverlayPresence>{selectedBot && host && (
        <HubPortalDialog
          title={selectedBot.name}
          description={selectedBot.group || host.name}
          variant="actions"
          layerClassName="hub-bot-chat"
          onClose={() => setSelectedBot(null)}
          onSubmit={(event) => {
            event.preventDefault();
            void newRun();
          }}
          footer={
            <div className="hub-bot-composer">
              {error && <p className="hub-catalog-error" role="alert">{error}</p>}
              <label className="hub-field">
                <span className="hub-visually-hidden">Message</span>
                <textarea aria-label="Message" value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Ask this botâ€¦" rows={2} />
              </label>
              <button type="submit" className="hub-button hub-primary" disabled={busy || !prompt.trim() || !host.online}>Send</button>
            </div>
          }
        >
          <button
            type="button"
            className="hub-button"
            onClick={() => {
              const bot = selectedBot;
              setSelectedBot(null);
              void begin(bot);
            }}
          >
            Edit bot
          </button>
          <div className="hub-bot-conversation">
            {!runs.some((item) => item.bot_id === selectedBot.id) && (
              <div className="hub-bot-chat-empty">
                <Bot size={32} />
                <strong>Start a conversation</strong>
                <span>Send a message to {selectedBot.name}.</span>
              </div>
            )}
            {runs
              .filter((item) => item.bot_id === selectedBot.id)
              .map((run) => (
                <article key={run.id}>
                  <p className="hub-bot-prompt">{run.prompt}</p>
                  <small>
                    {run.status} Â· {when(run.created_at)}
                  </small>
                  {run.error && <p role="alert">{run.error}</p>}
                  {run.terminal_id && (
                    <>
                      <button
                        type="button"
                        className="hub-button"
                        onClick={() =>
                          void data
                            .request<{ output: string }>(
                              host,
                              '/api/v1/mobile/run/' + run.id + '/output',
                            )
                            .then((value) =>
                              setOutput((old) => ({
                                ...old,
                                [run.id]: assistantText(value.output),
                              })),
                            )
                            .catch((failure) => setError(String(failure)))
                        }
                      >
                        Read response
                      </button>
                      <button
                        type="button"
                        className="hub-button"
                        onClick={() =>
                          onOpen(host, {
                            terminalId: run.terminal_id,
                            projectId: selectedBot.project_id,
                            cwd: selectedBot.cwd,
                          })
                        }
                      >
                        Open agent
                      </button>
                    </>
                  )}
                  {output[run.id] && <pre>{output[run.id]}</pre>}
                  {['queued', 'starting', 'running'].includes(run.status) && (
                    <button
                      type="button"
                      className="hub-button"
                      disabled={busy}
                      onClick={() =>
                        void mutate('/api/v1/mobile/run/' + run.id, 'DELETE').then((ok) => {
                          if (ok) void load();
                        })
                      }
                    >
                      Stop run
                    </button>
                  )}
                </article>
              ))}
          </div>
        </HubPortalDialog>
      )}</HubOverlayPresence>
      <HubOverlayPresence>{remove && (
        <HubPortalDialog
          variant="confirm"
          title={`Remove ${remove.name}?`}
          description="This removes the saved definition from this computer. Existing run history is retained."
          busy={busy}
          onClose={() => setRemove(null)}
          onSubmit={(event) => {
            event.preventDefault();
            void (async () => {
              if (
                await mutate(
                  '/api/v1/mobile/' + (tab === 'bots' ? 'bot' : 'automation') + '/' + remove.id,
                  'DELETE',
                )
              ) {
                setRemove(null);
                void load();
              }
            })();
          }}
          footer={
            <>
              <button type="button" className="hub-button" onClick={() => setRemove(null)}>
                Cancel
              </button>
              <button type="submit" className="hub-button hub-destructive" disabled={busy}>
                Remove
              </button>
            </>
          }
        >
          {error && (
            <p role="alert" className="hub-catalog-error">
              {error}
            </p>
          )}
        </HubPortalDialog>
      )}</HubOverlayPresence>
    </section>
  );
}

function UsageSummary({ value, all }: { value?: HubUsage; all: HubUsage[] }) {
  const totals = all.reduce(
    (sum, item) => ({
      total_tokens: sum.total_tokens + (item.summary?.total_tokens || 0),
      estimated_cost_usd: sum.estimated_cost_usd + (item.summary?.estimated_cost_usd || 0),
      sessions: sum.sessions + (item.summary?.sessions || 0),
    }),
    { total_tokens: 0, estimated_cost_usd: 0, sessions: 0 },
  );
  if (!value) return <p className="hub-settings-hint">Select an online computer to load usage.</p>;
  const quotas = [...(value.codex_accounts || []), ...(value.antigravity_accounts || [])];
  if (!quotas.some((item) => item.provider === 'antigravity') && value.antigravity)
    quotas.push(value.antigravity);
  const groups = quotas.reduce<Record<string, HubQuota[]>>((result, item) => {
    (result[item.provider] ||= []).push(item);
    return result;
  }, {});
  return (
    <>
      <div className="hub-section-heading hub-usage-heading"><h2>Your stats</h2></div>
      <div className="hub-usage-totals">
        <div>
          <strong>{(totals.total_tokens || 0).toLocaleString()}</strong>
          <span>Tokens</span>
        </div>
        <div>
          <strong>${(totals.estimated_cost_usd || 0).toFixed(2)}</strong>
          <span>Estimated cost</span>
        </div>
        <div>
          <strong>{totals.sessions || 0}</strong>
          <span>Sessions</span>
        </div>
      </div>
      {Object.entries(groups).map(([provider, accounts]) => (
        <section className="hub-usage-provider" key={provider}>
          <div className="hub-section-heading">
            <h2>{provider === 'codex' ? 'Codex' : provider === 'antigravity' ? 'Antigravity' : provider}</h2>
            <span>{value.updated_at ? 'Updated ' + when(value.updated_at) : ''}</span>
          </div>
          <div className="hub-setting-group">
            {accounts.map((item) => (
              <div key={`${provider}-${item.account_id}`} className="hub-quota-row">
                <div className="hub-quota-head">
                  <span className="hub-quota-icon" aria-hidden="true">
                    {provider === 'codex' ? <OpenAIIcon /> : provider === 'antigravity' ? <AntigravityIcon /> : <Gauge size={16} />}
                  </span>
                  <strong>{item.display_name || 'System default'}</strong>
                </div>
                {([
                  ['Session', item.session_window],
                  ['Weekly', item.weekly_window],
                ] as const).map(([label, window]) => window && (
                  <div className="hub-quota-meter" key={label}>
                    <span className="hub-quota-label">{label}</span>
                    <div className="hub-quota-meter-body">
                      <div className="hub-quota-track-row">
                        <div className="hub-quota-track" role="meter" aria-label={`${label} remaining`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, Math.round(window.remaining_percent)))}>
                          <div className="hub-quota-fill" style={{ width: `${Math.max(0, Math.min(100, window.remaining_percent))}%` }} />
                        </div>
                        <span className="hub-quota-value">{Math.round(window.remaining_percent)}%</span>
                      </div>
                      {window.resets_at && <span className="hub-quota-reset">Resets {new Date(window.resets_at).toLocaleString()}</span>}
                    </div>
                  </div>
                ))}
                {item.error && <p className="hub-quota-error">{item.error}</p>}
              </div>
            ))}
          </div>
        </section>
      ))}
      {quotas.length === 0 && <div className="hub-empty hub-usage-empty"><Gauge size={36} /><h2>No usage yet</h2><p>Add an account in Tako on your computer to see its usage.</p></div>}
    </>
  );
}
function assistantText(output: string) {
  const lines = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split('\n');
  const text: string[] = [];
  for (const line of lines) {
    try {
      const value = JSON.parse(line);
      if (value.item?.type === 'agent_message') text.push(value.item.text);
      else if (value.response) text.push(String(value.response));
    } catch {}
  }
  return text.length ? text.join('\n\n') : lines.join('\n');
}
function ruleTime(rule: string) {
  return (
    String(Number(/BYHOUR=(\d+)/.exec(rule)?.[1] || 9)).padStart(2, '0') +
    ':' +
    String(Number(/BYMINUTE=(\d+)/.exec(rule)?.[1] || 0)).padStart(2, '0')
  );
}
function makeRule(frequency: string, time: string, day = 'MO') {
  const [hour, minute] = time.split(':').map(Number);
  return `FREQ=${frequency};${frequency === 'HOURLY' ? '' : `BYHOUR=${hour};`}BYMINUTE=${minute};BYSECOND=0${frequency === 'WEEKLY' ? ';BYDAY=' + day : ''}`;
}
