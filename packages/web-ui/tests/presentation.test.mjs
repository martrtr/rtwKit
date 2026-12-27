import assert from 'node:assert/strict';
import test from 'node:test';
import { changePanels, stagePlacement, exactDialog, resolveDialog, navigationPlan, worldNavigation, worldPresentation } from '../src/presentation.ts';

const world = 'first-world';
const contract = 'rintawa.ui.settings.renderer';

function view(worldId, selected = true) {
  return {
    id: worldId ?? 'home',
    activation: 'current',
    worldId,
    restoreKey: { worldId, instanceId: 'settings', componentId: 'ui' },
    launchable: true,
    title: 'Settings',
    provides: [{ id: contract, version: 1, selected }],
  };
}

test('exact dialogs require the same activation, scope and running World', () => {
  const scoped = view(world);
  const dialog = exactDialog(scoped, { draft: 'abc' });
  assert.equal(resolveDialog(dialog, [scoped], world, true, true).view, scoped);
  assert.equal(resolveDialog(dialog, [{ ...scoped, activation: 'replacement' }], world, true, true).view, null);
  assert.equal(resolveDialog(dialog, [scoped], 'another-world', true, true).view, null);
  assert.equal(resolveDialog(dialog, [scoped], world, false, true).view, null);
  assert.deepEqual(dialog.state, { draft: 'abc' });
});

test('world dialogs cannot present a global tool or settings overlay',()=>{
  const global=view(null);
  assert.equal(resolveDialog(exactDialog(global),[global],world,true,true).view,null);
});

test('a world opens its entry, accepts a handoff, and retires stale or foreign intent',()=>{
  const start={...view(world),id:'start',launchable:false};
  const editor={...view(world),id:'editor',restoreKey:{...start.restoreKey,componentId:'editor'}};
  const views=[editor,view(null),view('other'),start];
  const route={key:editor.restoreKey,activation:editor.activation,state:{item:'one'}};
  const present=(target,running=true)=>worldPresentation(views,world,running,start.restoreKey,target);
  assert.equal(present(null).current,start);
  assert.deepEqual(present(route),{current:editor,sections:[editor],state:route.state});
  assert.equal(present({...route,activation:'retired'}).state,undefined);
  assert.equal(present({...route,key:view('other').restoreKey}).current,start);
  assert.equal(present(route,false).current,null);
  assert.equal(worldPresentation([editor],world,true,null,null).current,editor);
  assert.equal(worldPresentation([],world,true,null,null).current,null);
});

test('only bounded active world navigation declarations select a stage, drawer or dialog',()=>{
  const declaration={scope:'world',id:'custom',title:'Custom',icon:'pin',presentation:'stage',order:11};
  const offers = data => [{point:'rintawa/ui/navigation/v1',payload:JSON.stringify(data)}];
  const target={...view(world),offers:offers(declaration)};
  assert.equal(worldNavigation({...target,offers:[...target.offers,...offers({...declaration,id:'second'})]}),null);
  const plan=navigationPlan(world);
  const initial=plan([target]);
  assert.deepEqual(initial.get(target.id),worldNavigation(target));
  assert.equal(plan([structuredClone(target)]),initial);
  assert.equal(plan([{...target,launchable:false}]).get(target.id),null);
  assert.equal(plan([target,{...target,id:'duplicate'}]).size,0);
  assert.equal(plan([view(null)]).size,0);
  assert.deepEqual(worldNavigation(target),{icon:'pin',presentation:'stage',order:11});
  assert.equal(worldNavigation({...target,launchable:false}),null);
  assert.equal(worldNavigation({...target,worldId:null}),null);
  for(const invalid of [{order:1.5},{order:1001},{icon:'external.svg'},{presentation:'script'},{scope:'global'}])
    assert.equal(worldNavigation({...target,offers:offers({...declaration,...invalid})}),null);
});

test('panel logos follow their own navigation offer and preserve plain titles on invalid input', () => {
  const logo = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  const plan = navigationPlan(world);
  const target = view(world);
  function navigation(titleImage, presentation = 'drawer') {
    const payload = JSON.stringify({scope:'world',id:'custom',title:'Journal',icon:'notes',order:3,presentation,titleImage});
    const offers = [{point:'rintawa/ui/navigation/v1',payload}];
    return plan([{...target,offers}]).get(target.id);
  }
  assert.equal(navigation(logo).titleImage, logo);
  assert.equal(navigation(logo, 'dialog').titleImage, logo);
  for (const invalid of ['https://example.org/logo.svg', 'data:text/html;base64,QQ==', '<svg/>', 1, undefined]) {
    assert.deepEqual(navigation(invalid), {icon:'notes',presentation:'drawer',order:3});
  }
});

test('stage menus and contributed panels share positions and keep separate identities',()=>{
  const local={id:'same'}, tool={id:'same',view:view(world)}, third={id:'tool'};
  const toggle=(open,p)=>changePanels(open,p,'toggle',true);
  for(const [a,b] of [[local,tool],[tool,local]]){
    const one=toggle([],a);
    const two=toggle(one,b);
    assert.deepEqual(stagePlacement(two,1440).panels.map(p=>p.side),['right','left']);
    const expanded=changePanels(two,a,'expand',true);
    assert.equal(expanded[0].expanded,true);
    assert.equal(expanded[0].state,two[0].state);
    const popup=toggle(two,third);
    assert.equal(stagePlacement(popup,1440).panels[2].side,'popup');
    assert.deepEqual(toggle(popup,third),two);
    assert.deepEqual(toggle(two,b),one);
    assert.deepEqual(toggle(one,a),[]);
    const phone=stagePlacement(two,390);
    assert.equal(phone.left+phone.right,0);
    assert.deepEqual(phone.panels.map(p=>p.hidden),[true,false]);
    assert.deepEqual(changePanels(two,a,'toggle',false),one);
    assert.equal(changePanels(one,b,'toggle',false).length,1);
  }
});

test('the primary surface stays mounted below three consecutive tools',()=>{
  const views=['primary','a','b','c'].map(id=>({...view(world),id,restoreKey:{worldId:world,instanceId:id,componentId:'ui'}}));
  const [primary,...tools]=views;
  const {current,sections}=worldPresentation(views,world,true,primary.restoreKey,null);
  assert.equal(current,primary);
  let open=[];
  for(const tool of sections.slice(1)){
    open=changePanels(open,{id:tool.id,view:tool},'toggle',true);
    const layout=stagePlacement(open,1440);
    assert.deepEqual(layout.panels.map(p=>p.side),['right','left','popup'].slice(0,open.length));
    assert.deepEqual(layout.panels.filter(p=>!p.hidden).map(p=>p.view),tools.slice(0,open.length));
  }
  const before=open;
  open=changePanels(open,open[2],'close',true);
  assert.equal(open[0],before[0]);
  assert.equal(open[1],before[1]);
});

test('expansion preserves both mounted editors and moves focus across tools',()=>{
  const right={id:'journal',view:view(world)},left={id:'scene'};
  const two=changePanels(changePanels([],right,'toggle',true),left,'toggle',true);
  const focus=changePanels(two,right,'expand',true);
  for(const width of [1440,390]){
    const layout=stagePlacement(focus,width);
    assert.equal(layout.left+layout.right,0);
    assert.deepEqual(layout.panels.map(p=>[p.expanded,p.hidden]),[[true,false],[false,true]]);
  }
  const other=changePanels(focus,left,'toggle',true);
  assert.deepEqual(stagePlacement(other,1440).panels.map(p=>[p.expanded,p.hidden]),[[false,true],[true,false]]);
  const restored=changePanels(other,left,'expand',true);
  assert.deepEqual(restored,two);
  assert.equal(restored[0].state,two[0].state);
  const phone=stagePlacement(restored,390);
  assert.deepEqual(phone.panels.map(p=>p.expanded),[false,true]);
  assert.equal(stagePlacement(restored,1440).left,stagePlacement(restored,1440).right);
});
