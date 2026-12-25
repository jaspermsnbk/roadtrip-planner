# T22 Self-hosting follow-ups
Minor items left over from the T13 review.
- README says to raise RATE_LIMIT_* in compose.yaml but none are listed (add them under `server.environment`; `real_ip` edits need `up -d --build`).
- .env.example should say PUBLIC_URL must match the page origin with WEB_BIND.
- Photon restart `on-failure:3`.
- Prefer one merged Valhalla extract.
- State Docker Compose v2 + BuildKit prerequisite.
- Serve 3rdpartylicenses.txt.
