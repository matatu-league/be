import admin from './firebase/config.js';

export const  generateToken = (_id) => {
  try {
    const customToken = await admin.auth().createCustomToken(_id);
    console.log('Custom Token:', customToken);
    
    // Exchange for ID token using REST API
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${process.env.FIREBASE_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: customToken, returnSecureToken: true }),
      }
    );
    
    const data = await response.json();
    console.log('ID Token:', data.idToken);
  } catch (error) {
    console.error('Error:', error);
  }
}
