import { useCallback, useEffect, useRef, useState } from "react";

// Loads data with `load()`, re-runs it every `intervalMs` (if given), and
// exposes { data, error, loading, reload }. Polling pauses while the browser
// tab is hidden, so a forgotten tab doesn't keep hitting the server.
export function usePolling(load, intervalMs) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    if (!intervalMs) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, reload]);

  return { data, error, loading, reload };
}
