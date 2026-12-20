const firebaseAdmin = require('firebase-admin');

function getFirebaseMessaging() {
  if (!firebaseAdmin.apps.length) {
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!serviceAccountJson) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON belum dikonfigurasi.');
    }

    const serviceAccount = JSON.parse(serviceAccountJson);
    firebaseAdmin.initializeApp({
      credential: firebaseAdmin.credential.cert(serviceAccount)
    });
  }

  return firebaseAdmin.messaging();
}

module.exports = getFirebaseMessaging;
