import AgentStatus from '../components/AgentStatus';
import LiveFeed from '../components/LiveFeed';
import StatsBar from '../components/StatsBar';
import TaskFeed from '../components/TaskFeed';
import './SystemView.css';

export default function SystemView() {
  return (
    <div className="system-view">
      <aside className="sys-left">
        <AgentStatus />
        <StatsBar />
      </aside>

      <div className="sys-center">
        <LiveFeed />
      </div>

      <aside className="sys-right">
        <TaskFeed />
      </aside>
    </div>
  );
}
