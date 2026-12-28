# Staff password recovery and login security

## Password recovery
- Email recovery sends a cryptographically random, single-use reset link.
- Mobile recovery sends a six-digit OTP through a configurable HTTPS SMS adapter.
- Both methods expire after ten minutes. OTP verification is rate-limited.
- Reset tokens/OTP verifiers are stored as SHA-256 hashes; passwords use the existing PBKDF2 password hasher.
- Successful password reset invalidates all active staff sessions.

## Email (Resend)
Configure these Cloudflare Worker secrets/vars:
- `RESEND_API_KEY` (secret): Resend API key.
- `EMAIL_FROM` (var): verified sender, e.g. `JupiterBD ERP <support@example.invalid>`.
- `APP_BASE_URL` (var): exact HTTPS origin of the deployed ERP.

Email delivery is not enabled until these values are configured and the sender domain is verified.

## SMS gateway (later)
- `SMS_GATEWAY_URL` (var): trusted HTTPS gateway endpoint accepting JSON `{ "to": "...", "message": "..." }`.
- `SMS_GATEWAY_TOKEN` (secret): bearer token.
Mobile OTP recovery remains disabled until both values are configured. Never use an untrusted or plain-HTTP SMS endpoint.

## Login location and audit
- Every staff/Admin login requires a fresh browser geolocation fix. Customer Portal login also requires a fresh browser geolocation fix; both are recorded with actor type and identifier. Denied/unavailable location blocks login.
- The server records the Cloudflare-observed client IP, user agent, latitude, longitude, accuracy, timestamp, and event type.
- Admins can review the latest 200 events at `/security-activity`.
- Browser location is device-provided and may be approximate; IP-derived location is not a substitute for GPS.
- Activity logs contain personal/security information and are restricted to admins or staff granted `security.activity.view`.

## Ten-minute idle timeout
- Staff sessions expire after ten minutes without authenticated server activity.
- The app sends an authenticated heartbeat once per minute only after recent user interaction; background API traffic does not extend the idle timeout.
- The browser signs out after ten minutes without user interaction; server-side KV expiry remains authoritative.
- Remember Me keeps the cookie persistent but does not bypass the ten-minute idle timeout.

## Deployment
The additive D1 migrations `0022_staff_password_recovery.sql` and `0023_staff_login_activity.sql` are applied by the existing GitHub Actions deployment workflow. Configure Resend secrets before enabling production email recovery. Configure the SMS adapter later to enable mobile recovery.
