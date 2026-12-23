# How phones sync

What any OpenMarks server has to do for the Android and iPhone apps. `server/sync.ts` is the original. `node test/sync-check.ts <address> <username> <password>` checks a running server from outside: use an account with no marks, because it adds and deletes things.

## Every request

- Changes carry the header `x-openmarks: 1`. Without it they get 403.
- A signed-in phone sends `x-openmarks-device: <token>`. The standard `Authorization` header isn't used, because some web hosts remove it.
- Errors are JSON, `{"error": "A sentence for the person"}`, with the right status. The app treats an error that isn't JSON as "the website can't be reached", and keeps its changes.
- 401 means the token is no longer good, and the app asks for the password. It must never be used for anything else.
- 5xx, 429 and 403 stop a sync, and the app tries again later. Any other 4xx makes the app **give up on that one change** and tell the person, so only use them when trying again can't help.

## Signing in

| Route | Behaviour |
|---|---|
| `GET /api/health` | `{"ok": true}`, without signing in. The app checks this before it sends a password. A redirect from http to https on the same host is followed. |
| `POST /api/device-login` `{username, password, device}` | `{username, token}`. The same slowdown after wrong passwords as the website. Store only a hash of the token. It never expires. |
| `POST /api/device-code` `{challenge}` | For the website, not a phone: `{code}`, tied to whoever is signed in there. Works once, within 5 minutes. 400 unless the challenge is 43 characters of base64url. |
| `POST /api/device-login` `{code, secret, device}` | The same reply as with a password. 401 if the code is unknown, used or old, or if `challenge` isn't the base64url SHA-256 of `secret`. A wrong secret uses the code up too. |
| `GET /api/login-options` | `{google, app}`. `app: true` says the two routes above are there. |
| `DELETE /api/sync/device` | Forgets the phone that asks. |

Tokens are removed when the password changes, the person's access is turned off, or the phone is signed out from the account menu. A phone gets 403 for `/api/password`, `/api/google*`, `/api/devices*`, `/api/device-code`, `/api/people*`, `/api/invites*` and `/api/logout`.

**Signing in with Google.** Google refuses to work inside an app, so the app does it through the phone's browser. It makes a random secret, and opens `<website>/#app=<challenge>`. The person signs in there in any way the website offers, and is asked whether to sign the app in. The website then gets a code and opens `openmarks://signed-in?code=<code>`, addressed to the app by its package name. The app swaps the code and its secret for a token. Nothing that passes through the browser is enough to sign in with.

The iPhone app is a page of the website itself, at `/app/`. It starts Google sign-in as the website does. The callback goes to `/`, where `web/src/back.ts` goes on to `/app/`, and the app asks for the code with the browser's session, swaps it for a token and ends that session. From then on it only uses the token.

## Fetching

`GET /api/sync` returns `{library, marks, collections, layers}`: everything the person has, as in `/api/marks`, `/api/collections` and the `layers` of `/api/layers`. It has an `ETag`, and answers `If-None-Match` with 304 and no body. The tag must follow the content exactly, because a stale one hides changes. The app also accepts a tag that a host has marked weak or altered with `-gzip`, since it only ever sends back what it got.

`library` is a random value made once with the database. The phone refuses to sync if it changes, so it has to move with the data when a database is copied to a new server.

**Numbers are never reused.** SQLite and MySQL can give a deleted last row's number to the next one. A phone that was away would take the two for the same thing. `nextId` in `server/db.ts` prevents it for marks, photos, documents and collections. The high-water marks in `last_ids` have to move with the data too.

## Marks and collections

These rules hold for the website's own routes as well as the ones below.

A mark is `name`, `type`, `lat`, `lng`, `description`, `origin`, `confirmed` and `collectionIds`, and since version 1.2 of the app also:

| Field | Values |
|---|---|
| `depth` | Metres below the surface, as a person recorded it, from -9000 to 12000, or null. |
| `notes` | Text, up to 10,000 characters. |
| `links` | Up to 50 web addresses. Only `http` and `https`, because anything else could run in the reader's browser. |
| `extra` | Up to 100 of `{name, value}`. The name is required, up to 100 characters, and the value up to 2,000. |

A collection is `name` and `description`, and since 1.2 also `color` and `labelColor`: `#rrggbb` in small letters, or null for the usual colours.

**Any of the newer fields left out of a change stay as they are.** Earlier versions of the app don't know about them, and would otherwise wipe them with every edit. When something is made, a field left out is null, or empty. Replies always have them all. A public link's reply has none of them, but someone a mark is shared with through a login sees them.

| Route | Behaviour |
|---|---|
| `POST /api/marks/bulk` `{ids, moveTo}` | Takes the marks out of every collection they're in, and puts them in that one. |
| `POST /api/marks/copy` `{ids, collection?}` | `{ids}` of the copies, in the same order. Each has "-copy" after its name, and its own copies of the photos and documents. They go in `collection`, or else the same ones as the originals. Only for the person's own marks: 404 if any isn't, and then none are copied. |

## Sending

A phone sends its changes one at a time, in order. When a reply goes missing it sends the same request again, so each of these takes a `key`. The first request with a key makes the thing and remembers its number in the same transaction. Any later one with that key returns that number, and makes nothing.

| Route | Behaviour |
|---|---|
| `POST /api/sync/collections` `{key, ...collection}` | `{id}`. If a collection with that name exists, ignoring case, returns that one. |
| `POST /api/sync/marks` `{key, createdAt, ...mark}` | The mark. `createdAt` is the phone's time, capped at now. 404 if it was made and has since been deleted. |
| `PUT /api/sync/marks/:id` `{unchangedSince, ...mark}` | The mark. 409 unless `unchangedSince` equals the mark's `updatedAt`, checked in the same transaction as the change. |
| `DELETE /api/sync/marks/:id?unchangedSince=` | The same check. |
| `POST /api/sync/marks/:id/photos?key=` | Raw bytes. `{id}`. |
| `POST /api/sync/marks/:id/documents?key=&name=` | Raw bytes. The document's `{id, name, mime, size}`. |

`updatedAt` has to change with every edit, so keep the milliseconds. The app also uses the website's own `PUT` and `DELETE /api/collections/:id`, `DELETE /api/photos/:id`, `DELETE /api/documents/:id`, `GET /api/photos/:id[?size=thumb]`, `GET /api/documents/:id` and `POST /api/import`.

## Charts

Phones combine the depth surveys themselves, so they fetch stored tiles, not the drawn ones. `x` and `y` count from the north west. Bounds are `west,south,east,north`.

| Route | Behaviour |
|---|---|
| `GET /api/sync/tile/:layer/:z/:x/:y` | The stored WebP tile, or 204 when the survey has nothing there. |
| `GET /api/sync/size?bounds=[&maxzoom=]` | `{layers: [{id, tiles, bytes}]}` for the tiles that touch the area, over every zoom. |
| `GET /api/sync/pack/:layer?bounds=[&maxzoom=][&after=z/x/y]` | Up to about 4 MB of those tiles, and always at least one if any are left. |

A pack is a 4-byte big-endian length, that much JSON (`{"more": true, "tiles": [[z, x, y, bytes], ...]}`), then the tiles end to end. Tiles come in order of zoom, then column, then **southernmost row first**. `after` names the last tile already received.

The app makes at most two requests at once.
