# T39 Sign in with Google or a passkey, and merge duplicate accounts (F19, F20)
Offer Google OAuth next to the self-hosted passkey solution, and let only listed people in from either. Sign-in stays in the authenticating proxy (T32): the app and server get no OAuth code and hold no client secret.

## Two providers
Google and the passkey provider (Pocket ID) are both tinyauth OAuth providers.
- Turn off the automatic redirect to one provider, so that people can choose.
- A `sub` is unique only within its provider, and `projects/server/README.md` says tinyauth does not say which provider it came from. The server must not confuse two people: find a way to tell the providers apart that a client cannot forge, or show that their `sub` formats cannot collide. Settle this before adding Google.
- Existing users keep their account and trips.
- Update the "Use one OAuth provider" advice in `projects/server/README.md`.

## Merging duplicate accounts
One person who signs in both ways starts with two accounts. Let them merge the two into one.
- The person proves control of both: start on the account page (T38) while signed in to one, then sign in to the other with a short-lived, single-use code. Never merge automatically, and never on a matching email alone.
- Before merging, show which account is kept and what moves, and ask for confirmation.
- Afterwards either login reaches the kept account.
- Move account trips and ownership of shares, API trips and co-editing rooms, all or nothing. Where both hold a trip with the same id, keep both. Never drop a trip.
- A merge that passes the storage limit still completes; further saves are refused until space is freed.
- Devices linked under the old account carry their links over, without duplicating or losing trips.
- Out of scope: undoing a merge.

## Work
- Document creating the Google OAuth client: consent screen, redirect address, scopes (`openid email profile`), and where the client id and secret go (a Kubernetes Secret or an untracked env file, never the repo).
- Provide tinyauth settings for Compose and for the chart's documented setup, with both login methods.

## Restricting who gets in
- Nobody gets in unless listed, by either method. Without a whitelist, any Google account can sign in.
- Document `TINYAUTH_OAUTH_PROVIDERS_<NAME>_WHITELIST` for a list per provider, and `TINYAUTH_OAUTH_WHITELIST` for one list for all. Check against the deployed tinyauth version how the two combine, and what an empty or missing list does.
- An email list is only as strong as the provider's check of the address. For the passkey provider, turn off open registration and do not let users change their email to one they have not verified.
- If tinyauth also has local or LDAP users, they bypass the OAuth lists: remove them, or document why they stay.
- Say how to add and remove a person, and how long an existing session lasts after removal.
- Removing access does not delete the person's data or revoke their share and co-editing links.

## Acceptance
- On a live deployment: a listed Google account and a listed passkey account get in; an unlisted one of each is refused, on the app and on `/server/`.
- `GET /api/me` answers a user for both methods.
- After a merge, both methods show the same account trips.
- Tests: the two providers never share an account unmerged; merge with clashing trip ids; expired and reused codes; a failed merge changes nothing; a linked device after a merge.
- Forged identity headers are still ignored or overwritten (T36 checks).
