import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import { getAnalytics, isSupported as isAnalyticsSupported } from 'firebase/analytics';

const firebaseConfig = {
  apiKey: 'AIzaSyBE7QnjWQo3vMh9ZPPpus8TCPlXN34fxNI',
  authDomain: 'schol-bus-e7a47.firebaseapp.com',
  databaseURL: 'https://schol-bus-e7a47-default-rtdb.firebaseio.com',
  projectId: 'schol-bus-e7a47',
  storageBucket: 'schol-bus-e7a47.firebasestorage.app',
  messagingSenderId: '328940314773',
  appId: '1:328940314773:web:5b67434c6e912ea2b23b9c',
  measurementId: 'G-VEVLHW3Q4Y',
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager(),
  }),
});

export let analytics = null;
isAnalyticsSupported()
  .then((supported) => {
    if (supported) analytics = getAnalytics(app);
  })
  .catch(() => {});
