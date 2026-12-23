/** Shown when the app's page is opened in a browser, because iOS only keeps things for good once it's on the Home Screen. */
export function Install() {
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return (
    <main className="sign-in">
      <section className="form">
        <h1><img src="/icon.svg" alt="" width={44} height={44} />OpenMarks</h1>
        {apple ? (
          <>
            <p>Put OpenMarks on your Home Screen, and your marks and downloaded maps work without a connection.</p>
            <ol className="steps">
              <li>Tap Safari's <b>Share</b> button <ShareIcon />. On some iPhones it's behind the <b>⋯</b> button.</li>
              <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
              <li>Open OpenMarks from its new icon and sign in there.</li>
            </ol>
            <p className="hint">If you don't see Add to Home Screen, open this page in Safari. Needs iOS 16.4 or newer.</p>
          </>
        ) : <p>This page is for putting OpenMarks on an iPhone or iPad. Open it there in Safari.</p>}
        <a className="btn" href="/">Use the website instead</a>
      </section>
    </main>
  );
}
const ShareIcon = () => <svg className="icon inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 6.500 12 3l4 3.500M8 10H6v11h12V10h-2" /></svg>;
/** Tests set the second one, because no browser but Apple's can be put on a Home Screen that way. */
export const onHomeScreen = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true || localStorage.getItem("openmarks.test-home-screen") !== null;
