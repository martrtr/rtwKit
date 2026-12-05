import type { AddPanelPositionOptions, DockviewApi } from 'dockview-react';

type Preview = { left: number; top: number; width: number; height: number };
export type ShelfDrop = { position?: AddPanelPositionOptions; preview: Preview };

/** Resolve external panel drops against the live grid, not persisted geometry. */
export function shelfDrop(api: DockviewApi, area: HTMLElement, x: number, y: number): ShelfDrop | null {
  const outer = area.getBoundingClientRect();
  if (x < outer.left || x > outer.right || y < outer.top || y > outer.bottom) return null;
  const group = api.groups.find(g=>{
    const r=g.element.getBoundingClientRect();
    return x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom;
  });
  const preview=(r: {left:number;top:number;width:number;height:number}):Preview=>({
    left:r.left-outer.left,top:r.top-outer.top,width:r.width,height:r.height,
  });
  if(!group) return api.groups.length ? null : {preview:preview(outer)};
  const r=group.element.getBoundingClientRect();
  const header=group.element.querySelector<HTMLElement>('.dv-tabs-and-actions-container')?.getBoundingClientRect();
  if(header&&y>=header.top&&y<=header.bottom){
    const tabs=[...group.element.querySelectorAll<HTMLElement>('.dv-tab')].filter(tab=>tab.getClientRects().length);
    const next=tabs.find(tab=>x<tab.getBoundingClientRect().left+tab.getBoundingClientRect().width/2);
    const panelId=next?.querySelector<HTMLElement>('[data-panel-id]')?.dataset.panelId;
    const index=panelId?group.panels.findIndex(panel=>panel.id===panelId):group.panels.length;
    const px=next?.getBoundingClientRect().left??tabs.at(-1)?.getBoundingClientRect().right??header.left;
    return {position:{referenceGroup:group,direction:'within',index:Math.max(0,index)},
      preview:preview({left:px-1,top:header.top+3,width:3,height:Math.max(1,header.height-6)})};
  }
  if(r.width<=0||r.height<=0)return null;
  // Use the closest normalized edge; central drops create an ordinary tab.
  const edges=[{direction:'left' as const,d:(x-r.left)/r.width},{direction:'right' as const,d:(r.right-x)/r.width},
    {direction:'above' as const,d:(y-r.top)/r.height},{direction:'below' as const,d:(r.bottom-y)/r.height}].sort((a,b)=>a.d-b.d);
  const direction=edges[0].d<.23?edges[0].direction:'within';
  const box={left:r.left,top:r.top,width:r.width,height:r.height};
  if(direction==='left'||direction==='right'){box.width/=2;if(direction==='right')box.left+=box.width;}
  if(direction==='above'||direction==='below'){box.height/=2;if(direction==='below')box.top+=box.height;}
  return {position:{referenceGroup:group,direction},preview:preview(box)};
}
