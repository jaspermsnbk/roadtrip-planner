# T03 Routing and geocoding providers (F1)
- Valhalla RoutingProvider (route, matrix, toll flags, loop support) and Photon GeocodingProvider behind the core interfaces.
- Base URLs come from runtime config. Handle errors, timeouts, cancellation and rate limits with typed errors.
- No use of the public OSRM demo server. Document which endpoint to use in development.
- Set `RouteLeg.tollDistanceMeters` when Valhalla's response allows it (verify against its docs); leave it undefined otherwise.
