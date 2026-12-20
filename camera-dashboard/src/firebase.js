import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from './firebaseConfig.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle() {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutGoogle() {
  await signOut(auth);
}

export async function syncUserProfile(user) {
  if (!user || !user.uid || !user.email) return;
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const displayName = (user.displayName || user.email.split('@')[0] || 'Operator').slice(0, 120);
    const photoURL = user.photoURL ? user.photoURL.slice(0, 500) : '';
    if (!snap.exists()) {
      const payload = {
        uid: user.uid,
        displayName,
        email: user.email.slice(0, 254),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (photoURL) payload.photoURL = photoURL;
      await setDoc(ref, payload);
    } else {
      const update = {
        displayName,
        email: user.email.slice(0, 254),
        updatedAt: serverTimestamp(),
      };
      if (photoURL) update.photoURL = photoURL;
      await updateDoc(ref, update);
    }
  } catch (error) {
    // Non-fatal during initial profile sync if user's email isn't verified yet
    console.warn('Profile sync skipped:', error instanceof Error ? error.message : String(error));
  }
}

export async function listSupportTickets(uid) {
  if (!uid) return [];
  const path = 'supportTickets';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const createdIso = data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString();
        return {
          id: d.id,
          ticketCode: data.ticketCode,
          subject: data.subject,
          details: data.details,
          category: data.category,
          priority: data.priority,
          cameraName: data.cameraName || '',
          status: data.status,
          ownerEmail: data.ownerEmail,
          createdAt: createdIso,
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
    return [];
  }
}

export async function createSupportTicket(user, input) {
  if (!user?.uid || !user?.email) {
    throw new Error('Sign in with Google to submit a support request.');
  }
  const ticketId = `tk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ticketCode = `DN-${String(Math.floor(1000 + Math.random() * 8999))}`;
  const path = `supportTickets/${ticketId}`;
  const payload = {
    ticketCode,
    ownerId: user.uid,
    ownerEmail: user.email.slice(0, 254),
    subject: String(input.subject || '').trim().slice(0, 160),
    details: String(input.details || '').trim().slice(0, 4000),
    category: input.category,
    priority: input.priority,
    status: 'Open',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const cam = String(input.cameraName || '').trim().slice(0, 120);
  if (cam) payload.cameraName = cam;

  try {
    await setDoc(doc(db, 'supportTickets', ticketId), payload);
    return {
      id: ticketId,
      ...payload,
      cameraName: cam,
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
    return null;
  }
}

export async function resolveSupportTicket(ticketId) {
  const path = `supportTickets/${ticketId}`;
  try {
    await updateDoc(doc(db, 'supportTickets', ticketId), {
      status: 'Resolved',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
