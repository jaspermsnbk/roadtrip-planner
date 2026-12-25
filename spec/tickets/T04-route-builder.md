# T04 Route builder (F1)
- Add stops by map click or name search; remove; reorder by CDK drag-drop with a keyboard alternative.
- No limit on stops. Different start/end, or loop toggle.
- Route line and markers redraw in under 2 seconds after a change (excluding slow provider responses); stale requests cancelled.

From T03 review:
- Debounce search-as-you-type. Routing adapters do not throttle or retry; a public server allows about 1 request/s, so handle rate-limit errors.
- Create all four T04-owned `ui/` wrappers (see spec/architecture.md) with specs, even unused ones; T05 and T07 need them.
