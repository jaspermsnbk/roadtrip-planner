# T28 Argo CD application and first deploy (F20)
- Check first: cluster access works, nodes have enough memory and volume space, and the existing Argo CD apps are healthy.
- The home-lab repository gets an Argo CD application that uses this repo's chart with its own values file. LAN only, with HTTPS.
- Start with the Andorra extract as a smoke test.
- Merging to the home-lab main branch deploys, so ask the user before that push.
- Gate: app Synced and Healthy, certificate issued, and in a browser the map draws, place search works, a route between two Andorra points is found and a share link opens.
