# T02 Trip store and backup (F19)
- Yjs document per trip persisted with `y-indexeddb`; signal-based service exposing immutable Trip values and typed update methods.
- Create, list, rename, delete trips; autosave; survives reload. No account.
- Export a trip to a versioned JSON file and import it back; invalid files give a clear error and change nothing.
