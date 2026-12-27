import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { layers } from './logoPaths';

const coordinates = (path: string) => path.match(/-?[\d.]+/g)!.map(Number);
const round = (value: number) => +value.toFixed(2);
const shapes = layers.map(({ id, flat, full }) => ({ id, start: coordinates(flat), full }));

// Project the same contour around the visible hemisphere. Both copies keep
// identical path commands at the limb so SVG can interpolate between frames.
function rotation(path: string, band: number) {
  const data = coordinates(path.split('L')[0]);
  const height = [188, 151, 121][band], base = [308, 321, 350][band];
  const contour: number[][] = [];
  for (let i = 0; i < data.length; i += 6) {
    if (![0, 2].includes((i / 6) % 5)) continue;
    const angle = Math.asin(Math.max(-1, Math.min(1, (data[i] - 276) / 212)));
    contour.push([angle, data[i + 1] - base + height * Math.cos(angle)]);
  }
  contour[0] = [-Math.PI / 2, 0];
  contour[contour.length - 1] = [Math.PI / 2, 0];
  function tangent(a: number[], b: number[], c: number[]) {
    const left = Math.hypot(a[0] - b[0], a[1] - b[1]), right = Math.hypot(c[0] - b[0], c[1] - b[1]);
    return b.map((_, i) => (c[i] - a[i]) * .39 * Math.min(left, right) / (left + right || 1));
  }
  function frame(step: number) {
    const points: number[][] = [];
    for (const offset of [-1, 0]) {
      for (const [i, [angle, y]] of contour.entries()) {
        if (!offset && !i) continue;
        const u = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, angle + (offset + step) * Math.PI));
        const cos = Math.cos(u);
        const weight = Math.min(1, Math.cos(angle) * 3.2) * Math.min(1, cos * 3.2);
        points.push([276 + 212 * Math.sin(u), base - height * cos + y * weight]);
      }
    }
    const curve: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1], q = points[i];
      const l = tangent(points[i - 2] || p, p, q), r = tangent(p, q, points[i + 1] || q);
      curve.push(p[0] + l[0], p[1] + l[1], q[0] - r[0], q[1] - r[1], ...q);
    }
    return 'M64 ' + base + 'C' + curve.map(v => +v.toFixed(1)).join(' ') + 'L490 490H60Z';
  }
  return Array.from({length: 41}, (_, i) => frame(i / 40)).join(';');
}

function shape(
  {id, start, full}: typeof shapes[number],
  detail: number,
  motion: boolean,
  jump: React.RefObject<SVGAnimateElement | null>,
) {
  function draw(level: number) {
    let i = 0;
    return full.replace(/-?[\d.]+/g, value => String(round(start[i++] * (1 - level) + Number(value) * level)));
  }
  const d = draw(detail);
  const fill = ['shadow', 'low', 'middle', 'high', 'star'][id];
  return <path key={id} d={d} fill={`var(--rtw-logo-${fill})`}>
    {motion && (id === 4
      ? <animate ref={jump} attributeName="d" begin="indefinite" dur="0.9s" calcMode="spline"
          keyTimes="0;0.065;0.174;0.285;0.38;0.56;0.76;1" keySplines={Array(7).fill('.37 0 .32 1').join(';')}
          values={[0,.04,-.335,-.035,-.215,.02,0,0].map(x => draw(detail + x)).join(';')}/>
      : <animate attributeName="d" dur="9.6s" repeatCount="indefinite" values={rotation(d, 2 - id)}/>)}
  </path>;
}

export const Logo = memo(function Logo({className = '', flat = false}: {className?: string; flat?: boolean}) {
  const ref = useRef<SVGSVGElement>(null);
  const jump = useRef<SVGAnimateElement>(null);
  const clip = useId();
  const [detail, setDetail] = useState(0);
  const [motion, setMotion] = useState(false);
  useEffect(() => {
    if(flat)return;
    const node = ref.current!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const resize = new ResizeObserver(([entry]) => {
      const {width, height} = entry.contentRect;
      setDetail(Math.max(0, Math.min(1, (Math.min(width, height) - 24) / 168)));
    });
    resize.observe(node);
    const clickTarget = node.closest('button') ?? node;
    const playJump = () => jump.current?.beginElement();
    const update = () => setMotion(!reduced.matches && !document.hidden);
    update();
    clickTarget.addEventListener('click', playJump);
    document.addEventListener('visibilitychange', update);
    reduced.addEventListener('change', update);
    return () => {
      resize.disconnect();
      clickTarget.removeEventListener('click', playJump);
      document.removeEventListener('visibilitychange', update);
      reduced.removeEventListener('change', update);
    };
  }, [flat]);
  const paths = useMemo(() => shapes.map(layer => shape(layer, flat ? 0 : detail, !flat && motion, jump)), [detail, motion, flat]);
  return <svg className={`rtw-logo ${className}`} ref={ref} viewBox="0 0 512 512" aria-hidden="true">
    <defs><clipPath id={clip}><circle cx="276" cy="247" r="208"/></clipPath></defs>
    <g clipPath={`url(#${clip})`}>
      <rect width="512" height="512" fill="var(--rtw-logo-star)"/>
      <circle cx="276" cy="270" r="210" fill="var(--rtw-logo-high)"/>
      {paths.slice(0, 3)}
    </g>
    {paths[3]}
  </svg>;
});
