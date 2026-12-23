// One stroke weight for every icon: 1.6px on a 20px grid.
import type { SVGProps } from 'react';

const base = (p: SVGProps<SVGSVGElement>) => ({
  width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, ...p,
});

/** Brand mark: three oracle ticks meeting at the finishing post. */
export function Mark(p: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base({ width: 22, height: 22, viewBox: '0 0 24 24', ...p })}>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5" fill="var(--accent)" stroke="none" />
      <path d="M7 6.5v11M12 8.5v9M17 5v12.5" stroke="var(--on-accent)" strokeWidth="2" />
      <path d="M4.5 17.5h15" stroke="var(--on-accent)" strokeWidth="2" />
    </svg>
  );
}

export const External = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base({ width: 12, height: 12, ...p })}><path d="M8 4H4.5A1.5 1.5 0 0 0 3 5.5v10A1.5 1.5 0 0 0 4.5 17h10a1.5 1.5 0 0 0 1.5-1.5V12M11 3h6v6M17 3l-8 8" /></svg>
);

export const Check = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M4 10.5l4 4 8-9" /></svg>
);

export const Alert = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M10 3l8 14H2L10 3zM10 8.5v3.5M10 14.6v.1" /></svg>
);

export const Plus = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M10 4v12M4 10h12" /></svg>
);

export const Clock = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><circle cx="10" cy="10" r="7" /><path d="M10 6v4l2.5 2.5" /></svg>
);

export const Close = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base({ width: 14, height: 14, ...p })}><path d="M5 5l10 10M15 5L5 15" /></svg>
);
