import fs from "node:fs";
import path from "node:path";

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

export interface GatewayError {
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly payload: GatewayError) {
    super(payload.message);
  }
}

/** Encrypts the session token at rest. Electron supplies safeStorage in the app. */
export interface SecretBox {
  available(): boolean;
  seal(text: string): Buffer;
  open(payload: Buffer): string;
}

export const plainSecretBox: SecretBox = {
  available: () => false,
  seal: (text) => Buffer.from(text, "utf8"),
  open: (payload) => payload.toString("utf8"),
};

/** Authenticated client for the CitrusScholar gateway. */
export class GatewayClient {
  private token = "";
  private readonly tokenFile: string;

  constructor(
    private readonly dataDir: string,
    private baseUrl: string,
    private readonly box: SecretBox = plainSecretBox,
  ) {
    this.tokenFile = path.join(dataDir, "session.bin");
    this.loadToken();
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/$/, "");
  }

  get base(): string {
    return this.baseUrl;
  }

  get jwt(): string {
    return this.token;
  }

  private loadToken(): void {
    try {
      const raw = fs.readFileSync(this.tokenFile);
      const decoded = this.box.available() ? this.box.open(raw) : raw.toString("utf8");
      const cleaned = decoded.replace(/[^A-Za-z0-9._~+/=-]/g, "");
      this.token = cleaned.length === decoded.length ? cleaned : "";
    } catch {
      this.token = "";
    }
  }

  private saveToken(token: string): void {
    this.token = token;
    try {
      const payload = this.box.available() ? this.box.seal(token) : Buffer.from(token, "utf8");
      fs.writeFileSync(this.tokenFile, payload, { mode: 0o600 });
    } catch {
      /* keep the in-memory token if the OS keyring is unavailable */
    }
  }

  clearToken(): void {
    this.token = "";
    try {
      fs.rmSync(this.tokenFile, { force: true });
    } catch {
      /* ignore */
    }
  }

  async request<T>(method: string, route: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token && /^[A-Za-z0-9._~+/=-]+$/.test(this.token)) headers.Authorization = `Bearer ${this.token}`;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${route}`, {
        method,
        headers,
        signal,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiFailure(0, { code: "network", message: `无法连接服务器 ${this.baseUrl}` });
    }
    const text = await response.text();
    let payload: any = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = { error: { code: "bad_response", message: text.slice(0, 200) } };
    }
    if (!response.ok) {
      const error = payload?.error ?? { code: "http_error", message: `请求失败 (${response.status})` };
      throw new ApiFailure(response.status, error);
    }
    return payload as T;
  }

  async login(username: string, password: string): Promise<{ user: User; expires_at: number }> {
    const out = await this.request<{ token: string; user: User; expires_at: number }>("POST", "/account/v1/login", {
      username,
      password,
    });
    this.saveToken(out.token);
    return { user: out.user, expires_at: out.expires_at };
  }

  async register(username: string, password: string, invite: string): Promise<{ user: User }> {
    const out = await this.request<{ token: string; user: User }>("POST", "/account/v1/register", {
      username,
      password,
      invite,
    });
    this.saveToken(out.token);
    return { user: out.user };
  }

  async me(): Promise<{ user: User; quota: Quota }> {
    return this.request("GET", "/account/v1/me");
  }
}
