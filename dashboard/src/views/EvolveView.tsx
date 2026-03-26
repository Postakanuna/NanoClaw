import './PlaceholderView.css';

export default function EvolveView() {
  return (
    <div className="placeholder-view">
      <div className="pv-box">
        <span className="pv-badge">EVOLVE</span>
        <h2 className="pv-title">Configure · Learn · Metrics</h2>
        <p className="pv-desc">
          Tune agent configuration, review memory annotations,
          and run the Analyst Agent for retrospective insights.
        </p>
        <div className="pv-stages">
          <div className="pv-stage">Stage 11 — Configure + Learn</div>
          <div className="pv-stage">Stage 12 — Analyst Agent (50+ tasks)</div>
        </div>
      </div>
    </div>
  );
}
