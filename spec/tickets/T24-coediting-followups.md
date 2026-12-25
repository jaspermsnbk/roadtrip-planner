# T24 Co-editing follow-ups
Items left over from the T16 review.
- `merge-guard.ts`: a broken or missing worker answers 422 "take too long", and clients stop syncing. Answer 5xx and check the worker at startup.
- `rooms.ts`: 5 editors pushing at once get some 503s (clients retry). Do read, inspect, trial and apply in one guard turn.
- Refuse updates that wait on unknown values in the inspector, before the trial (about 2.5 s each now).
- The 20-slot merge queue is shared; add a per-client cap.
