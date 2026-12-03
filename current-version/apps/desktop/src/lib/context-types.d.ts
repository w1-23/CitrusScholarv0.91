export type ContextKind = 'system' | 'tool' | 'skills' | 'memory' | 'file' | 'result' | 'conversation' | 'unknown';
export type ContextLabel = 'prompt' | 'tool' | 'skills' | 'memory' | 'image' | 'result' | 'user' | 'assistant' | 'other';
export type ContextItem = { id: string; kind: ContextKind; label: ContextLabel; tokens: number; round?: number; tool?: string; count?: number };
export type ContextBreakdown = {
  /** Estimates for the input captured before the most recent request, not billed tokens. */
  observedAt: number;
  items: ContextItem[];
  includesTools: boolean;
};
export type RequestPage<T> = { requests: T[]; requestCount: number; nextBefore: number | null };
