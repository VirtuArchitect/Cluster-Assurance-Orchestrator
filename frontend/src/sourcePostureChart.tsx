import React from "react";
import type { MonitoringReport } from "./monitoring";
import { sourceTrafficLight } from "./operational";

/** Each segment counts monitoring sources, never infrastructure health. */
export function SourcePostureChart({ report }: { report: MonitoringReport | null }) {
  const segments = sourceTrafficLight(report);
  const total = segments.reduce((sum, segment) => sum + segment.count, 0);
  return <figure className="source-posture-chart" aria-label="PE and PC source alert posture distribution">
    <figcaption>Source alert posture</figcaption>
    <div className="posture-bar" aria-hidden="true">{segments.filter(s=>s.count).map(s=><span key={s.key} className={`posture-${s.key}`} style={{flex:s.count}}>{s.count}</span>)}</div>
    <p>{total} monitoring sources · grey means unmonitored or unknown</p>
    <ul>{segments.map(segment => <li key={segment.key}><span className={`posture-dot posture-${segment.key}`} aria-hidden="true" /><span>{segment.label}</span><strong>{segment.count}</strong></li>)}</ul>
    <p>PE and PC sources, not incident counts. Green means no critical/warning alerts in fresh evidence; it does not establish cluster health or completed recovery.</p>
  </figure>;
}
