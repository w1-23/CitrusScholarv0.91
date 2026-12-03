import { useEffect, useRef, useState, type ReactNode } from 'react';

type Command = { label: string; shortcut?: string; action: () => void };
export function WorkspaceMenu({ menus, children }: { menus: ReadonlyArray<{ label: string; commands: Command[] }>; children?: ReactNode }) {
  const [open, setOpen] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useEffect(()=>{
    const close=(e:PointerEvent)=>{if (!bar.current?.contains(e.target as Node)) setOpen(null);};
    window.addEventListener('pointerdown',close);
    return ()=>window.removeEventListener('pointerdown',close);
  },[]);
  return <div className="csws-titlebar" ref={bar} onKeyDown={e=>{if(e.key==='Escape' && open!==null){e.preventDefault();setOpen(null);previous.current?.focus();}}}>
    <nav aria-label="应用菜单">{menus.map(({label,commands},index)=><div key={label} className="csws-menu-group">
      <button type="button" aria-expanded={open===index} onMouseDown={e=>{ previous.current=document.activeElement as HTMLElement | null; e.preventDefault(); }} onClick={()=>setOpen(open===index?null:index)}>{label}</button>
      {open===index && <div className="csws-menu-list">{commands.map(({label,shortcut,action})=><button type="button" key={label} onClick={()=>{setOpen(null);previous.current?.focus();action();}}>{label}{shortcut && <kbd>{shortcut}</kbd>}</button>)}</div>}
    </div>)}</nav>{children}
  </div>;
}
