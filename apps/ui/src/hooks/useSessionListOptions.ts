import { useDocumentVisible } from './useDocumentVisible';
import { sessionListOptions, type SessionListParams } from '../utils/sessionQueries';
export function useSessionListOptions(params: SessionListParams = {}, enabled = true) {
  const visible = useDocumentVisible();
  return { ...sessionListOptions(params), enabled: enabled && visible };
}
