import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getAnalytics, isSupported, type Analytics } from "firebase/analytics";
import { getFirestore, type Firestore } from "firebase/firestore";

const FIREBASE_ENV_KEYS = {
  apiKey: "VITE_FIREBASE_API_KEY",
  authDomain: "VITE_FIREBASE_AUTH_DOMAIN",
  projectId: "VITE_FIREBASE_PROJECT_ID",
  storageBucket: "VITE_FIREBASE_STORAGE_BUCKET",
  messagingSenderId: "VITE_FIREBASE_MESSAGING_SENDER_ID",
  appId: "VITE_FIREBASE_APP_ID",
  measurementId: "VITE_FIREBASE_MEASUREMENT_ID",
} as const;

type FirebaseEnvKey = keyof typeof FIREBASE_ENV_KEYS;

type FirebaseClientConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId: string;
};

const readEnv = (envKey: string): string => {
  const envRecord = (import.meta.env ?? {}) as Record<string, string | undefined>;
  const value = envRecord[envKey];
  if (!value) {
    throw new Error(`Falta la variable de entorno ${envKey}`);
  }
  return value;
};

const resolveFirebaseConfig = (): FirebaseClientConfig => {
  const entries = Object.entries(FIREBASE_ENV_KEYS).map(([internalKey, envKey]) => [
    internalKey,
    readEnv(envKey),
  ]);
  return Object.fromEntries(entries) as FirebaseClientConfig;
};

let firebaseConfigCache: FirebaseClientConfig | null = null;
let firebaseApp: FirebaseApp | null = null;
let analyticsInstance: Analytics | null = null;
let analyticsSupportedPromise: Promise<boolean> | null = null;
let firestoreInstance: Firestore | null = null;

const ensureConfig = (): FirebaseClientConfig => {
  if (firebaseConfigCache) {
    return firebaseConfigCache;
  }
  firebaseConfigCache = resolveFirebaseConfig();
  return firebaseConfigCache;
};

const ensureApp = (): FirebaseApp => {
  if (firebaseApp) {
    return firebaseApp;
  }
  const config = ensureConfig();
  firebaseApp = getApps().length ? getApps()[0]! : initializeApp(config);
  return firebaseApp;
};

export const initFirebaseClient = async () => {
  if (typeof window === "undefined") {
    return { app: null, analytics: null, db: null };
  }

  const app = ensureApp();

  if (!firestoreInstance) {
    firestoreInstance = getFirestore(app);
  }

  if (!analyticsSupportedPromise) {
    analyticsSupportedPromise = isSupported().catch(() => false);
  }

  if (!analyticsInstance && (await analyticsSupportedPromise)) {
    analyticsInstance = getAnalytics(app);
  }

  return { app, analytics: analyticsInstance, db: firestoreInstance };
};
