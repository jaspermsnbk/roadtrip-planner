# T10 Share link and read-only view (F10)
- Codec in core: versioned, compressed, base64url, trip data only in the URL fragment; derived data stripped.
- Read-only detail view, no server or account. Treat decoded data as untrusted: validate it, size-limit decompression, allow only http/https links.
- Document limits: links cannot be revoked; long trips make long URLs.
