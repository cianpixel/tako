import { RetainedOverlay } from './overlays/RadixOverlays';
import React, { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Columns3, List, Plus, Search, Trash2, Play, X } from 'lucide-react';
import { api, type Project, type WorkspaceTask } from '../api/client';
import { WorkspaceDialog } from './WorkspaceDialog';
import { showConfirm } from './AppDialog';

const statuses: WorkspaceTask['status'][] = ['todo', 'in-progress', 'review', 'done'];
const labels = { todo: 'Todo', 'in-progress': 'In progress', review: 'In review', done: 'Done' };
const emptyTask = (): WorkspaceTask => ({ id: '', title: '', description: '', status: 'todo', priority: 'normal', revision: 0, created_at: 0, updated_at: 0 });

export function TasksPage({ scope, projects, onStart, onClose }: { scope: string; projects: Project[]; onStart: (task: WorkspaceTask) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ['workspace-tasks', scope];
  const tasks = useQuery({ queryKey: key, queryFn: api.listTasks, refetchInterval: 15000 });
  const [search, setSearch] = useState('');
  const [project, setProject] = useState('');
  const [view, setView] = useState<'list' | 'board'>(() => localStorage.getItem('tako_tasks_view') === 'board' ? 'board' : 'list');
  const [editor, setEditor] = useState<WorkspaceTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const initial = useRef<HTMLInputElement>(null);
  const items = useMemo(() => (tasks.data?.items || []).filter((task) => (!project || task.project_id === project) && `${task.title} ${task.description}`.toLowerCase().includes(search.toLowerCase())), [tasks.data, search, project]);
  const save = async (task: WorkspaceTask, close = false) => {
    setBusy(true); setError('');
    try { await api.saveTask(task); await qc.invalidateQueries({ queryKey: key }); if (close) setEditor(null); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const remove = async (task: WorkspaceTask) => {
    if (!await showConfirm({ title: `Delete ${task.title}?`, description: 'This removes the task. Agent sessions and workspace files are kept.', confirmLabel: 'Delete task', danger: true })) return;
    setBusy(true); setError('');
    try { await api.deleteTask(task); setEditor(null); await qc.invalidateQueries({ queryKey: key }); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const row = (task: WorkspaceTask, board = false) => <article key={task.id} draggable={!busy} onDragStart={(e) => e.dataTransfer.setData('application/x-tako-task', task.id)} className={board ? 'task-board-card' : 'task-list-row'}>
    <button type="button" aria-label={`Mark ${task.title} ${task.status === 'done' ? 'todo' : 'done'}`} disabled={busy} onClick={() => void save({ ...task, status: task.status === 'done' ? 'todo' : 'done' })} className={`rail-icon-button ${task.status === 'done' ? 'text-emerald-400' : ''}`}><CheckCircle2 size={15} /></button>
    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setEditor(task); setError(''); }}><span className="block truncate font-medium">{task.title}</span><span className="block truncate text-xs text-[#acacac]">{projects.find((p) => p.id === task.project_id)?.name || task.cwd || 'No project'}{board ? ` · ${task.priority}` : ''}</span></button>
    {!board && <><span className="task-status">{labels[task.status]}</span><span className="w-16 text-xs text-[#acacac]">{task.priority}</span></>}
    <button type="button" className="rail-icon-button" aria-label={`Start ${task.title}`} title="Start with agent" onClick={() => onStart(task)}><Play size={14} /></button>
  </article>;
  return <section className="rail-page" aria-label="Tasks">
    <header className="rail-page-header"><h1>Tasks</h1><div className="flex-1" /><button className="rail-button" onClick={() => { setEditor(emptyTask()); setError(''); }}><Plus size={14} />New task</button><button className="rail-icon-button" aria-label="Close Tasks" onClick={onClose}><X size={16} /></button></header>
    <div className="rail-page-toolbar"><label className="rail-search"><Search size={14} /><input aria-label="Search tasks" placeholder="Search tasks…" value={search} onChange={(e) => setSearch(e.target.value)} /></label><select className="rail-select" aria-label="Filter tasks by project" value={project} onChange={(e) => setProject(e.target.value)}><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><div className="flex-1" />{(['list', 'board'] as const).map((mode) => <button key={mode} className="rail-icon-button" aria-label={`${mode} view`} aria-pressed={view === mode} onClick={() => { setView(mode); localStorage.setItem('tako_tasks_view', mode); }}>{mode === 'list' ? <List size={16} /> : <Columns3 size={16} />}</button>)}</div>
    {error && !editor && <p role="alert" className="rail-error">{error}</p>}
    {tasks.isError ? <div className="rail-empty"><p role="alert">{tasks.error.message}</p><button className="rail-button" onClick={() => void tasks.refetch()}>Try again</button></div> : tasks.isPending ? <p role="status" className="rail-empty">Loading tasks…</p> : view === 'board' ? <div className="task-board">{statuses.map((status) => <section key={status} className="task-lane" onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-tako-task')) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); const task = items.find((t) => t.id === e.dataTransfer.getData('application/x-tako-task')); if (task && task.status !== status && !busy) void save({ ...task, status }); }}><h2>{labels[status]}<span>{items.filter((t) => t.status === status).length}</span></h2>{items.filter((t) => t.status === status).map((task) => row(task, true))}<button className="rail-button justify-start" onClick={() => setEditor({ ...emptyTask(), status })}><Plus size={13} />Add task</button></section>)}</div> : <div className="rail-page-list">{items.length ? items.map((task) => row(task)) : <div className="rail-empty"><p>{search || project ? 'No tasks match these filters.' : 'No tasks yet.'}</p><button className="rail-button" onClick={() => search || project ? (setSearch(''), setProject('')) : setEditor(emptyTask())}>{search || project ? 'Clear filters' : 'Create task'}</button></div>}</div>}
    <RetainedOverlay>{editor && <WorkspaceDialog title={editor.id ? 'Edit task' : 'New task'} closeLabel="Close task editor" busy={busy} onClose={() => setEditor(null)} initialFocus={initial}>
      <form className="rail-editor" onSubmit={(e) => { e.preventDefault(); void save(editor, true); }}>
        <fieldset disabled={busy} className="space-y-4"><label>Title<input ref={initial} required maxLength={500} value={editor.title} onChange={(e) => setEditor({ ...editor, title: e.target.value })} /></label><label>Description<textarea rows={5} maxLength={64000} value={editor.description} onChange={(e) => setEditor({ ...editor, description: e.target.value })} /></label><div className="grid grid-cols-2 gap-3"><label>Status<select aria-label="Status" value={editor.status} onChange={(e) => setEditor({ ...editor, status: e.target.value as WorkspaceTask['status'] })}>{statuses.map((s) => <option key={s} value={s}>{labels[s]}</option>)}</select></label><label>Priority<select aria-label="Priority" value={editor.priority} onChange={(e) => setEditor({ ...editor, priority: e.target.value as WorkspaceTask['priority'] })}>{['low', 'normal', 'high', 'urgent'].map((s) => <option key={s}>{s}</option>)}</select></label></div><label>Project<select aria-label="Project" value={editor.project_id || ''} onChange={(e) => setEditor({ ...editor, project_id: e.target.value, cwd: projects.find((p) => p.id === e.target.value)?.display_path || '' })}><option value="">No project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>{!editor.project_id && <label>Working folder<input value={editor.cwd || ''} onChange={(e) => setEditor({ ...editor, cwd: e.target.value })} /></label>}</fieldset>
        {error && <p role="alert" className="rail-error">{error}</p>}<footer>{editor.id && <button type="button" disabled={busy} className="rail-button text-[#ff6568]" onClick={() => void remove(editor)}><Trash2 size={14} />Delete</button>}<span className="flex-1" /><button type="button" className="rail-button" disabled={busy} onClick={() => setEditor(null)}>Cancel</button><button className="rail-button rail-primary" disabled={busy}>{busy ? 'Saving…' : 'Save task'}</button></footer>
      </form>
    </WorkspaceDialog>}</RetainedOverlay>
  </section>;
}
