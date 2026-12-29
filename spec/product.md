# Road trip planner: product spec

Free, open-source road trip planner. Three gaps it targets, found in competitor research: hard stop caps, plans that don't hand off to navigation apps, and costs that are hard to see up front.

Status key: **Accepted** = my recommendation taken as written. **Modified** = changed by the owner. **Cut** = not building.

## Principles

- Completely free, no caps on stops, trips or days, no ads in the planner (F20).
- Open source, so anyone can self-host.
- Built on open data: OpenStreetMap, an open routing engine.
- Local-first: no account needed; trips live in the browser (F19).
- Data sources are pluggable behind one provider interface (F6, F14).

---

## v1

### F1. Multi-stop route builder (Accepted)
As a road tripper, I want to add, reorder and remove as many stops as I like, so my route matches my trip and not a tool's cap.
- No limit on the number of stops
- Drag to reorder; the route redraws in under 2 seconds
- Start and end can differ, or the trip can be a loop
- Click the map or search by name to add a stop

### F2. Daily legs and overnight stops (Accepted)
As a planner, I want to set how many hours I'm willing to drive per day, so the trip splits into realistic days with a place to sleep each night.
- Set max drive hours per day and a daily start time
- An overnight stop is suggested where each day's limit falls
- Drag the overnight stop to adjust; later days update
- Each day shows distance, drive time and arrival time

### F3. Stop discovery along the route (Accepted)
As a traveler, I want to see attractions, viewpoints and parks near my route, so I find stops I wouldn't have thought to search for.
- Category filters (parks, viewpoints, museums, roadside oddities)
- Each result shows the detour time it adds; set a maximum detour
- One tap adds a result to the route
- Data from OpenStreetMap

### F4. Practical stops: fuel, food, rest areas (Accepted)
As a driver, I want to find gas stations, food and rest areas along my route, so I can plan breaks without leaving the app.
- Filter the route corridor by fuel, food, rest area and restroom
- Results show distance from the route and from the previous stop
- Add any result as a stop
- Lodging is a link-out only (no booking, no live prices)

### F5. Notes, duration and reference links per stop (Modified)
As a planner, I want to attach notes, a visit duration and reference links to each stop, so my whole plan is in one place and I can find the source details later.
- Free-text note and planned visit duration per stop; duration feeds the daily schedule
- Every stop has a list of reference links pointing to source details (official site, article, booking page)
- Add, edit and remove links; show each link's domain
- Change from my recommendation: confirmation numbers dropped as a dedicated field (can go in notes); checklists and photos remain out of v1

### F6. Trip cost estimate (Modified)
As a budget-conscious traveler, I want an automatic cost estimate for fuel, tolls, lodging and per-stop costs, so there are no surprises and I don't have to look up prices myself.
- Fuel price estimated automatically; the user can override but is never required to enter it
- Toll cost estimated automatically from the route
- Lodging and per-stop costs entered by hand
- Fuel cost uses an mpg field; total and per-day breakdown; split among N travelers
- Provider interface: fuel price, toll and (via F14) traffic data come through adapters, so any external API can be plugged in, with free defaults built in
- Public API: other tools can create trips, read itineraries and request cost estimates
- Open questions: free sources for fuel prices and tolls are not yet identified; if none is reliable, the default is a regional average with a visible "estimated" label

### F9. Hand off to navigation apps and export files (Accepted)
As a driver, I want to open my planned route in Google Maps or Apple Maps, or download it as a file, so I don't have to rebuild it by hand.
- Open in Google Maps and Apple Maps with all waypoints, split by day where the app limits stops
- Download GPX and KML
- Printable itinerary

### F10. Share link and share service (Modified)
As a trip organizer, I want to send a link that shows the trip, so friends and family can see the plan without installing anything.
- Simple read-only detail view with the whole trip encoded in the URL; no server and no account
- Optional self-hosted share service: an open-source server that stores shared trips and supports revoking a link; users point the app at its address
- Limits to document: URL-encoded links cannot be revoked, and long trips make long URLs

### F18. Web app that works on mobile (Accepted)
As a traveler, I want to plan on my laptop and check the trip on my phone, so I can use it anywhere.
- Responsive layout for phone and desktop
- Installable to the home screen as a progressive web app
- No app store

### F19. No account required (Accepted)
As a casual user, I want to start planning immediately and keep my trips without signing up.
- Trips save in the browser automatically
- Export and import a trip file as a backup
- Optional account for syncing between devices. Signed in, every trip is saved to the account automatically and every account trip is on the device when the app opens; no link step
- Trips already in the browser when someone first signs in are sent only after one confirmation that names the count, because a browser may be shared
- Deleting a trip asks whether to delete it everywhere or only remove it from this device
- Signed out, or with no server, nothing leaves the browser

### F20. Free and open source (Modified)
As a user, I want every core feature free and the code public, so I never hit a paywall and anyone can run it themselves.
- No stop, trip or day limits; no ads in the planner
- Source code public under the MIT license
- Self-hosting documented, including the routing engine
- Cost risk: the public OSRM demo server is not for production use, so plan to self-host a router or use a free-tier routing API

---

## v2

### F7. Vehicle profile and range (Accepted)
As a driver, I want the app to know my car's fuel economy and tank size, so it warns me before I run low.
- Save one or more vehicles with mpg and tank size
- Flag legs longer than the vehicle's range; suggest a fuel stop before range runs out
- v1 uses the single mpg field from F6

### F8. EV charging filter (Accepted)
As an EV driver, I want charging stops shown along my route, so I can road trip without range anxiety.
- Filter stops by charger type
- Suggest charging stops from battery range; show estimated charge time
- Full EV routing stays with A Better Route Planner (link out)

### F11. Real-time co-editing (Accepted)
As one of several travelers, I want to edit the trip together with my group, so planning isn't one person's job.
- Invite by link with edit rights; changes appear for everyone within seconds; see who changed what

### F12. Import from existing maps (Accepted)
As someone who already planned a trip elsewhere, I want to import it, so I don't start over.
- Import GPX and KML files
- Google Maps lists have no public API, so any support would be through files or pasted data

### F14. Typical-traffic estimates (Modified, tier assumed v2)
As a driver, I want drive times adjusted for typical traffic at my departure time, so my schedule is honest.
- Pick a departure time and get an adjusted drive time
- Data comes through the same provider interface as F6; users can supply their own traffic API key
- No live traffic
- Tier was not stated; I placed it in v2 because it depends on the provider interface. Confirm or move it.

### F16. Offline access (Accepted)
As a traveler in a dead zone, I want my itinerary and map available offline.
- Itinerary and notes readable offline
- Map tiles cached for the route corridor; edits made offline sync later

---

## Parked

### F17. Live vehicle data, CarPlay and Android Auto
Not built unless native apps happen. Revisit then.

## Cut

### F13. Turn-by-turn navigation
Accepted as don't build. F9 hands off to navigation apps instead.

### F15. Weather along the route
Nixed by the owner. Open-Meteo is no longer needed.
