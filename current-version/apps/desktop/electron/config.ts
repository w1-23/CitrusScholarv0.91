import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { configuredStorage, defaultStorage } from "./storage-location.js";
import path from "node:path";

export interface AppSettings {
  gatewayUrl: string;
  sessionId: string;
  theme: "current" | "ivory" | "dark";
  fontSize: number;
  autoWeb: boolean;
  onboardingComplete: boolean;
  uiLanguage?: "zh-CN"|"en";
  condaPath: string;
  autoKnowledge: boolean;
  language: "zh-CN" | "zh-TW" | "en";
  answerLength: "concise" | "standard" | "detailed";
  outputFormat: "markdown" | "plain" | "html";
  citationStyle: "numeric" | "footnote";
  candidateCollection: boolean;
  prefsVersion?: number;
}

const DEFAULTS: AppSettings = {
  gatewayUrl: process.env.CITRUS_GATEWAY || "http://211.69.141.120:8083",
  sessionId: "",
  theme: "current",
  fontSize: 15,
  autoWeb: true,
  onboardingComplete: false,
  condaPath: "",
  autoKnowledge: true,
  language: "zh-CN",
  answerLength: "standard",
  outputFormat: "markdown",
  citationStyle: "numeric",
  candidateCollection: true,
  prefsVersion: 2,
};

export class Paths {
  readonly data: string;
  readonly sessions: string;
  readonly library: string;
  readonly attachments: string;
  readonly artifacts: string;
  readonly workspace: string;
  readonly skills: string;
  readonly logs: string;
  readonly piAgent: string;

  constructor() {
    this.data = configuredStorage() ?? defaultStorage();
    this.sessions = path.join(this.data, "sessions");
    this.library = path.join(this.data, "library");
    this.attachments = path.join(this.library, "attachments");
    this.artifacts = path.join(this.library, "artifacts");
    this.workspace = path.join(this.data, "workspace");
    this.skills = path.join(this.data, "skills");
    this.logs = path.join(this.data, "logs");
    this.piAgent = path.join(this.data, "pi");
    for (const dir of [this.data, this.sessions, this.attachments, this.artifacts, this.workspace, this.skills, this.logs, this.piAgent]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    process.env.PI_CODING_AGENT_DIR = this.piAgent;
  }

  get electronUserData(): string {
    return path.join(this.data, "electron");
  }

  sessionDir(id: string): string {
    const dir = path.join(this.workspace, id);
    for (const sub of ["inputs", "scratch", "outputs"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    return dir;
  }

  get settingsFile(): string {
    return path.join(this.data, "settings.json");
  }

  get conversationsFile(): string {
    return path.join(this.data, "conversations.json");
  }
}

export class SettingsStore {
  constructor(private readonly file: string) {}

  read(): AppSettings {
    let value: AppSettings;
    let raw: Partial<AppSettings> & { prefsVersion?: number } = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      value = { ...DEFAULTS, ...raw };
    } catch {
      value = { ...DEFAULTS };
    }
    // 旧版本默认关闭自动联网；升级到 v2 时一次性打开，尊重用户之后的手动修改。
    if ((raw.prefsVersion ?? 1) < 2) {
      value.autoWeb = true;
      value.prefsVersion = 2;
      this.persist(value);
    }
    if (value.uiLanguage !== "zh-CN" && value.uiLanguage !== "en") delete value.uiLanguage;
    if (value.theme !== "dark" && value.theme !== "ivory") value.theme = "current";
    delete (value as AppSettings & { tier?: unknown }).tier;
    if (!value.sessionId) {
      value.sessionId = `citrus-${randomUUID()}`;
      this.persist(value);
    }
    return value;
  }

  private persist(value: AppSettings): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(value, null, 2), { mode: 0o600 });
  }

  write(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.read(), ...patch };
    if (next.uiLanguage !== "zh-CN" && next.uiLanguage !== "en") delete next.uiLanguage;
    if (next.theme !== "dark" && next.theme !== "ivory") next.theme = "current";
    delete (next as AppSettings & { tier?: unknown }).tier;
    this.persist(next);
    return next;
  }
}
