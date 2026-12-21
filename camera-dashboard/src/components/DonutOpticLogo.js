import React from 'react';

/**
 * Active Donut optic emblem (logo-donut-optic.svg):
 * deep espresso ground (#17120f), warm cream lens torus (#f6ece2),
 * and signature rose-pink optical arc (#ff9ec0).
 */
export default function DonutOpticLogo({ size = 28, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="14"
        fill="#17120f"
        stroke="#3d312a"
        strokeWidth="2.2"
      />
      <circle cx="32" cy="32" r="21" stroke="#3d312a" strokeWidth="1.25" />
      <circle cx="32" cy="32" r="15.5" stroke="#f6ece2" strokeWidth="7.5" />
      <circle
        cx="32"
        cy="32"
        r="9.5"
        stroke="#b9a99c"
        strokeWidth="1.25"
        strokeOpacity="0.55"
      />
      <path
        d="M 21.04 21.04 A 15.5 15.5 0 0 1 46.8 27.5"
        stroke="#ff9ec0"
        strokeWidth="7.5"
        strokeLinecap="round"
      />
      <circle cx="43.5" cy="21" r="2.2" fill="#f6ece2" />
    </svg>
  );
}
