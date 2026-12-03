/** Reveal native themed scrollbar thumbs without changing how the browser scrolls. */
export function installScrollbarActivity(document: Document, idleMs = 850): () => void {
  const window = document.defaultView;
  if (!window) return () => {};
  const timers = new Map<HTMLElement, number>();
  const mark = (element: HTMLElement) => {
    if (!timers.has(element)) element.dataset.scrollActive = 'true';
    else window.clearTimeout(timers.get(element));
    timers.set(element, window.setTimeout(() => {
      delete element.dataset.scrollActive;
      timers.delete(element);
    }, idleMs));
  };
  const onScroll = ({ target }: Event) => {
    const element = target === document ? document.scrollingElement : target;
    if (element instanceof window.HTMLElement) mark(element);
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => {
    document.removeEventListener('scroll', onScroll, true);
    for (const [element, timer] of timers) {
      window.clearTimeout(timer);
      delete element.dataset.scrollActive;
    }
    timers.clear();
  };
}
