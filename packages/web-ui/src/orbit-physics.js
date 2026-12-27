// Distances are in graph units. The viewport only exerts pressure near its edges.
const { min, max, hypot, abs, cos, sin, PI } = Math;
export function populate(nodes, size, logo) {
  const inner = max(logo + size * .95, 1.82 * size);
  const spacing = 1.29 * size;
  const rings = [inner];
  const capacity = radius => Math.floor(2 * PI * radius / spacing);
  let slots = capacity(inner);
  while (slots < nodes.length) {
    rings.push(rings.at(-1) + spacing);
    slots += capacity(rings.at(-1));
  }
  let index = 0;
  for (const radius of rings) {
    const count = Math.round((nodes.length - index) * capacity(radius) / slots);
    slots -= capacity(radius);
    for (let j = 0; j < count; j++) {
      const n = nodes[index++];
      const angle = 2 * PI * (j + .36) / count;
      const d = hypot(n.x, n.y);
      const angleX = d ? n.x / d : cos(angle);
      const angleY = d ? n.y / d : sin(angle);
      Object.assign(n,{ radius, x: angleX * radius, y: angleY * radius, vx: 0, vy: 0 });
    }
  }
}

export function step(nodes, size, logo, {width, height, zoom, px, py}, held) {
  // Ease off as the user deliberately pans away. Otherwise the graph would
  // follow the camera, making it impossible to move it out of the way.
  const pressure = max(0, 1 - 2 * max(abs(px)/width, abs(py)/height));
  const halfW = width / (2 * zoom), halfH = height / (2 * zoom);
  const gap = .065 * size;
  const edge = (x, half, inset) => max(0, inset-half-x) - max(0, inset-half+x);
  for (const n of nodes) {
    if (n === held) continue;
    const d = hypot(n.x,n.y);
    const radial = (n.radius - d)*.037 + max(0, logo+n.r+2*gap+(n.y<0?n.label:0)-d)*.44;
    n.vx += radial * (d ? n.x/d : 1);
    n.vy += radial * (d ? n.y/d : 0);
    for (const other of nodes) {
      if (n === other) continue;
      const dx = n.x - other.x, dy = n.y - other.y;
      const distance = hypot(dx,dy);
      const overlap = min(n.width+other.width+gap-abs(dx), n.r+other.r+n.label+2*gap-abs(dy));
      const push = size*.019 / (.08+(distance/size)**2) + max(0,overlap)*.36;
      n.vx += push * (distance ? dx/distance : n.i < other.i ? 1 : -1);
      n.vy += push * (distance ? dy/distance : 0);
    }
    // Soft rather than hard walls. Crowding can outweigh the spring.
    n.vx += pressure * .26 * edge(n.x+px/zoom,halfW,n.width+gap*2);
    n.vy += pressure * .26 * edge(n.y+py/zoom+n.label/2,halfH,n.r+n.label/2+gap*2.6);
  }
  for (const n of nodes) {
    if (n === held) continue;
    n.x += n.vx *= .73;
    n.y += n.vy *= .73;
  }
}

// Project onto the union of valid camera positions, including the corners
// where a bounding box alone would leave an entirely empty viewport.
export function constrain(nodes, logo, width, height, zoom, x, y) {
  let best = Infinity, px = x, py = y;
  const consider = (cx,cy,r) => {
    const margin = min(22, r*zoom*.55, width*.27, height*.27);
    const w = width/2-margin, h = height/2-margin;
    const dx = cx*zoom+x, dy = cy*zoom+y;
    const sx = max(-w,min(w,dx))-dx, sy = max(-h,min(h,dy))-dy;
    const cost = sx*sx + sy*sy;
    if (cost < best) {
      best = cost;
      px = x+sx;
      py = y+sy;
    }
  };
  consider(0,0,logo);
  for (const n of nodes) {
    if (!best) break;
    consider(n.x,n.y,n.r);
  }
  return {px,py};
}
