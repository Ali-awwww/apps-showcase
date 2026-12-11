import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

// SPEC-D1 S10: Firestore is gone from the client — Auth stays on
// Firebase, all chat data goes through the API (src/services/apiClient).
// The database handle, the connection test, the Firestore error helper
// and its operation enum were deleted with the Firestore SDK import.
const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
