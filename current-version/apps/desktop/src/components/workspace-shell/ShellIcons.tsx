import type { ReactNode } from "react";

function Outline({ children, size = 19 }: { children: ReactNode; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}

export const CitrusMark = () => <Outline size={25}><path d="M20 11a8 8 0 1 1-8-8h1m6 2c-3.8-.9-6.9 1.1-7 5 3.8.3 6.9-1.7 7-5ZM9 12l3 5 4-3" /></Outline>;
export const HistoryIcon = () => <Outline><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M10 5v14M6.5 9h.5m-.5 3h.5m-.5 3h.5" /></Outline>;
export const ContextIcon = () => <Outline><circle cx="12" cy="12" r="8" /><path d="M12 4v8h8" /></Outline>;
export const Chevron = () => <Outline size={14}><path d="m9 6 6 6-6 6" /></Outline>;
export const ArrowDown = () => <Outline size={17}><path d="M12 4v13m-5-5 5 5 5-5m-11 8h12" /></Outline>;
export const ArrowUp = () => <Outline size={15}><path d="M12 20V5m-4 4 4-4 4 4" /></Outline>;
