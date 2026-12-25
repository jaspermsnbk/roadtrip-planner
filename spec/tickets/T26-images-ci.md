# T26 Container images and CI (F20)
- A GitHub Actions workflow builds the `web`, `server` and `photon` images for arm64 and amd64 and pushes them to ghcr.io, tagged by commit.
- The three packages are public (set in the GitHub UI).
- Gate: each image starts, `/health` answers on the server, and the web image serves the app.
