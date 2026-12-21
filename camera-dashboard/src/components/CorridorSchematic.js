import React, { useMemo } from 'react';
import { camRoute, camTitle, flow } from '../util';
import RouteShield from './RouteShield';

/** Deterministic map placement along the Fresno County I-5 / SR-99 / SR-41 / SR-180 schematic. */
function nodeCoords(cam, indexInRoute) {
  const r = camRoute(cam);
  const code = r?.code || 'OTHER';
  const step = indexInRoute * 56;
  if (code === 'I-5') {
    return { x: 38, y: Math.min(312, 92 + step), stroke: 'var(--shield-interstate)' };
  }
  if (code === 'SR-99') {
    return { x: 86, y: Math.min(312, 138 + step), stroke: 'var(--shield-state)' };
  }
  if (code === 'SR-41') {
    return { x: 122, y: Math.min(312, 98 + step), stroke: 'var(--shield-state)' };
  }
  if (code === 'SR-180') {
    return { x: Math.min(148, 96 + indexInRoute * 34), y: 232, stroke: 'var(--shield-state)' };
  }
  return { x: 86, y: Math.min(324, 260 + step * 0.5), stroke: 'var(--ink-2)' };
}

function shortPointName(cam) {
  const t = camTitle(cam);
  return t.replace(/^(I|SR|US)-\d+\s+(at\s+|s\/o\s+|n\/o\s+|e\/o\s+|w\/o\s+)?/i, '');
}

/**
 * Interactive Swiss Transit Atlas schematic map of Fresno County highway corridors
 * paired with a clickable tabular live metrics index.
 */
export default function CorridorSchematic({
  cameras,
  selectedId,
  onSelect,
  settings,
  routeFilter,
  onClearFilter,
}) {
  const placed = useMemo(() => {
    const counts = new Map();
    return cameras.map((cam) => {
      const code = camRoute(cam)?.code || 'OTHER';
      const idx = counts.get(code) || 0;
      counts.set(code, idx + 1);
      const pos = nodeCoords(cam, idx);
      const fl = flow(cam.status === 'online' ? cam.latest_vehicle_count : null, settings);
      return { cam, route: camRoute(cam), pos, flow: fl };
    });
  }, [cameras, settings]);

  return (
    <section className="card corridor-card" aria-labelledby="corridor-h">
      <div className="corridor-head">
        <div>
          <h2 id="corridor-h">Corridor schematic</h2>
          <p className="muted small">
            {routeFilter ? `Filtered to ${routeFilter}` : 'Fresno District 6 junctions'}
          </p>
        </div>
        {routeFilter ? (
          <button type="button" className="link-btn" onClick={onClearFilter}>
            Show all
          </button>
        ) : (
          <a href="#/cameras" className="small">Catalog</a>
        )}
      </div>

      <div className="corridor-split">
        <div className="corridor-map-wrap">
          <svg
            className="corridor-svg"
            viewBox="0 0 168 356"
            role="img"
            aria-label="Interactive Fresno highway corridor schematic diagram"
          >
            {/* Subtle Swiss architectural grid */}
            {[72, 144, 216, 288].map((y) => (
              <line
                key={y}
                x1="8"
                y1={y}
                x2="160"
                y2={y}
                stroke="var(--line)"
                strokeWidth="1"
              />
            ))}

            {/* I-5 Western Interstate Spine */}
            <path
              d="M 38 28 L 38 326"
              fill="none"
              stroke="var(--shield-interstate)"
              strokeWidth="4.5"
              strokeLinecap="round"
              opacity="0.32"
            />
            <path
              d="M 38 28 L 38 326"
              fill="none"
              stroke="var(--shield-interstate)"
              strokeWidth="1.5"
            />

            {/* SR-99 Central Valley Diagonal-to-Spine */}
            <path
              d="M 62 28 C 72 86 86 116 86 176 L 86 326"
              fill="none"
              stroke="var(--shield-state)"
              strokeWidth="4.5"
              strokeLinecap="round"
              opacity="0.32"
            />
            <path
              d="M 62 28 C 72 86 86 116 86 176 L 86 326"
              fill="none"
              stroke="var(--shield-state)"
              strokeWidth="1.5"
            />

            {/* SR-41 North-South Fresno Urban Corridor */}
            <path
              d="M 122 28 L 122 204 C 122 240 100 258 86 274"
              fill="none"
              stroke="var(--shield-state)"
              strokeWidth="4"
              strokeLinecap="round"
              opacity="0.28"
            />
            <path
              d="M 122 28 L 122 204 C 122 240 100 258 86 274"
              fill="none"
              stroke="var(--shield-state)"
              strokeWidth="1.5"
            />

            {/* SR-180 East-West Crosstown */}
            <path
              d="M 38 232 L 154 232"
              fill="none"
              stroke="var(--shield-state)"
              strokeWidth="3.5"
              strokeLinecap="round"
              opacity="0.25"
            />
            <path
              d="M 38 232 L 154 232"
              fill="none"
              stroke="var(--shield-state)"
              strokeWidth="1.2"
            />

            {/* Route header labels */}
            <g fontFamily="var(--font-mono)" fontSize="9.5" fontWeight="700">
              <rect x="23" y="10" width="30" height="16" rx="3" fill="var(--shield-interstate)" />
              <text x="38" y="21.5" textAnchor="middle" fill="var(--shield-ink)">I-5</text>

              <rect x="46" y="10" width="34" height="16" rx="3" fill="var(--shield-state)" />
              <text x="63" y="21.5" textAnchor="middle" fill="var(--shield-ink)">SR99</text>

              <rect x="105" y="10" width="34" height="16" rx="3" fill="var(--shield-state)" />
              <text x="122" y="21.5" textAnchor="middle" fill="var(--shield-ink)">SR41</text>

              <text x="152" y="224" textAnchor="end" fill="var(--muted)" fontSize="8.5">SR-180</text>
              <text x="14" y="346" fill="var(--muted)" fontSize="8.5">FRESNO BASIN</text>
            </g>

            {/* Interactive camera station nodes */}
            {placed.map(({ cam, pos, flow: fl }) => {
              const isSelected = cam.id === selectedId;
              const nodeColor =
                cam.status !== 'online'
                  ? 'var(--bad)'
                  : fl.key === 'jam'
                    ? 'var(--bad)'
                    : fl.key === 'heavy'
                      ? 'var(--warn)'
                      : 'var(--good)';
              return (
                <g
                  key={cam.id}
                  className="corridor-node"
                  role="button"
                  tabIndex={0}
                  aria-label={`Select ${camTitle(cam)}`}
                  onClick={() => onSelect(cam.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelect(cam.id);
                    }
                  }}
                >
                  {isSelected && (
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r="12"
                      fill="var(--accent-soft)"
                      stroke="var(--accent)"
                      strokeWidth="2"
                    />
                  )}
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={isSelected ? '6.5' : '5.5'}
                    fill="var(--surface)"
                    stroke={isSelected ? 'var(--accent)' : nodeColor}
                    strokeWidth="2.5"
                  />
                  <title>
                    {camTitle(cam)} — {cam.latest_vehicle_count ?? 0} vehicles ({fl.label})
                  </title>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="corridor-table-wrap">
          <table className="corridor-table">
            <thead>
              <tr>
                <th>Point</th>
                <th className="num">Veh</th>
                <th className="num">Flow</th>
              </tr>
            </thead>
            <tbody>
              {placed.map(({ cam, route, flow: fl }) => {
                const isSelected = cam.id === selectedId;
                const tone =
                  cam.status !== 'online'
                    ? 'state-bad'
                    : fl.key === 'jam'
                      ? 'state-jam'
                      : fl.key === 'heavy'
                        ? 'state-heavy'
                        : 'state-normal';
                return (
                  <tr
                    key={cam.id}
                    className={`corridor-row${isSelected ? ' on' : ''}`}
                    onClick={() => onSelect(cam.id)}
                  >
                    <td>
                      <div className="corridor-point">
                        {route && <RouteShield route={route} size="sm" />}
                        <span title={camTitle(cam)}>{shortPointName(cam)}</span>
                      </div>
                    </td>
                    <td className="num">
                      {cam.status === 'online' ? cam.latest_vehicle_count ?? '—' : '—'}
                    </td>
                    <td className="num">
                      <span className={`state-text ${tone}`}>
                        {cam.status !== 'online'
                          ? 'Offline'
                          : fl.key === 'jam'
                            ? 'Jam'
                            : fl.key === 'heavy'
                              ? 'Heavy'
                              : 'Clear'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="corridor-foot">
        <span>Click any junction or row to switch monitor</span>
        <span className="mono">{cameras.length} feeds</span>
      </div>
    </section>
  );
}
