# T07 Cost estimate (F6, UI and core; public API is T11)
- Fuel from distance, mpg field and fuel price; tolls estimated from the route; lodging and per-stop costs by hand.
- Total and per-day breakdown (per-day uses T05 if merged, otherwise route legs and note it); split among N travelers.
- FuelPriceProvider/TollProvider with bundled regional-average defaults, visibly labeled "estimated". Cite the source of every default number; never invent data as if sourced. User override optional.

From T03 review:
- Valhalla `tollDistanceMeters` is a possibly very loose upper bound. Do not present a per-km toll figure as the actual cost; label it an estimate/maximum.
