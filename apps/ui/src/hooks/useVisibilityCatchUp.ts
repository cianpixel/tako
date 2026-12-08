import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDocumentVisible } from './useDocumentVisible';
export function useVisibilityCatchUp() {
  const visible = useDocumentVisible();
  const previous = useRef(visible);
  const qc = useQueryClient();
  useEffect(() => {
    const resumed = visible && !previous.current;
    previous.current = visible;
    if (resumed) void qc.refetchQueries({ type: 'active', stale: true }, { cancelRefetch: false });
  }, [visible, qc]);
}
