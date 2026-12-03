import { ModelRuntime } from "@earendil-works/pi-coding-agent";
const rt = await ModelRuntime.create();
const all = rt.getModels?.() ?? [];
console.log("count", all.length);
console.log("citrus:", all.filter((m:any)=>m.provider==="citrus").map((m:any)=>m.id));
const avail = await rt.getAvailable();
console.log("available:", avail.map((m:any)=>`${m.provider}/${m.id}`).slice(0,20));
