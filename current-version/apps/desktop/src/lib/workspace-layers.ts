import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

export function useWorkspaceLayers(root: RefObject<HTMLDivElement | null>, modal: boolean, dismiss: () => boolean) {
  const action = useRef(dismiss);
  useLayoutEffect(() => { action.current = dismiss; });
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
      if (action.current()) event.preventDefault();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  useLayoutEffect(() => {
    if (!modal) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const region = root.current;
    if (region) region.inert = true;
    const focus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(dialog=>dialog.getClientRects().length);
      const dialog = dialogs.at(-1);
      if (!dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]')).filter(node=>node.tabIndex>=0 && !node.matches(':disabled') && node.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (!first || !last) return;
      const current = document.activeElement;
      if (!dialog.contains(current) || current === (event.shiftKey ? first : last)) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    };
    const frame = requestAnimationFrame(() => {
      const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(item=>item.getClientRects().length).at(-1);
      if (dialog && !dialog.contains(document.activeElement)) dialog.querySelector<HTMLElement>('button:not(:disabled), [href], [tabindex="0"]')?.focus();
    });
    window.addEventListener('keydown',focus);
    return () => { cancelAnimationFrame(frame); if (region) region.inert = false; window.removeEventListener('keydown',focus); if (previous?.isConnected) previous.focus(); };
  },[root,modal]);
}
