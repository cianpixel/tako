const locks = new WeakMap<HTMLElement, { count: number; previous: boolean; aria: string | null }>();
/** Nested sheets share background locks; closing one cannot unlock another. */
export function lockHubBackground() {
  const releases = Array.from(
    document.querySelectorAll<HTMLElement>('.hub-workspace, .hub-home-tabs'),
  ).map((element) => {
    const lock = locks.get(element) || {
      count: 0,
      previous: element.inert,
      aria: element.getAttribute('aria-hidden'),
    };
    lock.count++;
    locks.set(element, lock);
    element.inert = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--lock.count === 0) {
        element.inert = lock.previous;
        locks.delete(element);
      }
    };
  });
  return () => releases.forEach((release) => release());
}
