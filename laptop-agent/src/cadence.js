// How long to wait before the next lost-mode location report.
//
// You pick an interval in the dashboard (say 5 minutes). The device adapts:
//  * moving (more than ~200 m since the last report): twice as often, so
//    the trail keeps up with it; never more than once a minute;
//  * staying put: the 1st still report keeps the interval, the 2nd doubles
//    it, the 3rd and later quadruple it: nothing new to learn, so save power;
//  * battery at or below 20%: half as often; at or below 10%: a quarter.
//    A device that reports less often keeps reporting for longer;
//  * never more than 4 times your interval, whatever the combination.
//
// The Android app has the same rules in Cadence.kt.

export const MOVED_METERS = 200;
const MIN_SECONDS = 60;

export function nextLocationDelay({ intervalSeconds, previous, current, batteryPercent, stillCount = 0 }) {
  let factor = 1;
  let still = stillCount;
  if (current) {
    const threshold = Math.max(MOVED_METERS, current.accuracyMeters ?? 0); // a vague fix "moving" is just noise
    const moved = !previous || distanceMeters(previous, current) > threshold;
    if (moved) {
      still = 0;
      factor = previous ? 0.5 : 1; // the first report after lost mode starts has nothing to compare with
    } else {
      still += 1;
      factor = 2 ** Math.min(still - 1, 2);
    }
  }
  if (batteryPercent != null) {
    if (batteryPercent <= 10) factor *= 4;
    else if (batteryPercent <= 20) factor *= 2;
  }
  // The server only allows intervals of 60 s or more, so the two limits never cross.
  const delaySeconds = Math.round(Math.min(Math.max(intervalSeconds * factor, MIN_SECONDS), intervalSeconds * 4));
  return { delaySeconds, stillCount: still };
}

// Great-circle distance (haversine formula), in metres.
export function distanceMeters(a, b) {
  const R = 6_371_000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
