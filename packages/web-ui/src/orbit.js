import {mountLogo} from './planet.js';
const all=(selector,root)=>Array.from(root.querySelectorAll(selector))
const { sin, cos, PI, hypot, min, max } = Math,
  TAU = 2 * PI;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (x, a, b) => max(a, min(b, x));
const positions=new Map();
export function mountGraph(surface, action) {
  const el = surface.querySelector('#space');
  const globe = surface.querySelector('.planet');
  const emblem = surface.querySelector('canvas');
  const logo = mountLogo(emblem);
  let frame,
    drag,
    px = 0,
    py = 0,
    zoom = 1,
    targetZoom = 1,
    anchorX,
    anchorY,
    W,
    H,
    R,
    size,
    phone,
    ticks = 0,
    blocked = false;
  const nodes = all('.node', surface).map((b, i) => {
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');

    el.querySelector('#links').append(line);
    return { b, line, i, id: b.dataset.id, vx: 0, vy: 0 };
  });
  const camera = (x, y) => {
    const margin = min(52, R + 10, W * 0.27, H * 0.27);
    px = clamp(x, -W / 2 + margin, W / 2 - margin);
    py = clamp(y, -H / 2 + margin, H / 2 - margin);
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
      targetZoom = next;
      const rect = el.getBoundingClientRect();
      anchorX = e.clientX - rect.left - W / 2;
      anchorY = e.clientY - rect.top - H / 2;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(animate);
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
    W = width;
    H = height;
    phone = W < H * 0.97;
    const count = nodes.length,
      scale = Math.min(1, Math.sqrt(6 / max(count, 1)));
    size = (phone ? min(W * 0.229, H * 0.17, 146) : min(W * 0.121, H * 0.227, 202)) * scale;
    R = (phone ? min(W * 0.17, H * 0.129) : min(W * 0.113, H * 0.212, 186)) * max(0.54, scale);
    camera(px, py);
    const dx = phone ? W * 0.303 : W * 0.365,
      dy = phone ? H * 0.36 : H * 0.328;
    nodes.forEach((n, i) => {
      const a = ((i * 2 + 1) * PI) / count + (count > 6 ? 0.1 * sin(i * 114.5) : 0);
      const phase = [-0.76, -0.034, 0.81, 2.38, 3.2, 4.01][i];
      const angle = count === 6 ? phase : a;
      const previous = positions.get(n.id);
      const sx = previous?.phone === phone ? previous.x * W : phone ? sin(angle) * dx : -cos(angle) * dx;
      const sy = previous?.phone === phone ? previous.y * H : -cos(phone ? angle : angle + PI / 2) * dy;
      n.x = sx;
      n.y = sy;
      n.vx = n.vy = 0;
      n.r = size * (0.5 + 0.052 * cos(i * 2.51));
      n.width = max(n.r, min(n.b.textContent.length * (phone ? 3.45 : 4.9) + 14, phone ? 63 : 106) * scale);
    });
    ticks = 0;
  }
  function simulate() {
    const density = clamp(Math.sqrt(6 / max(1, nodes.length)), 0.24, 1);
    for (const n of nodes) {
      if (n === drag?.node) continue;
      // Spring to a shared elliptical orbit, with free angular motion.
      const rx = phone ? W * 0.305 : W * 0.36,
        ry = phone ? H * 0.358 : H * 0.32;
      const dist = hypot(n.x / rx, n.y / ry) || 0.01;
      const radial = ((1 - dist) * 0.042 * density * density) / dist;
      n.vx += n.x * radial;
      n.vy += n.y * radial;
      if (!phone && nodes.length <= 9) {
        n.vx += n.x * 0.0045;
        n.vy -= n.y * 0.001;
      }
      for (const other of nodes) {
        if (n === other) continue;
        const dx = n.x - other.x,
          dy = n.y - other.y,
          d = hypot(dx, dy) || 0.1;
        const collision = min(
          n.width + other.width + 14 * density - Math.abs(dx),
          n.r + other.r + 45 * density - Math.abs(dy),
        );
        const force = ((size * size * size * 0.019 * density) / (d * d + 100) + max(0, collision) * 0.23) / d;
        n.vx += dx * force;
        n.vy += dy * force;
      }
      const d = hypot(n.x, n.y) || 1,
        f = (max(0, R + n.r + (n.y < 0 ? 39 : 14) * density - d) * 0.14) / d;
      n.vx += n.x * f;
      n.vy += n.y * f;
      n.vx *= 0.76;
      n.vy *= 0.76;
      n.x = clamp(n.x + n.vx, -W / 2 + n.width + 6, W / 2 - n.width - 6);
      n.y = clamp(n.y + n.vy, -H / 2 + n.r + 6, H / 2 - n.r - 37 * density);
      positions.set(n.id, { x: n.x / W, y: n.y / H, phone });
    }
  }
  function render() {
    if (!el) {
      layout();
      return;
    }
    const cx = W / 2 + px,
      cy = H / 2 + py;
    globe.style.cssText = 'width:' + R * 2 * zoom + 'px;left:' + cx + 'px;top:' + cy + 'px';
    if (logo) {
      const r = el.getBoundingClientRect();
      emblem.style.clipPath = zoom > 1 ? 'inset(' + r.top + 'px 0 0)' : '';
      el.style.clipPath = zoom > 1 ? 'inset(0 -100vw -100vh)' : '';
      logo.position(r.left + cx, r.top + cy, R * zoom);
    }
    const font =
      min(phone ? 13 : 19, max(phone ? 12 : 15, size * 0.13)) * min(1, Math.sqrt(8 / max(nodes.length, 1))) * zoom;
    el.classList.toggle('far', font < 9);
    for (const n of nodes) {
      const x = cx + n.x * zoom,
        y = cy + n.y * zoom;
      n.b.style.left = x + 'px';
      n.b.style.top = y + 'px';
      n.b.style.width = n.r * 2 * zoom + 'px';
      n.b.style.fontSize = min(22, font) + 'px';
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
    for (let i = 0; i < min(65, 12000 / max(1,nodes.length)); i++) simulate();
    render();
    wake();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(el || globe.parentElement);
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
      if (inside(actions, e, 6)) {
        // Test actual button bounds so a gap cannot accidentally mean delete.
        return [configure, power, remove].find(button => inside(button,e));
      }
      const rect=globe.getBoundingClientRect();
      const distance=hypot(e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2);
      if (d.card ? distance < rect.width/3 + 12 : hypot(d.node.x, d.node.y) < R * 1.12) return globe;
    }
  }
  surface.onpointerdown = (e) => {
    if (e.button || drag) return;
    blocked = false;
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
      surface.classList.add('carry');
      if (!drag.ghost) {
        drag.card.classList.add('moving');
        drag.ghost = drag.card.querySelector('.cover').cloneNode(true);
        drag.ghost.classList.add('ghost');
        surface.append(drag.ghost);
      }
      drag.ghost.style.left = e.clientX + 'px';
      drag.ghost.style.top = e.clientY + 'px';
    } else if (drag.node) {
      surface.classList.add('carry');
      drag.node.x = drag.ox + dx / zoom;
      drag.node.y = drag.oy + dy / zoom;
      drag.node.b.classList.add('moving');
    } else camera(drag.px + dx, drag.py + dy);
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
    const id = d.node?.id || d.card?.dataset.id;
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
    action('ui.open-world',{worldId:target===globe?id:target.dataset.id});
  }
  surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = finish;
  surface.onclick = (e) => {
    if (blocked && e.detail) e.stopPropagation();
  };
  const dispose = () => {
    cancelAnimationFrame(frame);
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
    emblem.style.clipPath = '';
    if(el)el.onwheel=null;
    surface.onpointermove=surface.onpointerdown=surface.onpointerup=surface.onlostpointercapture=surface.onpointercancel=surface.onclick=null;
    surface.classList.remove('pull','carry');
    nodes.forEach(n=>n.line.remove());
  };
}
