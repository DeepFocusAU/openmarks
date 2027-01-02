# OpenMarks

A chart for your own marine GPS marks. Keep dive sites, reefs, wrecks and spearing spots in collections, over real seabed depths, and export them to GPX or Google Earth. It runs in a browser on a computer, tablet or phone, or as an offline app on Android and iPhone, behind a username and password.

**Don't rely on it as your only means of navigation.** OpenMarks can guide you to a mark, but in a straight line: it doesn't plan a route around land or shallows, it knows nothing of tides, and its depths come from surveys of different ages. Use official charts, and keep a lookout.

## What it does

- **Marks:** name, type, position, description, origin, confirmed or not, depth, notes, web links, any extra details, photos, created and modified dates. A mark can be in several collections.
- **Many at once:** select marks by Shift and click, a tap, a box or a drawn shape. Then move, copy, delete, export or change them together, or drag them to a new position.
- **Show and hide:** an eye on every mark and collection keeps it off the map without deleting it, one at a time, for a selection, or all at once.
- **Finding marks:** filter by any set of collections, type, words, distance from a place, or an area drawn on the map. Each collection can have its own colours.
- **Documents:** attach PDFs, Office files, text, pictures, GPX, KML, KMZ or ZIP files to a mark, up to 25 MB each. They are kept in the library and its backups, but not in exports.
- **Go to:** find one of your marks, an Australian place name, or a position typed or pasted in any common format. Place names are searched on your own computer, so nothing is sent anywhere. Positions show as degrees and decimal minutes or decimal degrees, and UTM can be typed too.
- **Chart:** depth colours in six palettes, over all depths, those on screen, or a range you choose. Contours at three densities or your own spacing, seabed relief with adjustable light, a highlighted depth band, a 3D view and a night mode. The background can be the chart, satellite pictures or a shaded map of the ocean floor.
- **Navigation marks:** an overlay you can turn on and off, with buoys, beacons, leads, lights, anchorages, moorings, cables, restricted areas, rocks, wrecks, ramps, fuel and pump-outs. Each group has its own switch. Tap a symbol to see what it means, what its light shows and where the information came from. It works offline in the phone apps.
- **Navigate to a mark:** choose a mark, or any place on the chart, and press Navigate here. It shows the distance, bearing, speed, course, time to go, arrival time, which way to turn, and how far you are off the line, and keeps the screen on. An alarm sounds when you arrive or the GPS signal is lost, and it warns when the line ahead meets the shore or charted shallows. The chart can be north up or turn with the boat, and bearings can be true or magnetic. On the phone apps it works offline. It stops following you while the app is in the background.
- **Measuring:** distance and bearing over any number of legs, with a depth profile along the line.
- **Your own surveys:** load GeoTIFF depth grids, or images such as aerial photos and scanned charts, singly or in a ZIP. Where surveys overlap, the finest wins.
- **Import and export:** GPX, KML and KMZ, with photos in KMZ. Several files can be imported together, each into its own collection. Google Earth files have a folder and pin colour for each collection, and photos and web links can be left out.
- **Android app:** works offline with downloaded charts and syncs with the website. See [android](android/README.md).

## Try it on Windows

`windows/package.sh <output folder> [data folder]` makes a folder that runs on 64-bit Windows 10 or 11 with nothing else installed. Double-click **Start OpenMarks** in it, choose a password, and the chart opens in your browser.

To use it from a phone on the same Wi-Fi, use **Start for phone and tablet** instead and open the address it shows. That connection isn't encrypted, so only do this on a network you trust.

## Run from source

Needs Node.js 22.18 or newer.

```sh
npm install
npm run build
npm run user -- add yourname
INSECURE_COOKIES=1 npm start
```

Then open http://localhost:8080. For development, run `npm run dev:server` and `npm run dev` side by side.

## Host it

Point a domain at a server with Docker, then:

```sh
echo "DOMAIN=marks.example.com" > .env
echo "ADMIN_EMAIL=owner@example.com" >> .env   # optional, see "Who can use it"
docker compose up -d --build
docker compose exec app node server/cli.ts add yourname
```

Caddy gets the HTTPS certificate. Everything you create is in `data/`. A copy of the marks and photos is saved to `data/backups/` at each start and daily, and the last 14 are kept. Copy that folder to another machine too, because a backup on the same disk won't survive losing it.

| Setting | Meaning | Default |
|---|---|---|
| `DATA_DIR` | Where marks, photos and depth files are kept | `data` |
| `HOST`, `PORT` | Address to listen on | `127.0.0.1`, `8080` |
| `TRUST_PROXY=1` | Set behind a reverse proxy, so sign-in limits see real addresses | off |
| `INSECURE_COOKIES=1` | Allows signing in over plain HTTP. Only for trying it locally | off |

### Offer the Android app

To let people download the Android app from their account window, make a folder called `android` beside the website's `index.html`. Put your signed `.apk` in it, with a `latest.json` such as `{"version": "1.5", "file": "OpenMarks-1.5.apk", "size": 3440355, "code": 6, "sha256": "..."}`. `code` is the app's `versionCode`, and `sha256` is the file's checksum. Phones read this file to offer updates, so for a new version put the `.apk` there first and change `latest.json` last. Anyone who knows the address can download the file, but the app shows nothing without a login. Without the folder, nothing is offered.

On a PHP web host, `/download` is a page anyone can open to get the app. It reads the same `latest.json`, so it always offers the newest version.

### Offer the iPhone app

`npm run build && npm run build:iphone` adds the iPhone and iPad app to the website, in a folder called `app`. People open `https://your-domain/app/` in Safari and add it to the Home Screen. It needs HTTPS, and iOS 16.4 or newer. There's no App Store and no Apple membership.

It's the same interface as the Android app, and syncs in the same way: see [how phones sync](docs/sync.md). Marks, photos and downloaded maps are kept in the browser's own storage, and a service worker opens the app without a connection. `web/src/iphone` does what the Kotlin code does on Android. Three things differ, because of iOS:

- Downloads run only while the app is on the screen, and carry on when it's opened again.
- iOS decides how much an app like this may store. It allows more than half the phone's space, but can clear it if the phone runs very short. The website still has everything that was synced.
- A new version saves itself in the background, and is offered in the app.

## Who can use it

There is no open sign-up. The first login made is the admin's. The admin creates invite links from the account menu, each letting in one person within 7 days, and can turn anyone's access off again. Everyone keeps their own marks, and nobody else sees them unless they are shared. Chart layers are shared, and only the admin can change them.

A mark or a collection can be shared with everyone who has a login, or with chosen people. They can look at it and export it, but not change it. The address in the browser always names the open mark or collection, and works for people who can see it. A single mark can also have a public link, which shows it to anyone without a login until its owner turns the link off. See [sharing](docs/sharing.md).

Set `ADMIN_EMAIL` to the owner's Google address and signing in with that account opens the admin's login, with no password needed first. It works once: after that the login is tied to the Google account itself.

Settings can be environment variables, or a `data/settings.json` such as `{ "publicUrl": "https://marks.example.com", "adminEmail": "owner@example.com" }`.

## Sign in with Google

This is optional, and the username and password keep working. Google sign-in only works for someone who was invited, or who connected their Google account from the account menu.

1. In [Google Auth Platform](https://console.cloud.google.com/auth/clients), create a client of the type **Web application**.
2. Add the redirect URI `http://localhost:8080/api/google/callback`, or `https://your-domain/api/google/callback` when hosted.
3. Save the JSON file it offers as `data/google.json` and restart OpenMarks.

Google only accepts `localhost` or an HTTPS domain name, so the button doesn't appear at a home-network address. `PUBLIC_URL` sets the address if it isn't `http://localhost:PORT`; `compose.yaml` sets it from `DOMAIN`.

## Background pictures

The satellite and ocean backgrounds are fetched from these services as you look at them, so they need the internet, and those services see which area is being viewed. Nothing is fetched until you choose one.

- NSW in detail: [NSW Imagery](https://data.nsw.gov.au/data/dataset/nsw-imagery), Spatial Services, CC BY.
- Everywhere else: [Sentinel-2 cloudless 2016](https://cloudless.eox.at/license-non-commercial), EOX, CC BY 4.0.
- Ocean: [GEBCO web map service](https://www.gebco.net/data-products/gebco-web-services/web-map-service). Not for navigation.

## Navigation marks

`web/src/nav/navigation.json` is made by `pipeline/navigation.py` from two open sources, and is as old as the dates inside it. Run the script again to bring it up to date.

- NSW Maritime's [aids to navigation](https://opendata.transport.nsw.gov.au/data/dataset/maritime-nsw-aid-navigation), from the Transport for NSW Open Data Hub. © Transport for NSW, [CC BY](https://creativecommons.org/licenses/by/4.0/). Each aid has only a symbol number, so the meanings were read from NSW Maritime's drawings and checked against OpenStreetMap.
- Sea marks from [OpenStreetMap](https://www.openstreetmap.org/copyright), for light characteristics, anchorages, cables and the rest of Australia.

Unlike the rest of this project, that file is available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). Marks get moved, and neither source is an official chart.

## Depth data

No depth data is included. Add it in the app from **Chart layers > Add GeoTIFF**. Free sources for Australia, both CC BY 4.0:

- [NSW bathymetry from multibeam and marine lidar](https://datasets.seed.nsw.gov.au/dataset/nsw-bathymetry-sourced-from-multibeam-and-marine-lidar-surveys), 5 m. It comes as an ArcGIS grid, so convert it first with `gdal_translate -co TILED=YES -co COMPRESS=DEFLATE -a_srs EPSG:7856 ml_mb_dem0 nsw.tif`.
- AusBathyTopo 250 m, from Geoscience Australia.

Very large files convert faster with `pipeline/build_depth.py`, which needs Python and rasterio.

## Tests

`npm test` covers the server, file formats and depth conversion. `python3 -m pytest pipeline` covers the Python converter.

MIT licence.
