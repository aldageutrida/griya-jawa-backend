# Supabase setup

This backend owns only application settings, dashboard modules, centralized
notifications, and module profiles/sessions. Warung Jati and Kang Jati business
data remain in their original Supabase projects and are accessed by the
frontend through their existing APIs.

Apply only these migrations to the integration Supabase project:

1. `20261209000000_app_settings_modules.sql` - `app_settings` and
   `app_modules`; both are readable by `anon` and `authenticated`.
2. `20261210000000_notifications_device_tokens.sql` - `notifications` and
   `device_tokens`; access is restricted to `service_role`.
3. `20261218000000_module_profiles_sessions.sql` - `modules`,
   `module_profiles`, and `module_sessions`; access is restricted to
   `service_role`.
4. `20261220000000_user_module_accounts_login_history.sql` -
   `user_module_accounts_griya` and `user_login_history_griya`; access is
   restricted to `service_role`.
5. `20261221000000_notifications_module_scoping.sql` - allows the same device
   FCM token to be registered for separate module accounts without replacing
   another module's token ownership.

Do not apply the business-schema, global-search, or mobile-auth migrations to
this integration project. Global search is not hosted here; the frontend
continues to use the existing Warung Jati and Kang Jati APIs.

The public `GET /api/modules` endpoint reads active, public rows from
`app_modules`. The separate `modules` table is the integration registry used
to validate module names. The older `module_profiles` and `module_sessions`
tables are not used by the Griya profile flow; that flow uses
`user_module_accounts_griya` and `user_login_history_griya`.

## Backend environment

Configure these values on the backend server only:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_KEY`
- `SUPABASE_ANON_KEY` - public key used to validate module access tokens when
  modules share this Supabase project. Module-specific URL/anon-key variables
  override these shared values when modules use separate projects.
- `FIREBASE_SERVICE_ACCOUNT_JSON` - service account for FCM delivery.
- `MODULE_API_KEYS` - JSON object with one API key per integrated module for
  trusted module-backend calls, or individual `<MODULE>_API_KEY` variables.
- `WARUNG_JATI_SUPABASE_URL` and `WARUNG_JATI_SUPABASE_ANON_KEY` - used by the
  backend to validate Warung Jati access tokens with that module's Supabase Auth.
- `KANG_JATI_SUPABASE_URL` and `KANG_JATI_SUPABASE_ANON_KEY` - used by the
  backend to validate Kang Jati access tokens with that module's Supabase Auth.
- Configure corresponding `SEJATI_*`, `AKSI_JATI_*`, and `BANK_DESIGN_*` Auth
  values when those modules are enabled. Modules sharing a Supabase project
  can use the same project URL and anon key.

Never expose the service-role key, Firebase credentials, or module API keys in
the Flutter app.
The module anon keys are public keys, but keep the backend copies in server
configuration. Never send a module access token to another module's API.

## API routes

- `GET /api/modules`
- `POST /api/device-tokens`
- `POST /api/send-notification`
- `GET /api/notifications`
- `POST /api/module-events/login`
- `POST /api/module-events/profile`
- `POST /api/module-events/logout`
- `POST /api/module-events/session-status`

Module event routes and server-to-server notification routes use the
module-specific API key in `X-API-Key`. The key is bound to the `module_name`
in the request; a Kang Jati key cannot send or register tokens for Sejati.
Never place these API keys in the Flutter app.

## Profile accounts and login history

The new `/api/profile/:moduleName/*` routes require the access token issued by
the selected module's Supabase Auth project in `Authorization: Bearer <token>`.
The backend validates it with that project's Auth API, derives the user ID and
profile from the verified user, and scopes every database operation to that
module and user. Do not use a client-supplied user ID as proof of ownership.

Available routes:

- `POST /api/profile/:moduleName/device-token` - register the signed-in user's
  FCM token using the module's verified Bearer access token. This is the
  frontend-safe token registration route; do not send module API keys from
  Flutter.
- `GET /api/profile/:moduleName/notifications?limit=50&offset=0` - retrieve
  only notifications addressed to the verified user in that module.
- `POST /api/profile/:moduleName/login` - record a fresh login and return its
  `session_id`. Optional body: `{"device_info":{"platform":"web"}}`.
- `GET /api/profile/:moduleName/accounts` - list accounts for the verified
  identity in that module (zero or one account). The Super App combines these
  with its per-device local list of previously used modules.
- `GET /api/profile/:moduleName/account` - compatibility alias for this list.
- `GET /api/profile/:moduleName/sessions?limit=50&offset=0` - list that
  account's login history.
- `POST /api/profile/:moduleName/logout` - body `{"session_id":"..."}`; marks
  the matching active history record as `logged_out`.
- `DELETE /api/profile/:moduleName/sessions/:sessionId` - delete one history
  record owned by the verified account.
- `DELETE /api/profile/:moduleName/sessions` - delete all history records for
  that account. This only deletes history; it does not revoke module tokens,
  log the user out, or delete the account.
- `POST /api/module-events/login` - trusted module backend upserts the account
  in `user_module_accounts_griya`, creates a new history row in
  `user_login_history_griya`, and receives the generated `session_id`.
- `POST /api/module-events/profile` - trusted module backend updates profile
  fields for an existing account.
- `POST /api/module-events/logout` - trusted module backend marks one active
  history row as `logged_out`; body includes `module_name`, `module_user_id`,
  and the `session_id` returned at login.
- `POST /api/module-events/session-status` - trusted module backend may mark
  one active session `expired` or `revoked`.
- `POST /api/send-notification` - trusted module backend sends
  `module_name`, `target_user_id`, `title`, and `body`, authenticated by that
  module's API key. The backend persists the notification and sends FCM to
  matching device tokens.
- `POST /api/device-tokens` and `GET /api/notifications` remain available for
  trusted module-backend integrations using module-specific keys.

For Flutter, request notification permission and obtain an FCM token with
Firebase Messaging, then send it to the frontend-safe device-token endpoint
with the current module's Supabase Bearer access token. Do not call the
server-to-server endpoints from Flutter because their module API keys are
secrets.

Use one login recording path per login: preferably the trusted module backend
event, or the token-verified profile login route, but not both. The profile
read and history routes verify that module's current Supabase access token and
scope queries to the verified user ID. Without global authentication, the
server cannot securely enumerate a person's accounts across modules; the Super
App keeps the previously used account list locally per device and requests each
module account only with that module's valid token. Do not copy access/refresh
tokens into the local account list or send them to the central database.

Logging out updates history but does not itself revoke a module token; the
module's Supabase Auth SDK remains responsible for the actual sign-out.
Deleting one or all history rows never deletes the account or terminates a
module session.

The supplied web deploy folders contain compiled Flutter output, not Dart
source, so frontend API calls and local account-list persistence must be wired
in the source project and then rebuilt.
