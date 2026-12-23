/**
 * Signing the iPhone app in with Google ends on the website's own page, because that's the only address Google may return to.
 * This goes on to the app, which has kept a secret to finish with. It runs before anything else reads the address.
 */
const KEY = "openmarks.iphone";
export const leaving = !PHONE && location.pathname === "/" && !location.hash && (() => {
  let trip: { secret: string } | null = null;
  try { trip = JSON.parse(localStorage.getItem(KEY) ?? "null") as typeof trip; } catch { /* storage is off, so there's no trip */ }
  if (!trip) return false;
  const { secret } = trip as { secret: string };
  const outcome = new URLSearchParams(location.search).get("google");
  if (outcome) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify({ secret, back: true }));
  location.replace(outcome ? `/app/?google=${encodeURIComponent(outcome)}` : "/app/");
  return true;
})();
