import type { DiagnosticEvent } from '../lib/bridge.js';
import type { Translate } from '../lib/locale.js';
import type { TraceLane } from './trace-model.js';

const lanes: Record<TraceLane, [string,string]> = {
  user:['用户','User'], assistant:['助手','Assistant'], thinking:['推理','Reasoning'], tool:['工具','Tools'], system:['系统','System'],
};
const events: Record<string, [string,string]> = {
  run_start:['任务开始','Run started'], turn_start:['轮次开始','Turn started'], turn_end:['轮次结束','Turn ended'],
  message_start:['消息开始','Message started'], message_end:['消息结束','Message ended'], delta:['正文输出','Text streamed'],
  thinking:['推理输出','Reasoning streamed'], text_start:['正文开始','Answer text started'], text_end:['正文结束','Answer text ended'],
  thinking_start:['推理开始','Reasoning started'], thinking_end:['推理结束','Reasoning ended'],
  tool_start:['调用工具','Tool called'], tool_end:['工具返回','Tool returned'], done:['任务结束','Run ended'],
  error:['错误','Error'], status:['状态变化','Status changed'], usage:['上下文用量','Context usage'],
  compaction:['上下文整理','Compaction'], queue:['队列变化','Queue changed'],
  user_observed:['用户提交','User submitted'], assistant_observed:['历史助手消息','Observed assistant message'],
  thinking_observed:['历史模型推理','Observed reasoning'], tool_observed:['历史工具调用','Observed tool call'],
};
const tools: Record<string, [string,string]> = { web_search:['公网搜索','Web search'], web_browse:['网页浏览','Web browsing'] };
const statuses: Record<string, [string,string]> = {
  started:['开始','Started'], completed:['完成','Completed'], failed:['失败','Failed'], aborted:['取消','Cancelled'],
};
export const laneLabel=(lane:TraceLane,t:Translate)=>t(...lanes[lane]);
export const statusLabel=(status:string|undefined,t:Translate)=>status && statuses[status] ? t(...statuses[status]) : undefined;
export const eventKind=(event:DiagnosticEvent,t:Translate)=>events[event.type] ? t(...events[event.type]) : event.type;
export function eventLabel(event:DiagnosticEvent,t:Translate) {
  if (event.type==='message_start' && event.role==='user') return t('用户提交','User submitted');
  return (event.tool && (tools[event.tool] ? t(...tools[event.tool]) : event.tool)) || eventKind(event,t);
}
export function offsetLabel(ms:number|null,t:Translate,language:string) {
  if (ms == null) return t('时间未知','Time unknown');
  const sign=ms<0?'−':'+';
  const value=new Intl.NumberFormat(language,{minimumFractionDigits:2,maximumFractionDigits:2}).format(Math.abs(ms)/1000);
  return `${sign}${value} ${t('秒','s')}`;
}
export function durationLabel(ms:number,t:Translate,language:string) {
  if (ms<1000) return `${new Intl.NumberFormat(language,{maximumFractionDigits:0}).format(ms)} ${t('毫秒','ms')}`;
  return `${new Intl.NumberFormat(language,{maximumFractionDigits:2}).format(ms/1000)} ${t('秒','s')}`;
}
