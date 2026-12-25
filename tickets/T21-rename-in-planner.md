# T21 Rename a trip from the planning page
Today a trip can only be renamed on the Trips page (`/trips`, Rename button and dialog in `trips-page.ts`). Let people rename it where they plan.
- The planning page shows the current trip name and has a way to rename it there (for example an edit button next to the name that opens the same "Rename trip" dialog).
- Reuse `TripStore.renameTrip` and the Trips page's rules: name is trimmed, cannot be empty, limited to `TRIP_LIMITS.name`. Share the dialog or form rather than copying it.
- Confirms the change to screen readers (status message), and the new name shows in the trip switcher and on the Trips page straight away.
- On a co-edited trip the rename reaches the other editors like any other change (`setName` in `trip-doc.ts`). Not available on the read-only share view or the print page.
- Keyboard and screen-reader accessible (focus goes into the dialog and returns to the button on close, Escape cancels), WCAG AA, works at 360px and 1280px.
- Tests: unit test for the rename flow and validation; e2e test that renames from the planning page and sees the name on `/trips`; axe passes.
