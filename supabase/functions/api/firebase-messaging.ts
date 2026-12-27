
interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface FirebaseMessage {
  tokens: string[];
  notification: {
    title: string;
    body: string;
  };
  data?: Record<string, string>;
}

interface FirebaseSendResult {
  successCount: number;
  failureCount: number;
}

let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

function base64UrlEncode(value: string | Uint8Array): string {
  const bytes = typeof value === 'string'
    ? new TextEncoder().encode(value)
    : value;

  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function getServiceAccount(): FirebaseServiceAccount {
  const raw = Deno.env.get('FIREBASE_SERVICE_ACCOUNT_JSON');

  if (!raw) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON belum dikonfigurasi.'
    );
  }

  let account: FirebaseServiceAccount;

  try {
    account = JSON.parse(raw);
  } catch {
    throw new Error(
      'Format FIREBASE_SERVICE_ACCOUNT_JSON tidak valid.'
    );
  }

  if (
    !account.project_id ||
    !account.client_email ||
    !account.private_key
  ) {
    throw new Error(
      'Konfigurasi Firebase Service Account tidak lengkap.'
    );
  }

  return account;
}

async function getAccessToken(
  account: FirebaseServiceAccount
): Promise<string> {
  if (
    cachedAccessToken &&
    Date.now() < tokenExpiresAt - 60000
  ) {
    return cachedAccessToken;
  }

  const tokenUri =
    account.token_uri || 'https://oauth2.googleapis.com/token';

  const now = Math.floor(Date.now() / 1000);

  const header = base64UrlEncode(
    JSON.stringify({
      alg: 'RS256',
      typ: 'JWT'
    })
  );

  const payload = base64UrlEncode(
    JSON.stringify({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: tokenUri,
      iat: now,
      exp: now + 3600
    })
  );

  const unsignedToken = `${header}.${payload}`;

  const privateKeyPem = account.private_key
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s/g, '');

  const privateKeyBytes = Uint8Array.from(
    atob(privateKeyPem),
    (char) => char.charCodeAt(0)
  );

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    privateKeyBytes,
    {
      name: 'RSASSA-PKCS1-v1_5',
      hash: 'SHA-256'
    },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(unsignedToken)
  );

  const assertion =
    `${unsignedToken}.${base64UrlEncode(new Uint8Array(signature))}`;

  const response = await fetch(tokenUri, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });

  if (!response.ok) {
    const errorText = await response.text();

    console.error('Firebase OAuth error:', errorText);

    throw new Error(
      'Gagal mendapatkan access token Firebase.'
    );
  }

  const result = await response.json();

  if (
    typeof result.access_token !== 'string' ||
    typeof result.expires_in !== 'number'
  ) {
    throw new Error(
      'Respons access token Firebase tidak valid.'
    );
  }

cachedAccessToken = result.access_token;
tokenExpiresAt = Date.now() + result.expires_in * 1000;

return result.access_token;
}

async function sendToDevice(
  projectId: string,
  accessToken: string,
  token: string,
  message: FirebaseMessage
): Promise<boolean> {
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        message: {
          token,
          notification: message.notification,
          data: message.data ?? {}
        }
      })
    }
  );

  if (!response.ok) {
    const errorText = await response.text();

    console.error('Firebase send error:', errorText);

    return false;
  }

  return true;
}

export function getFirebaseMessaging() {
  return {
    async sendEachForMulticast(
      message: FirebaseMessage
    ): Promise<FirebaseSendResult> {
      if (!message.tokens || message.tokens.length === 0) {
        return {
          successCount: 0,
          failureCount: 0
        };
      }

      const account = getServiceAccount();
      const accessToken = await getAccessToken(account);

      const results = await Promise.all(
        message.tokens.map((token) =>
          sendToDevice(
            account.project_id,
            accessToken,
            token,
            message
          )
        )
      );

      const successCount = results.filter(Boolean).length;

      return {
        successCount,
        failureCount: results.length - successCount
      };
    }
  };
}
