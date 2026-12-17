import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Blocks, BookOpen, Files, RefreshCw, Search, X } from 'lucide-react';
import { api, type RailCatalogItem } from '../api/client';

export function RailCatalogPage({
  kind,
  cwd,
  scope,
  onClose,
  onOpenFile,
}: {
  kind: 'artifacts' | 'skills' | 'plugins';
  cwd: string;
  scope: string;
  onClose: () => void;
  onOpenFile: (cwd: string, path: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const catalog = useQuery({
    queryKey: ['rail-catalog', scope, kind, kind === 'artifacts' ? cwd : 'host'],
    queryFn: async () => {
      if (kind !== 'artifacts') return api.railCatalog(kind);
      const result = await api.workspaceFindFiles(cwd, '.', { limit: 5000, showDotfiles: false });
      const items: RailCatalogItem[] = result.items
        .filter((file) =>
          /\.(?:png|jpe?g|webp|gif|svg|pdf|html?|md|csv|txt|pptx?|xlsx?|docx?)$/i.test(file.path)
        )
        .map((file) => ({
          id: file.path,
          name: file.name,
          path: file.path,
          description: file.dir,
          content: '',
        }));
      return { items, truncated: result.total > result.items.length };
    },
    enabled: kind !== 'artifacts' || !!cwd,
    staleTime: 30000,
  });
  const title = kind === 'artifacts' ? 'Artifacts' : kind === 'skills' ? 'Skills' : 'Plugins';
  const Icon = kind === 'artifacts' ? Files : kind === 'skills' ? BookOpen : Blocks;
  const items = (catalog.data?.items || []).filter((item) =>
    `${item.name} ${item.description} ${item.path}`.toLowerCase().includes(search.toLowerCase())
  );
  const detail = catalog.data?.items.find((item) => item.id === selected);
  return (
    <section className="rail-page">
      <header className="rail-page-header">
        <Icon size={19} />
        <h1>{title}</h1>
        <span className="flex-1" />
        <button className="rail-icon-button" aria-label={`Close ${title}`} onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <div className="rail-page-toolbar">
        <Search size={15} />
        <input
          aria-label={`Search ${title}`}
          placeholder={`Search ${title.toLowerCase()}`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="min-w-0 flex-1 bg-transparent outline-none"
        />
        <button
          className="rail-icon-button"
          aria-label={`Refresh ${title}`}
          onClick={() => void catalog.refetch()}
          disabled={catalog.isFetching}
        >
          <RefreshCw size={14} className={catalog.isFetching ? 'animate-spin' : ''} />
        </button>
      </div>
      {catalog.error && (
        <div role="alert" className="p-4 text-red-400">
          {String(catalog.error)}{' '}
          <button className="underline" onClick={() => void catalog.refetch()}>
            Retry
          </button>
        </div>
      )}
      {kind === 'artifacts' && !cwd ? (
        <p className="p-8 text-center text-[#acacac]">
          Choose a workspace to browse its artifacts.
        </p>
      ) : catalog.isPending ? (
        <p role="status" className="p-8 text-center text-[#acacac]">
          Loading {title.toLowerCase()}...
        </p>
      ) : !items.length && !catalog.error ? (
        <div className="p-8 text-center text-[#acacac]">
          <Icon size={24} className="mx-auto mb-3" />
          {search
            ? `No matching ${title.toLowerCase()}.`
            : kind === 'artifacts'
              ? 'No artifacts in this workspace.'
              : `No local ${title.toLowerCase()} found.`}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-y-auto p-3" role="list" aria-label={title}>
            {items.map((item) => (
              <div key={item.id} role="listitem">
                <button
                  onClick={() =>
                    kind === 'artifacts' ? onOpenFile(cwd, item.path) : setSelected(item.id)
                  }
                  aria-pressed={detail?.id === item.id}
                  className={`flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left hover:bg-white/5 ${detail?.id === item.id ? 'bg-white/10' : ''}`}
                >
                  <Icon size={17} className="mt-0.5 shrink-0 text-[#acacac]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {item.name}
                      {item.version && (
                        <span className="ml-2 text-xs text-[#acacac]">{item.version}</span>
                      )}
                    </span>
                    <span className="line-clamp-2 text-xs text-[#acacac]">
                      {item.description || item.path}
                    </span>
                  </span>
                </button>
              </div>
            ))}
          </div>
          {detail && (
            <aside
              aria-label={`${title} details`}
              className="flex w-1/2 min-w-0 flex-col border-l border-white/10"
            >
              <div className="flex items-center gap-2 p-4">
                <h2 className="min-w-0 flex-1 truncate font-semibold">{detail.name}</h2>
                <button
                  className="rail-icon-button"
                  aria-label="Close details"
                  onClick={() => setSelected(null)}
                >
                  <X size={14} />
                </button>
              </div>
              <div className="min-h-0 overflow-auto px-4 pb-4">
                <p className="mb-3 text-xs text-[#acacac]">{detail.description}</p>
                <p className="mb-4 break-all text-[11px] text-[#acacac]">{detail.path}</p>
                {detail.content && (
                  <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">
                    {detail.content}
                  </pre>
                )}
                {detail.content_truncated && (
                  <p className="mt-3 text-xs text-[#acacac]">Preview limited to 32 KB.</p>
                )}
              </div>
            </aside>
          )}
        </div>
      )}
      {catalog.data?.truncated && (
        <p className="border-t border-white/10 px-4 py-2 text-xs text-[#acacac]">
          Showing a limited catalog. More items exist on this host.
        </p>
      )}
    </section>
  );
}
