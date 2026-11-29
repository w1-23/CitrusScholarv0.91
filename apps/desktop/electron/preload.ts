/// <reference lib="dom" />
import { contextBridge, ipcRenderer, webUtils } from "electron";

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

// Keep native File objects and their paths in the isolated preload world.
function onFileDrop(handler: (importFiles: () => Promise<unknown>) => void) {
  const isConversation = (event: DragEvent) => event.target instanceof Element && Boolean(event.target.closest(".conversation-view"));
  const dragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = isConversation(event) ? "copy" : "none";
  };
  const drop = (event: DragEvent) => {
    const transfer = event.dataTransfer;
    if (!transfer || (!transfer.files.length && !transfer.types.includes("Files"))) return;
    event.preventDefault();
    if (!isConversation(event) || !event.isTrusted) return;
    const tooMany = transfer.files.length > 32;
    const paths = tooMany ? [] : Array.from(transfer.files, file => webUtils.getPathForFile(file)).filter(Boolean);
    handler(async () => {
      if (tooMany) throw new Error("一次最多添加 32 个文件");
      if (!paths.length) throw new Error("无法读取拖入的本地文件，请使用添加附件按钮。");
      return invoke("library:drop", paths);
    });
  };
  window.addEventListener("dragover", dragOver, true);
  window.addEventListener("drop", drop, true);
  return () => {
    window.removeEventListener("dragover", dragOver, true);
    window.removeEventListener("drop", drop, true);
  };
}

contextBridge.exposeInMainWorld("citrus", {
  window: {
    zoom: (action: "in" | "out" | "reset") => invoke("window:zoom", action),
    edit: async (action: "cut" | "copy" | "paste" | "selectAll") => {
      if (!navigator.userActivation.isActive) throw new Error("请通过编辑菜单执行此操作。");
      return invoke("window:edit", action);
    },
  },
  auth: {
    login: (username: string, password: string) => invoke("auth:login", username, password),
    register: (username: string, password: string, invite: string) => invoke("auth:register", username, password, invite),
    me: () => invoke("auth:me"),
    logout: () => invoke("auth:logout"),
  },
  chat: {
    list: () => invoke("chat:list"),
    create: () => invoke("chat:create"),
    open: (id: string) => invoke("chat:open", id),
    history: (id: string) => invoke("chat:history", id),
    send: (id: string, text: string, ids: string[], scene = "") => invoke("chat:send", id, text, ids, scene),
    abort: (id: string) => invoke("chat:abort", id),
    usage: (id: string) => invoke("chat:usage", id),
    onEvent: (handler: (event: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => handler(payload);
      ipcRenderer.on("chat:event", listener);
      return () => ipcRenderer.removeListener("chat:event", listener);
    },
  },
  diagnostics: {
    read: (id: string) => invoke("diagnostics:read", id),
    export: (id: string) => invoke("diagnostics:export", id),
  },
  library: {
    list: () => invoke("library:list"),
    get: (id: string) => invoke("library:get", id),
    saveAs: (id: string) => invoke("library:save-as", id),
    onDrop: onFileDrop,
    add: (kind: "attachment" | "artifact") => invoke("library:add", kind),
    remove: (id: string, deleteFile: boolean) => invoke("library:remove", id, deleteFile),
    open: (id: string) => invoke("library:open", id),
    preview: (id: string, thumbnail = false) => invoke("library:preview", id, thumbnail),
    reveal: (id: string) => invoke("library:reveal", id),
    sync: (sessionId: string) => invoke("library:sync", sessionId),
  },
  runtime: {
    check: () => invoke("runtime:check"),
    choose: () => invoke("runtime:choose"),
    prepare: (target = "python") => invoke("runtime:prepare", target),
    cancel: () => invoke("runtime:cancel"),
    openInstaller: () => invoke("runtime:installer"),
    onProgress: (handler: (message: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, message: string) => handler(message);
      ipcRenderer.on("runtime:progress", listener);
      return () => ipcRenderer.removeListener("runtime:progress", listener);
    },
  },
  settings: {
    get: () => invoke("settings:get"),
    set: (patch: Record<string, unknown>) => invoke("settings:set", patch),
  },
  citation: {
    source: (sourceId: string) => invoke("citation:source", sourceId),
    chunk: (sourceId: string, chunkId: string) => invoke("citation:chunk", sourceId, chunkId),
    openExternal: (url: string) => invoke("citation:open", url),
  },
  admin: {
    overview: () => invoke("admin:overview"),
    setIntegration: (name: string, value: string) => invoke("admin:setIntegration", name, value),
    audit: (limit: number) => invoke("admin:audit", limit),
    usage: () => invoke("admin:usage"),
    knowledge: () => invoke("admin:knowledge"),
    probe: () => invoke("admin:probe"),
    users: () => invoke("admin:users"),
    invite: (note: string) => invoke("admin:invite", note),
    userStatus: (userId: string, status: string) => invoke("admin:userStatus", userId, status),
  },
  account: {
    changePassword: (current: string, next: string) => invoke("account:password", current, next),
    recovery: (password: string) => invoke("account:recovery", password),
  },
  guides: {
    list: () => invoke("guides:list"),
  },
  prefs: {
    apply: () => invoke("prefs:apply"),
  },
  app: {
    info: () => invoke("app:info"),
    checkUpdate: () => invoke("release:check"),
    saveText: (name: string, text: string) => invoke("app:saveText", name, text),
  },
});
