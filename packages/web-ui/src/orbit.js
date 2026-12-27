import {graphTargets} from '@rintawa/ui/graph';
import {populate, step, constrain} from './orbit-physics.js';
import {bindPinch} from '@rintawa/ui';
import {mountLogo} from './planet.js';
const all=(selector,root)=>Array.from(root.querySelectorAll(selector))
const { cos, hypot, min, max } = Math;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (x, a, b) => max(a, min(b, x));

export function mountGraph(surface, action, client) {
  let pendingLayout, targetPositions, timer;
  const el = surface.querySelector('#space');
  const globe = surface.querySelector('.planet');
  const emblem = surface.querySelector('canvas');
  const logo = mountLogo(emblem);
  let frame,
    drag,
    px = 0,
    py = 0,
    panTarget,
    zoom = 1,
    targetZoom = 1,
    anchorX,
    anchorY,
    W,
    H,
    centerY,
    R,
    size,
    phone,
    ticks = 0,
    blocked = false;
  const nodes = all('.node', surface).map((b, i) => {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');

    el.querySelector('#links').append(line);
    return { b, line, i };
  });
  const camera = (x, y) => {
    ({px,py} = constrain(nodes,R,W,H,zoom,x,y));
  };
  // Keep the simulation in graph coordinates. Only the camera and hit testing use zoom.
  if (el) {
    el.onwheel = (e) => {
      if (e.ctrlKey || e.metaKey || !e.deltaY) return;
      e.preventDefault();
      if (drag) return;
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? H : 1;
      const next = clamp(targetZoom * Math.exp(-e.deltaY * unit * 0.002), 0.02, 2);
      if (next === targetZoom) return;
      panTarget = null;
      targetZoom = next;
      const rect = el.getBoundingClientRect();
      anchorX = e.clientX - rect.left - W / 2;
      anchorY = e.clientY - rect.top - centerY;
      wake();
    };
  }
  function zoomStep() {
    const delta = Math.log(targetZoom / zoom);
    const next = reduced.matches || Math.abs(delta) < 0.001 ? targetZoom : zoom * Math.exp(delta * 0.32);
    const ratio = next / zoom;
    zoom = next;
    camera(anchorX + (px - anchorX) * ratio, anchorY + (py - anchorY) * ratio);
  }
  function layout() {
    if (!el) {
      const b = globe.getBoundingClientRect();
      logo.position(b.left + b.width / 2, b.top + b.height / 2, b.width / 3);
      return;
    }
    const width = el.clientWidth, height = el.clientHeight;
    if (!width || !height) return false;
    panTarget = null;
    W = width;
    const fit = el.parentElement;
    H = max(height * .6, fit.clientHeight);
    centerY = clamp(fit.offsetTop + fit.clientHeight / 2, H / 2, height - H / 2);
    phone = W < height * 0.97;
    const count = nodes.length,
      scale = Math.min(1, Math.sqrt(6 / max(count, 1)));
    size = (phone ? min(W * 0.229, H * 0.17, 146) : min(W * 0.121, H * 0.227, 202)) * scale;
    R = (phone ? min(W * 0.17, H * 0.129) : min(W * 0.113, H * 0.212, 186)) * max(0.54, scale);
    nodes.forEach((n,i)=>{
      n.r = size * (.5 + .052 * cos(i * 2.51));
      n.font = min(phone ? 13 : 18, max(phone ? 11 : 14, size*.13)) * min(1, Math.sqrt(10 / count));
      n.width = max(n.r,min(size*.69,(n.b.textContent.length*.27+1)*n.font));
      n.label = 1.65*n.font;
    });
    populate(nodes,size,R);
    camera(px,py);
    ticks = 0;
  }
  function simulate() {
    if (targetPositions) {
      for (const node of nodes) {
        if (node === drag?.node) continue;
        const [x,y] = targetPositions[node.i+1];
        const amount = reduced.matches ? 1 : .15;
        node.x += (x-node.x)*amount;
        node.y += (y-node.y)*amount;
      }
    } else step(nodes,size,R,{width:W,height:H,zoom,px,py},drag?.node);
    // Reproject the requested pan as the edge worlds relax. Reusing the
    // clamped offset here would strand several worlds inside the viewport.
    if (!drag?.node) camera(panTarget?.x??px,panTarget?.y??py);
  }
  function render() {
    if (!el) {
      layout();
      return;
    }
    const cx = W / 2 + px,
      cy = centerY + py;
    globe.style.cssText = 'width:' + R * 2 * zoom + 'px;left:' + cx + 'px;top:' + cy + 'px';
    if (logo) {
      const r = el.getBoundingClientRect();
      logo.position(r.left + cx, r.top + cy, R * zoom);
    }
    el.classList.toggle('far', nodes.length>0 && nodes[0].font*zoom < 9);
    for (const n of nodes) {
      const x = cx + n.x * zoom,
        y = cy + n.y * zoom;
      n.b.style.left = x + 'px';
      n.b.style.top = y + 'px';
      n.b.style.width = n.r * 2 * zoom + 'px';
      n.b.style.fontSize = min(22, n.font*zoom) + 'px';
      n.b.style.setProperty('--label-width', n.width*2*zoom+'px');
      n.line.setAttribute('d', 'M' + cx + ' ' + cy + 'L' + x + ' ' + y);
    }
  }
  function animate() {
    if (!surface.isConnected || (el && (!W || !H))) return;
    if (zoom !== targetZoom) zoomStep();
    if (el && (ticks < 135 || drag)) simulate();
    render();
    if (++ticks < 135 || drag || zoom !== targetZoom) frame = requestAnimationFrame(animate);
  }
  function wake() {
    ticks = 0;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(animate);
  }
  function resize() {
    clearTimeout(timer);
    pendingLayout?.abort();
    targetPositions = null;
    // A collapsed iframe has no coordinate system. Keep the last valid layout
    // until ResizeObserver supplies a measurable viewport again.
    if (layout() === false) {
      cancelAnimationFrame(frame);
      return;
    }
    if (!el) {
      wake();
      return;
    }
    if (client && nodes.length) {
      const controller = pendingLayout = new AbortController();
      timer = setTimeout(async () => {
        const points = await graphTargets(client, {
          width: W, height: H, fixed: 0, radii: [R,...nodes.map(n=>n.r)],
          edges: nodes.map(n=>[0,n.i+1]),
        }, controller.signal);
        if (points && !controller.signal.aborted) {
          targetPositions = points;
          wake();
        }
      }, 80);
    }
    for (let i = 0; i < min(65, 12000 / max(1,nodes.length)); i++) simulate();
    render();
    wake();
  }
  const ro = new ResizeObserver(resize);
  if (el) ro.observe(el);
  ro.observe((el || globe).parentElement);
  resize();
  const inside = (b, e, pad = 0) => {
    const r = b.getBoundingClientRect();
    return (
      e.clientX >= r.left - pad &&
      e.clientX <= r.right + pad &&
      e.clientY >= r.top - pad &&
      e.clientY <= r.bottom + pad
    );
  };
  let highlighted;
  function mark(b) {
    if (highlighted === b) return;
    highlighted?.classList.remove('target');
    if (b === globe || highlighted === globe) logo.target(b === globe);
    highlighted = b;
    b?.classList.add('target');
  }
  const make = surface.querySelector('.make'),
    actions = surface.querySelector('.drop-actions'),
    power = surface.querySelector('.power'),
    remove = surface.querySelector('.remove'),
    configure = surface.querySelector('.configure');
  function goal(d, e) {

    if (d.logo) {
      if (inside(make, e, 10)) return make;
      return all('.node,.worldCard', surface).find((b) => inside(b, e, 4));
    }
    if (d.node || d.card) {
      if ((d.node?.b ?? d.card).dataset.id && inside(actions, e, 6)) {
        // Test actual button bounds so a gap cannot accidentally mean delete.
        return [configure, power, remove].find(button => inside(button,e));
      }
      const rect=globe.getBoundingClientRect();
      const distance=hypot(e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2);
      if (d.card ? distance < rect.width/3 + 12 : hypot(d.node.x, d.node.y) < R * 1.12) return globe;
    }
  }
  const stopPinch=el&&bindPinch(surface,()=>{
    if(drag?.node){drag.node.x=drag.ox;drag.node.y=drag.oy;}
    finish({type:'pointercancel',timeStamp:performance.now()});
    blocked=true;
    targetZoom=zoom;
  },(factor,x,y)=>{
    const rect=el.getBoundingClientRect();
    const ax=x-rect.left-W/2,ay=y-rect.top-centerY;
    const next=clamp(zoom*factor,.02,2);
    panTarget=null;
    const ratio=next/zoom;
    zoom=targetZoom=next;
    camera(ax+(px-ax)*ratio,ay+(py-ay)*ratio);
    wake();
    render();
  });
  surface.onpointerdown = (e) => {
    if (e.button || drag) return;
    blocked = false;
    panTarget = null;
    const b = e.target.closest('button');
    const card = b?.matches('.worldCard') ? b : null;
    if (b && b !== globe && !b.matches('.node') && !card) return;
    const node = nodes.find((n) => n.b === b);
    const held = !node && !card && logo?.start(e);
    if (!card && !held && !node && (!el || !el.contains(e.target))) return;
    targetZoom = zoom;
    if (node || card) actions.dataset.power = b.dataset.power;
    drag = {
      card,
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      node,
      logo: held,
      px,
      py,
      ox: node?.x,
      oy: node?.y,
    };
    (b || surface).setPointerCapture(e.pointerId);
  };
  surface.onpointermove = (e) => {
    if (!drag) {
      logo?.move(e);
      return;
    }
    if (e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!blocked && hypot(dx, dy) < 5) return;
    blocked = true;
    if (drag.logo) {
      surface.classList.add('pull');
      logo.move(e);
    } else if (drag.card) {
      if (drag.card.dataset.id) surface.classList.add('carry');
      if (!drag.ghost) {
        drag.card.classList.add('moving');
        drag.ghost = drag.card.querySelector('.cover').cloneNode(true);
        drag.ghost.classList.add('ghost');
        surface.append(drag.ghost);
      }
      drag.ghost.style.left = e.clientX + 'px';
      drag.ghost.style.top = e.clientY + 'px';
    } else if (drag.node) {
      if (drag.node.b.dataset.id) surface.classList.add('carry');
      drag.node.x = drag.ox + dx / zoom;
      drag.node.y = drag.oy + dy / zoom;
      drag.node.b.classList.add('moving');
    } else {
      panTarget={x:drag.px+dx,y:drag.py+dy};
      camera(panTarget.x,panTarget.y);
    }
    render();
    wake();
    mark(goal(drag, e));
  };
  function finish(e) {
    if (!drag || (e.pointerId != null && drag.id !== e.pointerId)) return;
    const d = drag;
    drag = null;
    const target = blocked && e.type === 'pointerup' ? goal(d, e) : null;
    if (d.logo) logo.release(e);
    d.ghost?.remove();
    d.card?.classList.remove('moving');
    d.node?.b.classList.remove('moving');
    mark(null);
    surface.classList.remove('pull', 'carry');
    wake();
    if (!target) return;
    if (target === make) return action('ui.create-world');
    const id = (d.node?.b ?? d.card)?.dataset.id;
    if (target === remove || target === configure || target === power) {
      if (d.node) {
        d.node.x = d.ox;
        d.node.y = d.oy;
        render();
      }
      if(target===power){
        const next=actions.dataset.power;
        if(next!=='pending')action('ui.world-power',{worldId:id,active:next==='start'});
        return;
      }
      return action(target===remove?'ui.review-delete-world':'ui.configure-world',{worldId:id});
    }
    const button = target===globe ? (d.node?.b ?? d.card) : target;
    if (!button.dataset.id) return button.click();
    action('ui.open-world',{worldId:button.dataset.id});
  }
  surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = finish;
  surface.onclick = (e) => {
    if (blocked && e.detail) e.stopPropagation();
  };
  const dispose = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    pendingLayout?.abort();
    stopPinch?.();
    ro.disconnect();
    logo?.stop();
    window.removeEventListener('blur', finish);
    window.removeEventListener('resize', resize);
  };

  window.addEventListener('blur', finish);
  window.addEventListener('resize', resize);
  return () => {
    drag?.ghost?.remove();
    mark(null);
    dispose();
    if(el)el.onwheel=null;
    surface.onpointermove=surface.onpointerdown=surface.onpointerup=surface.onlostpointercapture=surface.onpointercancel=surface.onclick=null;
    surface.classList.remove('pull','carry');
    nodes.forEach(n=>n.line.remove());
  };
}
