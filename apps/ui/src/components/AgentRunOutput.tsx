import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { MarkdownPreviewSurface } from './editor/MarkdownPreviewSurface';

export function agentResponseText(raw: string): string {
  const lines = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split('\n');
  const messages: string[] = [];
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      if (item.item?.type === 'agent_message' && typeof item.item.text === 'string') messages.push(item.item.text);
      else if (typeof item.response === 'string') messages.push(item.response);
      else if (item.type === 'message' && item.role === 'assistant' && typeof item.content === 'string') messages.push(item.content);
    } catch { /* Shell output is not always JSONL. */ }
  }
  return messages.length ? messages.join('\n\n') : lines.join('\n');
}

export function AgentRunOutput({ id, scope, running = false }: { id: string; scope: string; running?: boolean }) {
  const output = useQuery({ queryKey: ['agent-run-output', scope, id], queryFn: () => api.botRunOutput(id), refetchInterval: running ? 2000 : false, retry: false, staleTime: running ? 0 : Infinity });
  if (output.isPending) return <p role="status" className="text-xs text-[#acacac]">Loading response…</p>;
  if (output.isError) return <p role="alert" className="text-xs text-[#acacac]">{output.error.message}</p>;
  return <div className="agent-response"><MarkdownPreviewSurface compact content={agentResponseText(output.data.output) || (running ? 'Working…' : 'No text output.')} /></div>;
}
