# OpenMarks for Android

The same interface as the website, inside an app that works without a connection. Marks, collections, photos, documents and place names are always on the phone. Charts are there for the areas you download, and for places you've looked at while connected.

The website is the master copy. Changes made on the phone are kept there until it's in reach, then sent. Different edits to the same mark are combined. Where both changed the same thing, the website's version is kept and the app tells you what yours was. `docs/sync.md` has the details.

The arrow button shows where you are. It uses the phone's own receiver, so it works without a connection, and it is off while the app is in the background. Navigating to a mark uses the same position and keeps the screen on, so the phone uses more battery.

You sign in once, with a username and password or with Google. Google sign-in opens the website in the phone's browser, because Google refuses to work inside apps. The phone stays signed in until you sign out on it, sign it out from the website's account menu, or change your password.

The app looks for a newer version on the website it's signed in to, and offers to install it. It checks the download first, and Android only accepts one signed with the same key. Marks, unsent changes and downloaded maps stay on the phone. The first time, Android asks for permission for OpenMarks to install apps.

## Build it

Needs the Android SDK (platform 36), JDK 21 and Gradle 9.6 or newer.

```sh
npm ci && npm run build:phone     # VITE_SITE=https://marks.example.com fills in the address on the sign-in page
cd android && gradle testDebugUnitTest assembleDebug
```

For a version to give out, make a folder with a key called `openmarks.jks` (alias `openmarks`) and a `signing.properties` with `password=...`. Then run `OPENMARKS_SIGNING=/that/folder gradle assembleRelease`. Keep the folder safe and out of the repository: Android only installs an update that is signed with the same key.

## How it fits together

- `web/src/phone/` is the part of the interface only the app has. `library.ts` holds the marks and does the syncing.
- `Bridge.kt` is what that page can ask of the phone, and `MainActivity.kt` answers its requests for tiles and photos.
- `Depth.kt` combines depth surveys as `server/layers.ts` does. Its test compares the two, with numbers written by `node test/phone-depths.ts`.
- `Updates.kt` gets new versions from the website's `android/latest.json`, described in the main README.
- `Downloads.kt` copies areas onto the phone. The land map comes from [OpenFreeMap](https://openfreemap.org).
