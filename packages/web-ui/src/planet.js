// Interactive artwork and physics from Rintawa-Logo.html. The host supplies the centre and hit surface.
export function mountLogo(canvas){
  return animateLogo(canvas, null);
}

// The illustration uses the generator's flat SVG and the real pointer solver.
// Its coordinates are in the 512-unit logo viewBox; the hand is in CSS pixels.
export function mountGesture(root) {
  const svg = root.querySelector('.rtw-logo');
  const disc = svg.querySelector('g');
  const path = svg.querySelector(':scope > path');
  const target = root.querySelector('.mini-target');
  const hand = root.querySelector('.finger');
  const original = path.getAttribute('d');
  const coordinates = [...original.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map(([,x,y])=>{
    const dx=(Number(x)-224)/210, dy=(Number(y)-286)/210;
    const i=(Math.round(Math.atan2(dy,dx)*2/Math.PI)+4)%4;
    const a=i*Math.PI/2, c=Math.cos(a), s=Math.sin(a);
    return [i,dx*c+dy*s,dy*c-dx*s];
  });
  // A panel can mount while its iframe is still hidden.
  const scale = parseFloat(getComputedStyle(svg).width)/512;
  const left = parseFloat(getComputedStyle(svg).left);
  const demo = {
    get hidden(){return !root.clientWidth},
    get x(){return (root.clientWidth/2 + 7 - left)/scale},
    get y(){return (target.offsetTop + target.offsetHeight/2 - 3)/scale},
    draw(dx,dy,point) {
      disc.setAttribute('transform','translate('+dx+' '+dy+')');
      const points=coordinates.map(args=>point(...args).map(n=>n.toFixed(2)).join(' '));
      path.setAttribute('d','M'+points[0]+' C'+points.slice(1).join(' ')+'Z');
    },
    hand(x,y,opacity,held) {
      hand.style.transform='translate('+(left+x*scale-6)+'px,'+(y*scale-4)+'px) rotate(-24deg) scale('+(held ? .84 : 1)+')';
      hand.style.opacity=opacity;
      target.classList.toggle('visible',held);
      target.classList.toggle('target',held && y*scale>=target.offsetTop);
    }
  };
  const logo=animateLogo(null,demo);
  return ()=>{logo.stop();path.setAttribute('d',original);disc.removeAttribute('transform')};
}

function animateLogo(canvas,demo){
    'use strict';
    const ctx = canvas?.getContext('2d');
    const { PI, sin, cos, hypot, abs, min, max } = Math,
      TAU = 2 * PI;
    // Five bands from the lit rim to the shadow, then the star.
    function readPalette(){
      const style = getComputedStyle(document.documentElement)
      const accent = style.getPropertyValue('--rtw-accent').trim() || '#5634da'
      const tint = style.getPropertyValue('--rtw-tint').trim() || '#e6dfff'
      const palette=[.12,.36,.63,.88,1].map((part,i)=>i===4?'color-mix(in srgb, '+accent+' 72%, black)':'color-mix(in srgb, '+accent+' '+(part*100)+'%, '+tint+')')
      palette.push(style.getPropertyValue('--rtw-orbit-star').trim()||'#fff58b')
      return palette;
    }
    let palette=readPalette();
    const colors=new MutationObserver(()=>{palette=readPalette();paint()});
    colors.observe(document.documentElement,{attributes:true,attributeFilter:['style']});
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const clamp = (x, low, high) => min(high, max(low, x));
    const rotate = (x, y, a) => [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a)];
    const wrap = (a) => Math.atan2(sin(a), cos(a));
    let cx,cy,frameId,W,
      H,
      R,
      clock = 0,
      theta = 0,
      prev = 0,
      drag = null,
      pointer = null,
      starPath;
    function spring(w, damping, x = 0) {
      return {
        x,
        v: 0,
        step(target, dt) {
          const n = Math.ceil(dt * 150);
          for (let j = 0; j < n; j++) {
            this.v += (((target - this.x) * w * w - 2 * damping * w * this.v) * dt) / n;
            this.x += (this.v * dt) / n;
          }
          return this.x;
        },
      };
    }
    const globeX = spring(12, 0.58),
      globeY = spring(12, 0.58),
      roll = spring(12, 0.57);
    const star = {
      x: spring(17, 0.39),
      y: spring(17, 0.39),
      r: spring(22, 0.34),
      angle: spring(19, 0.39),
      get rotation() {
        return this.angle.x + (drag?.shake ?? 0);
      },
      lengths: Array.from({ length: 4 }, () => spring(24, 0.29)),
    };
    function dot(x, y, r, c) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = c;
      ctx.fill();
    }
    // The four bands are contours of latitude. Project only their visible
    // segments and join them at the limb, including when a pole rolls into view.
    const baseTilt = -0.71;
    let pitch = baseTilt;
    const yawKick = spring(10, 0.6),
      pitchKick = spring(10, 0.6);
    const latitude = [-0.42, 0.015, 0.311, 0.578];
    const samples = 480;
    const latitudes = latitude.map((base, k) =>
      Array.from({ length: samples }, (_, i) => {
        const u = (i * TAU) / samples;
        const lat =
          base +
          (k === 0
            ? 0
            : 0.046 * sin(8 * u + 2 * k) +
              0.032 * cos(12 * u) +
              0.027 * sin(18 * u + k) +
              0.013 * cos(26 * u + 2) +
              0.039 * sin(4 * u));
        return [cos(lat) * sin(u), sin(lat), cos(lat) * cos(u)];
      }),
    );
    function planetArt(x, y, r, dx, dy) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.21 + roll.x);
      ctx.transform(
        1 + abs(dx) * 0.23 - abs(dy) * 0.1,
        0,
        0.065 * dy,
        1 + abs(dy) * 0.23 - abs(dx) * 0.1,
        0,
        0,
      );
      ctx.scale(r, r);
      dot(0, 0, 1, palette[0]);
      ctx.clip();
      const sp = sin(pitch),
        cp = cos(pitch);
      for (let k = 0; k < 4; k++) {
        const angle = theta + 0.4 * k;
        const c = cos(angle),
          s = sin(angle),
          ring = latitudes[k];
        const crossings = [];
        const path = new Path2D();
        let px, py, pz;
        for (let j = 0; j <= samples; j++) {
          const [u, v, w] = ring[j % samples];
          const x = c * u + s * w,
            depth = c * w - s * u;
          const y = cp * v + sp * depth,
            z = cp * depth - sp * v;
          if (j > 0 && pz >= 0 !== z >= 0) {
            const t = pz / (pz - z);
            const angle = Math.atan2(py + t * (y - py), px + t * (x - px));
            crossings.push({ angle, end: z < 0, index: j, x: cos(angle), y: sin(angle) });
          }
          px = x;
          py = y;
          pz = z;
        }
        if (!crossings.length) {
          // With no crossings the visible pole decides whether the rim belongs to the band.
          if (pz < 0 ? sp < 0 : sp > 0) path.arc(0, 0, 1, 0, TAU);
          if (pz >= 0) {
            for (let i = 0; i < samples; i++) {
              const [u, v, w] = ring[i];
              if (!i) path.moveTo(c * u + s * w, cp * v + sp * (c * w - s * u));
              else path.lineTo(c * u + s * w, cp * v + sp * (c * w - s * u));
            }
            path.closePath();
          }
        } else {
          const sorted = crossings.slice().sort((a, b) => a.angle - b.angle);
          // A visible edge ends where its continuation along the circumference begins.
          const visited = new Set();
          for (const start of crossings) {
            if (start.end || visited.has(start)) continue;
            path.moveTo(start.x, start.y);
            let edge = start;
            do {
              visited.add(edge);
              const end = crossings[(crossings.indexOf(edge) + 1) % crossings.length];
              const stop = end.index + (end.index <= edge.index ? samples : 0);
              for (let j = edge.index; j < stop; j++) {
                const [u, v, w] = ring[j % samples];
                path.lineTo(c * u + s * w, cp * v + sp * (c * w - s * u));
              }
              path.lineTo(end.x, end.y);
              edge = sorted[(sorted.indexOf(end) + 1) % sorted.length];
              path.arc(0, 0, 1, end.angle, edge.angle);
            } while (!edge.end && !visited.has(edge));
            path.closePath();
          }
        }
        ctx.fillStyle = palette[1 + k];
        ctx.fill(path);
      }
      ctx.restore();
    }
    // The last 20% of each ray moves as one piece. The rest stretches into the cap.
    function weight(u) {
      const t = clamp((u - 0.28) / 0.52, 0, 1);
      return t * t * (3 - 2 * t);
    }
    function deform(u, extension) {
      return u + weight(u) * extension;
    }
    function originalDistance(value, extension) {
      // This function remains monotone even at maximum compression.
      let lo = 0,
        hi = 1.6;
      for (let i = 0; i < 32; i++) {
        const mid = (lo + hi) * 0.5;
        if (deform(mid, extension) < value) lo = mid;
        else hi = mid;
      }
      return (lo + hi) * 0.5;
    }
    function rayAt(x, y) {
      const [u, v] = rotate(x - star.x.x, y - star.y.x, -star.rotation);
      const k = (Math.round(Math.atan2(v, u) / (PI / 2)) + 4) % 4;
      const [along, across] = rotate(u, v, (-k * PI) / 2);
      return { k, along, across };
    }
    function hit(x, y) {
      const { k, along, across } = rayAt(x, y);
      const tip = star.r.x * (1 + star.lengths[k].x);
      if (hypot(along - tip, across - flex[k].x * star.r.x) < max(16, R * 0.115)) return true;
      return !!ctx && ctx.isPointInPath(starPath, (x * canvas.width) / W, (y * canvas.height) / H);
    }
    function rayPoint(i,u,v) {
      const angle=star.rotation+i*PI/2;
      const c=cos(angle)*star.r.x, s=sin(angle)*star.r.x;
      const t=deform(u,star.lengths[i].x);
      v+=weight(u)*flex[i].x;
      return [star.x.x+c*t-s*v,star.y.x+s*t+c*v];
    }
    function drawStar() {
      const path = new Path2D();
      for (let i = 0; i < 4; i++) {
        const point=(u,v)=>rayPoint(i,u,v);
        if (!i) path.moveTo(...point(0.273, -0.273));
        // Sample the flank using the same deformation as the pointer constraint.
        function flank(t, side) {
          const a = 1 - t;
          const u = 0.273 * a ** 3 + 3 * 0.411 * t * a * a + 3 * 0.743 * t * t * a + 0.927 * t ** 3;
          const v = 0.273 * a ** 3 + 3 * 0.135 * t * a * a + 3 * 0.104 * t * t * a + 0.065 * t ** 3;
          path.lineTo(...point(u, v * side));
        }
        for (let j = 1; j <= 44; j++) flank(j / 44, -1);
        path.bezierCurveTo(...point(0.98, -0.054), ...point(1, -0.038), ...point(1, 0));
        path.bezierCurveTo(...point(1, 0.038), ...point(0.98, 0.054), ...point(0.927, 0.065));
        for (let j = 43; j >= 0; j--) flank(j / 44, 1);
      }
      path.closePath();
      ctx.fillStyle = palette[5];
      ctx.fill(path);
      starPath = path;
    }
    function bend(dt) {
      const d = drag;
      const force = weight(d.u);
      if (!force) return;
      const axis = d.angle + (d.k * PI) / 2;
      const [mx, my] = rotate(d.x - d.startX, d.y - d.startY, -axis);
      // The direction is relative to the original centre, not the last pointer event.
      // Let the disc yield a little; track large jumps immediately to avoid flinging
      // the entire star behind the cursor during reversals.
      const x = d.startLength + (0.8 * mx) / star.r.x,
        y = (0.8 * my) / star.r.x;
      const distance = hypot(x, y);
      const goal = d.angle + force * Math.atan2(y, x);
      const delta = wrap(goal - star.angle.x);
      const speed = clamp(distance / 0.55, 0, 1);
      const limit = 0.21 + 2.91 * (1 - speed);
      if (abs(delta) > limit) {
        star.angle.x += delta - Math.sign(delta) * limit;
        star.angle.v = 0;
      }
      if (dt) star.angle.step(star.angle.x + speed * wrap(goal - star.angle.x), dt);
      const arm = star.lengths[d.k];
      const target = clamp(d.extension + force * (distance - d.startLength), -0.215, 3.2);
      const bound = clamp(arm.x, target - 0.24, target + 0.24);
      if (bound !== arm.x) {
        arm.x = bound;
        arm.v = 0;
      }
      if (dt) arm.step(target, dt);
      arm.x = clamp(arm.x, -0.254, 3.4);
    }
    // Rock the whole silhouette about the grabbed point. Shorten the angular
    // stroke as the ray stretches so the far tip doesn't swing too widely.
    function shake(dt, pull, speed) {
      const d = drag;
      if (reduced.matches || d.offset) {
        d.shake = 0;
        return;
      }
      const tension = pull / (pull + 0.095);
      const strength = tension * (0.78 + 0.22 * min(speed, 1));
      d.amplitude += (strength - d.amplitude) * (1 - Math.exp(-dt * 24));
      d.phase += TAU * dt * (5.6 + 3.1 * tension);
      const lever = hypot(deform(d.u, star.lengths[d.k].x), d.v);
      const wave = sin(d.phase) + 0.27 * sin(1.61 * d.phase);
      d.shake = (0.094 * d.amplitude * wave) / (1 + 0.85 * lever);
    }
    function pin() {
      // Solve for the centre AFTER every change of rotation or length.
      // Neither the held material point nor the pointer is spring filtered.
      const d = drag,
        a = star.rotation + (d.k * PI) / 2;
      if (d.offset) {
        star.x.x = d.x - d.offset[0];
        star.y.x = d.y - d.offset[1];
        return;
      }
      const [u, v] = rotate(deform(d.u, star.lengths[d.k].x), d.v + weight(d.u) * flex[d.k].x, a);
      star.x.x = d.x - u * star.r.x;
      star.y.x = d.y - v * star.r.x;
    }
    // A backward-facing star is drawn first, so the disc does the occlusion.
    let flight = null,
      behind = false;
    const wakeX = spring(24, 0.32),
      wakeY = spring(24, 0.32);
    const flex = Array.from({ length: 4 }, (_, i) => spring(26 + 2 * i, 0.28));
    const restX = demo ? -52/208 : -0.34,
      restY = demo ? 39/208 : 0.12;
    function paint() {
      const dx = globeX.x,
        dy = globeY.x;
      if (demo) return demo.draw(dx*R,dy*R,rayPoint);
      ctx.clearRect(0, 0, W, H);
      const x = cx + dx * R,
        y = cy + dy * R,
        r = R * (1 + 0.012 * sin(clock * 2.65));
      if (canvas.hasAttribute('data-target')) {
        ctx.beginPath();
        ctx.arc(x,y,r+5,0,TAU);
        ctx.strokeStyle=getComputedStyle(canvas).getPropertyValue('--rtw-accent').trim()||palette[2];
        ctx.lineWidth=3;
        ctx.stroke();
      }
      planetArt(x, y, r, dx, dy);
      // Clip only the portion of the star that is farther away than the sphere.
      // This lets a ray disappear progressively as it crosses the silhouette.
      if (flight && flight.z < 1) {
        const mask = new Path2D();
        mask.rect(0, 0, W, H);
        const slice = r * Math.sqrt(1 - max(0, flight.z) ** 2);
        mask.moveTo(x + slice, y);
        mask.arc(x, y, slice, 0, TAU);
        ctx.save();
        ctx.clip(mask, 'evenodd');
        drawStar();
        ctx.restore();
      } else drawStar();
    }
    function size(x,y,r) {
      // The logo can be hidden by responsive layouts or a collapsed panel.
      // Its spring and hit tests require a nonzero radius and backing store.
      if (!(r > 0 && innerWidth && innerHeight)) return;
      cx=x;cy=y;
      W = innerWidth;
      H = innerHeight;
      if(!demo){
        const ratio = min(devicePixelRatio, 3);
        if(canvas.width!==Math.round(W*ratio))canvas.width = Math.round(W * ratio);
        if(canvas.height!==Math.round(H*ratio))canvas.height = Math.round(H * ratio);
        ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
      }
      R = r;
      if (!drag && !flight) {
        star.x.x = cx + R * restX;
        star.y.x = cy + R * restY;
        star.r.x = demo ? 210 : R * 0.84;
        star.x.v = star.y.v = star.r.v = 0;
      }
      if (drag) pin();
      paint();
    }

    function launch(d, speed) {
      const ux = d.vx / speed,
        uy = d.vy / speed;
      const x = (star.x.x - cx) / R,
        y = (star.y.x - cy) / R;
      const span = 1.235;
      const phase = Math.asin(clamp((x * ux + y * uy) / span, -0.91, 0.91));
      const turns = speed > 9 ? 3 : speed > 5 ? 2 : 1;
      const end = TAU * turns + Math.asin((restX * ux + restY * uy) / span);
      const duration = 1.15 + 0.43 * turns;
      flight = {
        ux,
        uy,
        x,
        y,
        phase,
        end,
        span,
        duration,
        t: 0,
        r: star.r.x / R,
        angle: star.angle.x,
        yaw: theta,
        tilt: pitch,
        turns,
        tiltEnd: baseTilt + TAU * Math.round((pitch - baseTilt + uy * (end - phase) * 0.83) / TAU),
        spin: TAU * (ux - 0.43 * uy >= 0 ? 1 : -1) * turns,
      };
      star.x.v = star.y.v = star.r.v = star.angle.v = 0;
    }
    function orbit(dt) {
      const f = flight;
      f.t += dt;
      const t = min(1, f.t / f.duration);
      const progress = 1 - (1 - t) ** 1.85;
      const phase = f.phase + (f.end - f.phase) * progress;
      const z = cos(phase),
        s = sin(phase);
      const arrival = clamp((f.end - phase) / 1.38, 0, 1);
      const start = clamp((phase - f.phase) / 1.53, 0, 1);
      const out = start * start * (3 - 2 * start),
        inside = arrival * arrival * (3 - 2 * arrival);
      const arc = f.span * s;
      const normal = (-f.uy * restX + f.ux * restY) * z;
      const x = f.ux * arc - f.uy * normal,
        y = f.uy * arc + f.ux * normal;
      const depth = out * inside;
      star.x.x =
        cx + R * (x * depth + f.x * (1 - out) + restX * (1 - inside) + globeX.x * 0.46 * depth);
      star.y.x =
        cy + R * (y * depth + f.y * (1 - out) + restY * (1 - inside) + globeY.x * 0.46 * depth);
      const bound = min(1, min(W, H) / (4.58 * R));
      star.r.x = R * (f.r * (1 - out) + (0.649 + 0.16 * z) * depth * bound + 0.84 * (1 - inside));
      star.angle.x = f.angle + f.spin * progress - wrap(f.angle) * progress;
      f.z = 1.37 * (1 - depth + depth * z);
      behind = f.z < 0;
      theta = f.yaw + (phase - f.phase) * f.ux * 0.83 + 0.19 * f.t;
      pitch = f.tilt + (f.tiltEnd - f.tilt) * progress;
      if (t === 1) {
        pitchKick.x = baseTilt;
        pitchKick.v = 0;
        behind = false;
        flight = null;
        pitch = baseTilt;
        theta = wrap(theta);
        star.angle.x = 0;
        star.r.v = 1.36 * R;
        star.x.v = -0.62 * f.ux * R;
        star.y.v = -0.62 * f.uy * R;
      }
    }
    function animateArms(dt, vx, vy) {
      const centre = drag && drag.centre;
      const power = drag ? (centre ? 1 : 0.58) : 0;
      // Even a held displacement pulls gently on the remaining rays.
      const tension = drag ? clamp(hypot(drag.x - drag.startX, drag.y - drag.startY) / R, 0, 1.3) : 0;
      const tug = drag ? 0.115 / (1 + tension) : 0;
      const wake = [
        wakeX.step(
          clamp(-vx * 0.079 - (drag ? ((drag.x - drag.startX) / R) * tug : 0), -0.42, 0.42) * power,
          dt,
        ),
        wakeY.step(
          clamp(-vy * 0.079 - (drag ? ((drag.y - drag.startY) / R) * tug : 0), -0.42, 0.42) * power,
          dt,
        ),
      ];
      const held = drag && !centre ? drag.k : -1;
      const tight = held !== -1 ? clamp(star.lengths[held].x, 0, 1) : 0;
      for (let i = 0; i < 4; i++) {
        const [u, v] = rotate(...wake, -star.rotation - (i * PI) / 2);
        // Pull the tail out, squash the leading ray, bend both lateral rays.
        const len = star.lengths[i];
        if (i !== held) {
          const length = clamp(u * 0.86, -0.19, 0.41) - 0.088 * tight;
          len.step(length, dt);
          if (len.x < -0.235) {
            len.x = -0.235;
            len.v = abs(len.v) * 0.36;
          }
        }
        const bend = flex[i];
        bend.step(i === held ? 0 : clamp(v * 0.86, -0.29, 0.29), dt);
        bend.x = clamp(bend.x, -0.38, 0.38);
      }
    }
    function demonstrate(ts) {
      const t = reduced.matches ? 2 : clock % 3.4;
      const [x,y]=rayPoint(1,1,0);
      const event={pointerId:1,button:0,timeStamp:ts,clientX:x,clientY:y};
      if(t<.65 || t>2.35){
        if(drag)release({...event,type:'pointercancel'});
        const opacity=clamp((t-.15)*3,0,1);
        if(t<.65)demo.hand(x+110*(1-opacity),y+40*(1-opacity),opacity,false);
        else demo.hand(demo.x,demo.y,clamp((2.58-t)*5,0,1),false);
        return;
      }
      if(!drag)start(event);
      if(!drag)return;
      const u=clamp((t-.86)/1.07,0,1),p=u*u*(3-2*u);
      event.clientX=drag.startX+(demo.x-drag.startX)*p;
      event.clientY=drag.startY+(demo.y-drag.startY)*p;
      sample(event);
      demo.hand(event.clientX,event.clientY,1,true);
    }
    let still=false;
    function frame(ts) {
      if(demo && (document.hidden || demo.hidden || (still && reduced.matches))) {
        frameId=requestAnimationFrame(frame);
        return;
      }
      still=reduced.matches;
      if (!R) {
        frameId=requestAnimationFrame(frame);
        return;
      }
      const dt = prev ? clamp((ts - prev) / 1000, 0.0001, 0.05) : 0.016;
      prev = ts;
      if (!reduced.matches) clock += dt;
      if (demo) demonstrate(ts);
      const mx = drag ? (drag.x - drag.startX) / R : 0,
        my = drag ? (drag.y - drag.startY) / R : 0;
      const recent = drag ? Math.exp(-max(0, ts - drag.time - 16) / 46) : 0;
      const vx = drag ? drag.vx * recent : 0,
        vy = drag ? drag.vy * recent : 0;
      const pull = 0.37 / (1.9 + hypot(mx, my));
      const dx = globeX.step(pull * mx, dt),
        dy = globeY.step(pull * my, dt);
      const hx = pointer ? (pointer.x - cx) / R : 0,
        hy = pointer ? (pointer.y - cy) / R : 0;
      const hover = pointer && !reduced.matches ? clamp(1.75 - hypot(hx, hy), 0, 1) : 0;
      roll.step(drag ? dx * 0.6 : 0, dt);
      if (flight) orbit(dt);
      else {
        if (!reduced.matches && !drag) theta += dt * (0.19 + dx * 2.25);
        if (drag) {
          const amount = drag.centre ? 0.95 : 0.64;
          const [u, v] = rotate(mx, my, 0.21 - roll.x);
          const goal = drag.tilt + amount * v;
          pitchKick.step(goal, dt);
          pitch = pitchKick.x;
          theta = yawKick.step(drag.yaw + amount * u, dt) + drag.drift;
          if (!reduced.matches) drag.drift += dt * (0.19 + dx * 2.25);
          if (drag.centre) {
            const sway = clamp((vx - vy) * 0.024, -0.21, 0.21);
            star.angle.step(drag.angle + clamp(mx * 0.34 - my * 0.25, -0.98, 0.98) + sway, dt);
          } else bend(dt);
          shake(dt, hypot(mx, my), hypot(vx, vy));
        } else {
          pitch = pitchKick.step(baseTilt, dt);
          const a = 0.051 * sin(clock * 1.35) + hover * hx * 0.14;
          star.angle.step(star.angle.x + wrap(a - star.angle.x), dt);
          star.r.step(demo ? 210 : R * (0.838 + 0.042 * ((1 + cos(3.2 * clock)) / 2) ** 5), dt);
          star.x.step(cx + R * (restX + dx + 0.108 * hover * hx), dt);
          star.y.step(cy + R * (restY + dy + 0.116 * hover * hy + 0.015 * sin(clock * 1.7)), dt);
        }
      }
      animateArms(dt, vx, vy);
      if (drag) pin();
      paint();
      if (canvas && !drag)
        canvas.style.cursor =
          pointer && (hit(pointer.x, pointer.y) || hypot(hx, hy) < 1) ? 'grab' : 'default';
      frameId=requestAnimationFrame(frame);
    }
    function start(e) {
      if (!R || drag || e.button !== 0) return;
      const x = e.clientX,
        y = e.clientY;
      const onDisc = hypot(x - cx - globeX.x * R, y - cy - globeY.x * R) < R;
      const onStar = (!behind || !onDisc) && hit(x, y);
      if (!onStar && !onDisc) return;
      flight = null;
      behind = false;
      const { k, along, across } = rayAt(x, y);
      const extension = star.lengths[k].x;
      const u = originalDistance(along / star.r.x, extension);
      drag = {
        id: e.pointerId,
        x,
        y,
        startX: x,
        startY: y,
        k,
        u,
        v: across / star.r.x - weight(u) * flex[k].x,
        centre: !onStar || u < 0.38,
        angle: star.angle.x,
        amplitude: 0,
        phase: 0,
        shake: 0,
        startLength: along / star.r.x,
        extension,
        time: e.timeStamp,
        vx: 0,
        vy: 0,
        yaw: theta,
        tilt: pitch,
        drift: 0,
      };
      if (!onStar) drag.offset = [x - star.x.x, y - star.y.x];
      yawKick.x = theta;
      pitchKick.x = pitch;
      yawKick.v = pitchKick.v = 0;
      star.x.v = star.y.v = star.angle.v = star.r.v = star.lengths[k].v = 0;
      return true;
    };
    function sample(e) {
      const d = drag;
      const dx = e.clientX - d.x,
        dy = e.clientY - d.y;
      if (!dx && !dy) return;
      const elapsed = max(0.003, (e.timeStamp - d.time) * 0.001);
      const alpha = 1 - Math.exp(-elapsed / 0.042);
      d.vx += alpha * (dx / R / elapsed - d.vx);
      d.vy += alpha * (dy / R / elapsed - d.vy);
      d.x = e.clientX;
      d.y = e.clientY;
      d.time = e.timeStamp;
      if (!d.centre) bend(0);
      pin();
    }
    function move(e) {
      if (drag && drag.id !== e.pointerId) return;
      pointer = { x: e.clientX, y: e.clientY };
      if (!drag) return;
      sample(e);
      paint();
    };
    function leave() {
      pointer = null;
    }
    function release(e) {
      if (!drag || (e.pointerId !== undefined && e.pointerId !== drag.id)) return;
      const d = drag;
      if (e.type === 'pointerup') sample(e);
      const decay = Math.exp(-max(0, e.timeStamp - d.time - 30) / 48);
      d.vx *= decay;
      d.vy *= decay;
      const speed = hypot(d.vx, d.vy);
      const distance = hypot(d.x - d.startX, d.y - d.startY);
      star.angle.x = star.rotation;
      drag = null;
      pointer = null;
      if(canvas)canvas.style.cursor = 'default';
      pitchKick.x = baseTilt + wrap(pitch - baseTilt);
      pitchKick.v = clamp(d.vy, -5, 5) * 0.42;
      if (
        e.type === 'pointerup' &&
        !reduced.matches &&
        distance > R * 0.21 &&
        speed > (d.centre ? 2.05 : 4.4)
      ) {
        launch(d, speed);
        return;
      }
      if (!reduced.matches) {
        star.x.v = R * clamp(d.vx * 0.49, -2.6, 2.6);
        star.y.v = R * clamp(d.vy * 0.49, -2.6, 2.6);
        star.r.v = R * (distance < 4 ? 2.5 : 1.25);
        star.angle.v += distance < 4 ? 3 : clamp(d.vx - d.vy, -4, 4) * 0.35;
      }
    }

 function position(x,y,r){
 if(r!==R||W!==innerWidth||H!==innerHeight)size(x,y,r)
 else if(cx!==x||cy!==y){
 star.x.x+=x-cx;star.y.x+=y-cy;cx=x;cy=y;paint()
 }
 }
 if(demo)size(276,247,208);
 else size(innerWidth/2,innerHeight/2,min(innerWidth*.276,innerHeight*.292,350))
 frameId=requestAnimationFrame(frame)
 return {
   position, target(active){canvas.toggleAttribute("data-target",active);paint()}, start, move, release, leave,
   stop() { colors.disconnect(); cancelAnimationFrame(frameId); }
 };
}
