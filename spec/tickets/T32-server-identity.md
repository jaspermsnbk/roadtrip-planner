# T32 Server: know who is signed in
The server has no accounts. When it runs behind an authenticating reverse proxy (forward auth), let it read the user from the proxy's headers. It does no sign-in of its own.
- Setting `AUTH_HEADER_SUB` (name of the header holding the stable user id, e.g. `Remote-Sub`), off by default. Optional name and email headers for display.
- Key users on the stable id, never on email or name, which can change.
- `GET /api/me` answers `{ user: { name, email } }`, or `{ user: null }` when the setting is off or the header is absent. Add it to `projects/server/README.md`.
- With the setting off, incoming identity headers are ignored and every route behaves as today.
- Document that the setting is safe only if nothing but the proxy can reach the server, and that the proxy must overwrite any client-supplied copy of these headers. See T36.
- Tests: setting off with a forged header, header present, header absent, over-long or repeated values.
