import React, { lazy, Suspense, useState } from 'react';
import type { TerminalView } from './TerminalView';
import { loadTerminalView } from '../utils/uiCodeLoaders';
const Renderer = lazy(loadTerminalView);

// Preserve a visited renderer's buffer/socket when hidden. Unvisited tabs cost
// no renderer, WebGL context, replay or controller claim at startup.
export function DeferredTerminalView(props: React.ComponentProps<typeof TerminalView>) {
  const [visited, setVisited] = useState(false);
  if (props.active && !visited) setVisited(true);
  if (!props.active && !visited) return null;
  return (
    <Suspense
      fallback={
        <div role="status" className="m-auto text-xs text-[#acacac]">
          Loading terminal...
        </div>
      }
    >
      <Renderer {...props} />
    </Suspense>
  );
}
