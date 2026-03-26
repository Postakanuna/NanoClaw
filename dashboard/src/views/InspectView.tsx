import './PlaceholderView.css';

export default function InspectView() {
  return (
    <div className="placeholder-view">
      <div className="pv-box">
        <span className="pv-badge">INSPECT</span>
        <h2 className="pv-title">Task Case View</h2>
        <p className="pv-desc">
          Browse and replay individual task executions — events, decisions,
          memory recalls, tool calls, and sub-agent chains.
        </p>
        <div className="pv-stages">
          <div className="pv-stage">Stage 10 — Task Case + Replay Player</div>
        </div>
      </div>
    </div>
  );
}
