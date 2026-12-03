import { createAgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
const runtime = await ModelRuntime.create();
const model = runtime.getModel("citrus", "$MODEL$")!;
const { session } = await createAgentSession({ model, modelRuntime: runtime, cwd: process.cwd() });
let text = ""; const tools: string[] = [];
session.subscribe((e: any) => {
  if (e.type === "message_update" && e.assistantMessageEvent.type === "text_delta") text += e.assistantMessageEvent.delta;
  if (e.type === "tool_execution_start") tools.push(e.toolName ?? e.name ?? "?");
});
try {
  await session.prompt("Use your bash tool to run `uname -s`. Then answer with the single word OK.");
  console.log("TOOLS:", tools.join(","), "| TEXT:", text.trim().slice(0,200));
  console.log("USAGE:", JSON.stringify((session.messages.at(-1) as any)?.usage ?? null));
  console.log("MESSAGES:", session.messages.length, "TOOLNAMES:", session.getActiveToolNames().slice(0,12).join(","));
} finally { session.dispose(); }
