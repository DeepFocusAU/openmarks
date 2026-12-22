# Sharing

A mark or collection is private until its owner shares it. A share only allows looking. The `access` column of `shares` is always `view` for now, and leaves room for editing later.

Someone can see a mark if they own it, or if it is shared with them or with everyone, either directly or through a collection it is in. What a person shared is hidden while their access is turned off.

`/api/marks`, `/api/collections` and `/api/sync` only ever hold a person's own things.

| Request | Reply |
| --- | --- |
| `GET /api/shared` | `{marks, collections}` that others share with this person, each with `owner`, a username. `collectionIds` only names collections that are shared too. Has an `ETag`, as `/api/sync` does. |
| `GET /api/shares` | `{people: [{id, username}], shares: [{kind, id, everyone, users}], links: [{mark, token}]}` for this person's own things. `people` is everyone else with access. |
| `PUT /api/shares/:kind/:id` `{everyone, users}` | Replaces who can see a `mark` or `collection`. 404 unless it's theirs, 400 for Unsorted or an unknown person. |
| `PUT /api/marks/:id/link` `{on}` | `{token}`, or a null token when turned off. Turning it on twice keeps the token. Turning it off and on makes a new one. |

`GET /api/photos/:id`, `GET /api/documents/:id` and `POST /api/export` work for anyone who can see the mark. Every other request that names a mark needs its owner.

## Links

`/#mark=12` and `/#collection=5` open that item after signing in. They give no access of their own.

`/#view=<token>` is a public link to one mark. The token is 32 random bytes in base64url. It follows the `#`, so it isn't sent when the page loads. These three need no login, answer 404 once the link is off, and are sent with `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`:

| Request | Reply |
| --- | --- |
| `GET /api/public/:token` | `{name, type, lat, lng, description, confirmed, photoIds, documents, depth: {elevation, source}}`, where `source` is the layer's name. Leaves out the owner, origin, dates and collections. |
| `GET /api/public/:token/photos/:id[?size=thumb]` | The picture, if it belongs to that mark. |
| `GET /api/public/:token/documents/:id` | The document, if it belongs to that mark. |

Chart tiles still need a login, so a public page shows the land map and the depth at the mark.
