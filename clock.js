// Repeating timer that keeps its rate while the page is hidden.
// Chrome runs page timers at most once a second when the tab is in the background or the window is
// minimized or fully covered. The Arduino stops after 1 s without a line (watchdog), so the heartbeat and
// the guitar commands must not depend on page timers. Timers inside a dedicated Worker are not slowed down.
// Falls back to a page timer if the Worker cannot start.
export function every(ms, callback) {
  let stopped = false, stop = () => {};
  const fallback = () => { const id = setInterval(callback, ms); stop = () => clearInterval(id); };
  try {
    const worker = new Worker(new URL('./clock-worker.js', import.meta.url));
    worker.onmessage = () => { if (!stopped) callback(); };
    worker.onerror = () => { worker.terminate(); if (!stopped) fallback(); };
    worker.postMessage(ms);
    stop = () => worker.terminate();
  } catch { fallback(); }
  return () => { stopped = true; stop(); };
}
