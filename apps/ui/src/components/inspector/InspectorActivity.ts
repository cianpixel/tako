import { createContext, useContext } from 'react';

// Standalone panels stay interactive by default. Retained inspector tabs use
// this to suspend focus handlers, watcher renewals and polling while hidden.
export const InspectorActivityContext = createContext(true);
export function useInspectorActive() {
  return useContext(InspectorActivityContext);
}
