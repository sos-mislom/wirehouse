import { useWorkspace } from "../../app/WorkspaceContext";
import { OperationalMonitoring } from "./OperationalMonitoring";

/** Queues, integrations and server errors: a system page, not a personal setting. */
export function SystemStatus() {
  const { session } = useWorkspace();
  return (
    <section className="mvp-page system-status-page">
      <OperationalMonitoring token={session.token} page />
    </section>
  );
}
