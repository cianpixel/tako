import type { QueryClient } from '@tanstack/react-query';
import type { Project } from '../api/client';
import { pushSyncedPref } from './syncedPrefs';

/** Make newly added projects available to selection and put them ahead of the saved order. */
export function registerAddedProjects(qc: QueryClient, added: Project[]): void {
  if (!added.length) return;
  const ids = added.map((project) => project.id);
  const addedIds = new Set(ids);
  const current = qc.getQueryData<{ items: Project[] }>(['projects']);
  let savedOrder: string[] = [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('tako_project_order_v1') || '[]');
    if (Array.isArray(parsed)) savedOrder = parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    // Fall back to the current project order.
  }
  const order = [...new Set([...ids, ...savedOrder, ...(current?.items ?? []).map((project) => project.id)])];
  try {
    localStorage.setItem('tako_project_order_v1', JSON.stringify(order));
  } catch {
    // Selection still works when storage is unavailable.
  }
  pushSyncedPref('project_order', order);
  window.dispatchEvent(new CustomEvent('tako:project-order-updated', { detail: { added: true } }));
  qc.setQueryData<{ items: Project[] }>(['projects'], (previous) => ({
    items: [...added, ...(previous?.items ?? []).filter((project) => !addedIds.has(project.id))],
  }));
}
