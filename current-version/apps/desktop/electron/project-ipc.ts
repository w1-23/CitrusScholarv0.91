import { dialog, type BrowserWindow } from 'electron';
import type { PiKernel } from './pi/kernel.js';
import type { ProjectRegistry, ProjectUpdate } from './projects.js';

export function registerProjects({handle,projects,getUser,getWindow,getKernel}: {
  handle:(channel:string,fn:(...args:any[])=>unknown)=>void;
  projects:ProjectRegistry; getUser:()=>object|null; getWindow:()=>BrowserWindow|null; getKernel:()=>PiKernel|null;
}) {
  const projectJobs = new Map<string, AbortController>();
  const requireAccount = () => { if (!getUser()) throw new Error('Sign in to manage workspaces'); };
  handle('project:list', () => { requireAccount(); return projects.list(); });
  handle('project:select', async () => {
    requireAccount(); const account = getUser();
    const picked = await dialog.showOpenDialog(getWindow()!, { properties:['openDirectory'] });
    return !picked.canceled && getUser() === account && picked.filePaths[0] ? projects.add(picked.filePaths[0]) : null;
  });
  handle('project:update', (id: string, patch: ProjectUpdate) => {
    requireAccount();
    const kernel=getKernel();
    if (kernel?.list().some(row=>row.projectId===id && kernel?.isRunning(row.id))) throw new Error('Wait for project tasks before changing permissions');
    const record = projects.update(id,patch);
    kernel?.closeProject(id);
    return record;
  });
  handle('project:check', (id: string) => { requireAccount(); return projects.checkEnvironment(id); });
  handle('project:prepare', async (id: string, restore: boolean) => {
    requireAccount(); if (projectJobs.has(id)) throw new Error('Project setup is already running');
    const job = new AbortController(); projectJobs.set(id,job);
    try { return await projects.prepareEnvironment(id,{restore:restore===true,signal:job.signal,onProgress:message=>getWindow()?.webContents.send("project:progress",{id,message})}); }
    finally { projectJobs.delete(id); }
  });
  handle('project:cancel', (id: string) => { requireAccount(); projectJobs.get(id)?.abort(); });

}
