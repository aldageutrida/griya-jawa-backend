# Supabase setup

The backend owns integration settings, module accounts, verified devices,
notification delivery, and login history. Business data remains in each
module's existing Supabase project.

## Migrations

Apply migrations in timestamp order:

1. `20261209000000_app_settings_modules.sql`
2. `20261210000000_notifications_device_tokens.sql`
3. `20261218000000_module_profiles_sessions.sql`
4. `20261220000000_user_module_accounts_login_history.sql`
5. `20261221000000_notifications_module_scoping.sql`
6. `20261222000000_module_sessions_multi_login_history.sql`
7. `20261223000000_module_sessions_canonical_history.sql`
8. `20261224000000_device_profile_canonical_history.sql`
9. `20261225000000_enforce_device_scoped_module_accounts.sql`
10. `20261226000000_preserve_module_login_history.sql`
11. `20261227000000_notifications_device_scoping.sql`
12. `20261228000000_sync_module_sessions_with_login_history.sql`

Do not edit a migration that has already been applied. Create a new forward
migration for later database changes.

The canonical account table is `user_module_accounts_griya`. The canonical
login-history table is `user_login_history_griya`. It stores `login_at`,
`ended_at`, `status`, `device_id`, `device_info`, and a unique `session_id`.
Each account requires a device, and account identity is unique by device,
module, and module user ID. History is constrained to the same device as its
account. `module_sessions` mirrors the session ID, device, status, and device
information from login history; a database trigger keeps both tables in sync.
All supported modules currently allow simultaneous sessions on multiple
devices. Notifications and FCM token registration require an active,
unexpired module session on the corresponding device.

The final migration backfills device IDs only when a history row identifies one
unambiguous device for its account. It stops without changing null or conflicting
account identities so those records can be reconciled before retrying. The
final migration also replaces any legacy cascading account-to-history foreign
key so deleting an account cannot cascade-delete login history.

## Environment

Configure these server-only values:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_KEY`
- `SUPABASE_ANON_KEY`
- `FIREBASE_SERVICE_ACCOUNT_JSON`
- `FRONTEND_ORIGINS` for the `api` Edge Function (comma-separated exact origins)
- `MODULE_API_KEYS` or `<MODULE>_API_KEY`
- `<MODULE>_SUPABASE_URL` and `<MODULE>_SUPABASE_ANON_KEY`
- `<MODULE>_LOGOUT_URL` and `<MODULE>_LOGOUT_API_KEY` for each module logout adapter

The `api` Edge Function uses `SUPABASE_SERVICE_KEY` or
`SUPABASE_SERVICE_ROLE_KEY` as a server-side secret to access protected tables.
Never expose either key to client applications.
Set `FRONTEND_ORIGINS` to the browser frontend origins that may call the Edge
Function, for example `https://app.example.com,http://localhost:5173`.

Module API keys must never be placed in the Flutter application. Module anon
keys and access tokens must not be sent to other modules.

## Device verification

Flutter registers once using:

`POST /api/device/register`

Request:

```json
{"device_id":"stable-installation-device-id"}
```

Response:

```json
{
  "success": true,
  "message": "Perangkat berhasil didaftarkan.",
  "data": {
    "device_id": "stable-installation-device-id",
    "device_token": "random-secret-token"
  }
}
```

Store `device_id` and `device_token` securely on the device. Device profile
requests must send:

- `X-Device-ID: <device_id>`
- `X-Device-Token: <device_token>`

The backend stores only a SHA-256 hash of `device_token`, never the plaintext
token. Device registration is not identity authentication by itself; protected
profile data is scoped to the registered device and module auth where applicable.
Registration is insert-only: a repeated `device_id` returns `409` and cannot
replace its token. A lost device token requires a separate trusted recovery
process; clients must not re-register an existing ID to rotate credentials.

## Frontend profile endpoints

All endpoints below require `X-Device-ID` and `X-Device-Token`.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/profile` | Current/last-used account |
| GET | `/api/profile/accounts` | Accounts stored on this device |
| GET | `/api/profile/sessions` | Active sessions on this device |
| POST | `/api/profile/sessions/:sessionId/logout` | Request logout from the owning module, then record confirmation |
| GET | `/api/profile/login-history?limit=50&offset=0` | Paginated login history |
| DELETE | `/api/profile/login-history/:id` | Delete one history record |
| DELETE | `/api/profile/login-history` | Delete all history for this device |

History deletion skips records whose status is `active`; those rows are needed
to continue tracking live sessions. The response `deleted` count includes only
non-active records removed.

Example success response:

```json
{
  "success": true,
  "message": "Daftar sesi aktif berhasil diambil.",
  "total": 1,
  "limit": 50,
  "offset": 0,
  "data": []
}
```

Example empty success response:

```json
{
  "success": true,
  "message": "Belum ada akun modul pada perangkat.",
  "data": null
}
```

Example error response:

```json
{
  "success": false,
  "message": "Perangkat belum terverifikasi.",
  "data": null
}
```

## Module integrations

Trusted server-to-server endpoints require `X-API-Key` and the matching
`module_name`. Login, profile update, and session-status events also require
`X-Device-ID` and `X-Device-Token` for the device associated with the event.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/module-events/login` | Save account and create history/session |
| POST | `/api/module-events/profile` | Update account profile |
| POST | `/api/module-events/logout` | Mark one session logged out |
| POST | `/api/module-events/session-status` | Mark one session expired or revoked |
| POST | `/api/send-notification` | Persist and push a notification |
| POST | `/api/device-tokens` | Register an FCM token |
| GET | `/api/notifications` | Read trusted module notifications |

FCM tokens are scoped by `module_name`, `module_user_id`, and `device_id`.
Register them with `X-Device-ID` and `X-Device-Token`; for trusted notification
delivery, `send-notification` accepts optional `device_id` to target one
device. Without `device_id`, it sends only to registered devices with an
active, unexpired session for that module user.

Login request example:

```json
{
  "module_name": "kang_jati",
  "device_id": "stable-installation-device-id",
  "module_user_id": "module-user-id",
  "full_name": "Nama Pengguna",
  "email": "user@example.com",
  "phone": "+628000000000",
  "role": "member",
  "profile_photo_url": "https://example.com/avatar.png",
  "account_status": "active",
  "device_info": {
    "platform": "android",
    "os": "Android 15",
    "app_version": "1.0.0"
  }
}
```

Login response example:

```json
{
  "success": true,
  "message": "Login akun modul berhasil dicatat.",
  "data": {
    "account_id": "account-uuid",
    "session_id": "session-uuid",
    "module_name": "kang_jati",
    "module_user_id": "module-user-id",
    "device_id": "stable-installation-device-id",
    "status": "active"
  }
}
```

Logout event request example (after the module has ended the auth session):

```json
{
  "module_name": "kang_jati",
  "device_id": "stable-installation-device-id",
  "module_user_id": "module-user-id",
  "session_id": "session-uuid"
}
```

## Module-token profile route

The module-token endpoints require the module's Supabase access token as a
Bearer token. Routes that operate on device-bound data also require
`X-Device-ID` and `X-Device-Token` for the registered device.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/profile/:moduleName/login` | Derive the user from the verified token and record a new session |
| POST | `/api/profile/:moduleName/activity` | Mark a resumed account as most recently used |
| GET | `/api/profile/:moduleName/notifications` | Read the verified user's notifications |
| PATCH | `/api/profile/:moduleName/notifications/:notificationId/read` | Mark one owned notification as read |
| PATCH | `/api/profile/:moduleName/notifications/read-all` | Mark all unread notifications as read |
| DELETE | `/api/profile/:moduleName/notifications/:notificationId` | Delete one owned notification |
| GET | `/api/profile/:moduleName/accounts` | Read the verified user's account on this device |
| GET | `/api/profile/:moduleName/sessions` | Read this user's sessions on this device |
| POST | `/api/profile/:moduleName/logout` | Ask the owning module to end this user's selected session |

Notification routes are scoped to the verified user and module from the Bearer
token and do not require device headers.

`POST /api/profile/:moduleName/login` records a fresh login in
`user_login_history_griya` and returns a backend-issued `session_id`. When an
existing module session is resumed without a new login, call
`POST /api/profile/:moduleName/activity` so `GET /api/profile` reflects the
most recently used account.

Successful login response:

```json
{
  "success": true,
  "message": "Login akun modul berhasil dicatat.",
  "data": {
    "account_id": "account-uuid",
    "session_id": "session-uuid",
    "status": "active",
    "device_id": "stable-installation-device-id"
  }
}
```

## Logout and history behavior

The profile logout endpoint first sends a server-to-server request to the
selected account's module. Configure each module's exact logout endpoint URL in
`<MODULE>_LOGOUT_URL`; the backend authenticates that request with
`<MODULE>_LOGOUT_API_KEY`. The request is:

```http
POST <MODULE>_LOGOUT_URL
X-API-Key: <MODULE>_LOGOUT_API_KEY
Content-Type: application/json
```

```json
{
  "module_name": "kang_jati",
  "device_id": "stable-installation-device-id",
  "module_user_id": "module-user-id",
  "session_id": "session-uuid"
}
```

The module must verify all four identifiers and end only that module's
corresponding authentication session. It must return a successful HTTP status
and this confirmation only after the actual module logout succeeds:

```json
{
  "success": true,
  "status": "logged_out",
  "session_id": "session-uuid"
}
```

The module adapter should be idempotent: if that exact session was already
ended, it may return the same confirmation, but must never end another session.
When servicing a Super App logout request, it must return the confirmation
without calling `/api/module-events/logout`; the Super App records the result
afterward. The event endpoint is for sessions ended independently by a module.

The Super App updates `user_login_history_griya` to `logged_out` and sets
`ended_at` only after a matching confirmation. Missing configuration, network
failure, or an invalid confirmation leaves the history session `active` and
returns an error. At login, each module must retain the backend-issued
`session_id` as a correlation ID for its own session; module auth tokens are
never sent to or stored by the Super App.
An unconfigured module returns `503`; a failed request or unconfirmed logout
returns `502`.

If a module session expires or is revoked independently, the module must first
perform that auth action and then report the matching `session_id` through
`POST /api/module-events/session-status`. Direct logout initiated by the Super
App is recorded by the Super App after the module endpoint confirms it.

Deleting one or all login-history entries removes only non-active history rows.
Active session records are retained, and account rows are never deleted by
logout or history deletion.
