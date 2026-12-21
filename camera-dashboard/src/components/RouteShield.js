import React from 'react';

/**
 * Authentic California highway route shields (Interstate blue/red shield vs. CA State Route green spade)
 * rendered as crisp inline SVGs for the Swiss Transit Atlas interface.
 */
export default function RouteShield({ route, size = 'md' }) {
  if (!route) return null;
  const parsed =
    typeof route === 'string'
      ? (() => {
          const m = /^(I|SR|US)-?(\d+)$/i.exec(route.trim());
          if (!m) return { code: route, num: route, kind: 'state' };
          return {
            code: `${m[1].toUpperCase()}-${m[2]}`,
            num: m[2],
            kind: m[1].toUpperCase() === 'I' ? 'interstate' : 'state',
          };
        })()
      : route;

  const h = size === 'lg' ? 30 : size === 'sm' ? 20 : 24;
  const w = Math.round(h * 1.05);

  if (parsed.kind === 'interstate') {
    return (
      <svg
        className="route-shield"
        width={w}
        height={h}
        viewBox="0 0 32 30"
        role="img"
        aria-label={`Interstate ${parsed.num}`}
      >
        <path
          d="M4 3 C9 5 23 5 28 3 L30 9 C30 19 24 26 16 29 C8 26 2 19 2 9 Z"
          fill="var(--shield-interstate)"
          stroke="var(--surface)"
          strokeWidth="1.4"
        />
        <path
          d="M4 3 C9 5 23 5 28 3 L29.4 7.8 L2.6 7.8 Z"
          fill="var(--shield-interstate-cap)"
        />
        <text
          x="16"
          y="21.5"
          textAnchor="middle"
          fill="var(--shield-ink)"
          fontFamily="var(--font-display)"
          fontWeight="800"
          fontSize={parsed.num.length > 2 ? '11' : '13.5'}
        >
          {parsed.num}
        </text>
      </svg>
    );
  }

  return (
    <svg
      className="route-shield"
      width={w}
      height={h}
      viewBox="0 0 32 30"
      role="img"
      aria-label={`State Route ${parsed.num}`}
    >
      <path
        d="M16 1.5 C21 5 27 6 29 12 C30 20 26 27.5 16 28.5 C6 27.5 2 20 3 12 C5 6 11 5 16 1.5 Z"
        fill="var(--shield-state)"
        stroke="var(--surface)"
        strokeWidth="1.4"
      />
      <text
        x="16"
        y="21"
        textAnchor="middle"
        fill="var(--shield-ink)"
        fontFamily="var(--font-display)"
        fontWeight="800"
        fontSize={parsed.num.length > 2 ? '10.5' : '13'}
      >
        {parsed.num}
      </text>
    </svg>
  );
}
