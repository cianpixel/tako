// Share imports between speculative warming and React.lazy. A failed warm-up
// must not poison a later explicit attempt to open the tab.
export function cachedModule<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () =>
    (pending ??= load().catch((error) => {
      pending = undefined;
      throw error;
    }));
}

// Start one module per idle turn, wait for its import to settle, then yield
// again. Imports never mount components, so their queries/effects stay dormant.
let importRunning = false;
const waiting = new Set<() => void>();
export function scheduleIdlePrewarm(loaders: ReadonlyArray<() => Promise<unknown>>): () => void {
  let stopped = false;
  let running = false;
  let next = 0;
  let scheduled: number | undefined;
  let usesIdle = false;
  const cancelScheduled = () => {
    if (scheduled === undefined) return;
    if (usesIdle) window.cancelIdleCallback(scheduled);
    else window.clearTimeout(scheduled);
    scheduled = undefined;
  };
  const schedule = () => {
    if (stopped || running || document.hidden || scheduled !== undefined || next >= loaders.length)
      return;
    if (importRunning) {
      waiting.add(schedule);
      return;
    }
    waiting.delete(schedule);
    usesIdle = typeof window.requestIdleCallback === 'function';
    scheduled = usesIdle ? window.requestIdleCallback(run) : window.setTimeout(() => run(), 200);
  };
  const run = (deadline?: IdleDeadline) => {
    scheduled = undefined;
    if (stopped || document.hidden) return;
    if (importRunning) {
      waiting.add(schedule);
      return;
    }
    if (deadline && deadline.timeRemaining() < 5) {
      schedule();
      return;
    }
    running = true;
    importRunning = true;
    Promise.resolve()
      .then(loaders[next++])
      .catch(() => {
        // Speculation is optional; opening a tab can retry through cachedModule.
      })
      .finally(() => {
        running = false;
        importRunning = false;
        const queued = [...waiting];
        waiting.clear();
        queued.forEach((resume) => resume());
        schedule();
      });
  };
  const onVisibility = () => {
    if (document.hidden) cancelScheduled();
    else schedule();
  };
  document.addEventListener('visibilitychange', onVisibility);
  schedule();
  return () => {
    stopped = true;
    waiting.delete(schedule);
    cancelScheduled();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
