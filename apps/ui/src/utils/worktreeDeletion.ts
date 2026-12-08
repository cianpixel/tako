export const SKIP_CLEAN_DELETE_KEY = 'tako_skip_clean_wt_delete_confirm_v1';
export function shouldSkipCleanWorktreeDeleteConfirm(): boolean {
  try {
    return localStorage.getItem(SKIP_CLEAN_DELETE_KEY) === '1';
  } catch {
    return false;
  }
}
