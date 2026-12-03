export interface User {
  user_id: string;
  username: string;
  display_name: string;
  role: string;
  status: string;
}

export interface Quota {
  day: string;
  used_tokens: number;
  daily_limit: number;
  remaining_tokens: number | null;
}

export interface Conversation {
  projectId?: string;
  id: string;
  title: string;
  sessionFile: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
}

export interface Citation {
  n?: number;
  citation_id: string;
  source_id: string;
  chunk_id: string;
  title: string;
  section: string;
  doi: string;
  year: number | null;
  text: string;
  score: number;
}

export interface LibraryFile {
  artifactRole?: "delivery" | "process";
  artifactLabel?: string;
  artifactTurnId?: string;
  id: string;
  kind: "attachment" | "artifact";
  name: string;
  path: string;
  bytes: number;
  added_at: number;
  sha256: string;
}

export interface AppSettings {
  gatewayUrl: string;
  theme: "current" | "ivory" | "dark";
  fontSize: number;
  autoWeb: boolean;
  onboardingComplete: boolean;
  uiLanguage?: "zh-CN"|"en";
  autoKnowledge: boolean;
  language: "zh-CN" | "zh-TW" | "en";
  answerLength: "concise" | "standard" | "detailed";
  outputFormat: "markdown" | "plain" | "html";
  citationStyle: "numeric" | "footnote";
  candidateCollection: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  thinking?: string;
  tools: Array<{ name: string; status: "running" | "done" | "failed"; at: number }>;
  citations: Citation[];
  streaming?: boolean;
  error?: string;
}

export type KernelEvent = {
  conversationId: string;
  type: "delta" | "thinking" | "tool_start" | "tool_end" | "status" | "done" | "error" | "usage" | "compaction";
  text?: string;
  tool?: string;
  detail?: any;
};

export interface Result<T> {
  ok: boolean;
  data?: T;
  status?: number;
  error?: { code: string; message: string; detail?: Record<string, unknown> };
}
