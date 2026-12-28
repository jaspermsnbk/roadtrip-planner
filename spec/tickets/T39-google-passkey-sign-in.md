# T39 Sign in with Google or a passkey, limited to allowed people (F19, F20)
Offer Google OAuth next to the self-hosted passkey solution, and let only listed people in from either. Sign-in stays in the authenticating proxy (T32): the app and server get no OAuth code and hold no client secret.

## To settle first
- Name the passkey solution and check that it works as an OpenID Connect provider with a stable `sub`. A tinyauth local or LDAP login has none (see `projects/server/README.md`).
- How the two are combined. `projects/server/README.md` says to use one provider, because a `sub` is unique only within its provider and tinyauth does not say which one it came from. Choose one:
  - Preferred if the passkey solution supports it: it offers Google as an upstream login, and stays the only provider the proxy sees. Check that one person keeps one `sub` with either method.
  - Otherwise, both are tinyauth providers. The server must then be able to tell them apart (for example a separate header or sub-domain per provider), or the docs must show that their `sub` formats cannot collide.
- With two providers, one person signing in both ways is two users with separate account trips. Say so in the docs. Joining them is out of scope.
- Changing the provider the proxy sees changes existing users' ids. Say how their account trips are moved, or that they must be downloaded (T38) and imported.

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
- Forged identity headers are still ignored or overwritten (T36 checks).
