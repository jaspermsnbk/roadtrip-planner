# T08 Discovery along route (F3, F4)
- Overpass PoiProvider querying a buffered route corridor.
- Categories: parks, viewpoints, museums, roadside oddities, fuel, food, rest area, restroom.
- Detour time via matrix (prefilter by distance first); max-detour setting; distance from route and from previous stop.
- One action adds a result as a stop. Lodging is a link-out only.

From T03 review:
- Valhalla rejects a whole matrix if any source/target pair exceeds about 400 km straight-line. Prefilter candidates against nearby route points, not distant stops.
