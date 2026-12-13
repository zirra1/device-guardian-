import { useState } from "react";
import { useAuth } from "../auth.jsx";
import { usePolling } from "../hooks.js";
import { WARNING_EVENTS } from "../format.js";
import { Alert, ErrorBox, Spinner } from "../components/ui.jsx";
import { EventList } from "./DeviceDetail.jsx";

const PAGE = 50;

export default function Activity() {
  const { api } = useAuth();
  const [older, setOlder] = useState([]);
  const [moreError, setMoreError] = useState(null);
  const [hasMore, setHasMore] = useState(true);

  const { data, error, loading } = usePolling(async () => {
    const [{ events }, { devices }] = await Promise.all([
      api(`/api/events?limit=${PAGE}`),
      api("/api/devices?includeRevoked=true"),
    ]);
    return { events, deviceNames: Object.fromEntries(devices.map((d) => [d.id, d.name])) };
  }, 30_000);

  if (loading) return <Spinner />;
  const events = [...(data?.events ?? []), ...older.filter((o) => !data?.events.some((e) => e.id === o.id))];
  const warnings = events.filter((e) => WARNING_EVENTS.has(e.type) && Date.now() - new Date(e.createdAt) < 7 * 86_400_000);

  // "Load older" pages backwards using the oldest event's timestamp.
  async function loadOlder() {
    setMoreError(null);
    try {
      const before = events[events.length - 1].createdAt;
      const { events: page } = await api(`/api/events?limit=${PAGE}&before=${encodeURIComponent(before)}`);
      setOlder((o) => [...o, ...page]);
      setHasMore(page.length === PAGE);
    } catch (err) {
      setMoreError(err);
    }
  }

  return (
    <>
      <div className="page-header">
        <h1>Activity</h1>
      </div>
      <ErrorBox error={error} />
      {warnings.length > 0 && (
        <Alert type="warning">
          {warnings.length} security event{warnings.length === 1 ? "" : "s"} in the last 7 days (failed logins, wrong codes,
          sign-up attempts with your email…). If they weren't you, change your password and sign out everywhere on the
          Account page.
        </Alert>
      )}
      <section className="card">
        <EventList events={events} deviceNames={data?.deviceNames} />
        <ErrorBox error={moreError} />
        {hasMore && events.length >= PAGE && (
          <button className="button-secondary" onClick={loadOlder}>
            Load older
          </button>
        )}
      </section>
    </>
  );
}
