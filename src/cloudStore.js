import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  runTransaction,
  writeBatch,
  query,
  where,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { nextCounterValue } from './utils';

export const getCloudUid = () => auth.currentUser?.uid || null;

const requireUid = () => {
  const uid = getCloudUid();
  if (!uid) throw new Error('Not signed in');
  return uid;
};

const safeMetaId = (key) => encodeURIComponent(String(key || 'default'));

const OPTIONAL_STRING_FIELDS = new Set(['name', 'notes', 'email', 'displayName', 'photoURL']);

export function stripUndefined(val) {
  if (val === undefined) return undefined;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.map(stripUndefined).filter((v) => v !== undefined);
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v === undefined) continue;
    if (v === null && OPTIONAL_STRING_FIELDS.has(k)) continue;
    const cleaned = stripUndefined(v);
    if (cleaned !== undefined) out[k] = cleaned;
  }
  return out;
}

export const genDocId = () => {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch { /* fallback below */ }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};

export async function fsGetAll(colName) {
  const uid = requireUid();
  const snap = await getDocs(collection(db, 'users', uid, colName));
  return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

export async function fsGetDoc(colName, id) {
  const uid = requireUid();
  const snap = await getDoc(doc(db, 'users', uid, colName, String(id)));
  return snap.exists() ? { ...snap.data(), id: snap.id } : null;
}

export async function fsSaveDoc(colName, item) {
  const uid = requireUid();
  const id = String(item?.id || genDocId());
  const payload = stripUndefined({ ...item, id, updatedAt: new Date().toISOString() });
  await setDoc(doc(db, 'users', uid, colName, id), payload);
  return payload;
}

export async function fsDeleteDoc(colName, id) {
  const uid = requireUid();
  await deleteDoc(doc(db, 'users', uid, colName, String(id)));
  return { ok: true };
}

export async function fsGetMeta(key) {
  const uid = requireUid();
  const snap = await getDoc(doc(db, 'users', uid, 'meta', safeMetaId(key)));
  return snap.exists() ? snap.data()?.value ?? null : null;
}

export async function fsSetMeta(key, value) {
  const uid = requireUid();
  const cleaned = stripUndefined({ value: value === undefined ? null : value, updatedAt: new Date().toISOString() });
  await setDoc(doc(db, 'users', uid, 'meta', safeMetaId(key)), cleaned);
  return value;
}

export async function fsIncrementCounter(key, start = 1) {
  const uid = requireUid();
  const ref = doc(db, 'users', uid, 'meta', safeMetaId(key));
  const next = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists() ? snap.data()?.value : null;
    const val = nextCounterValue(current, start);
    tx.set(ref, { value: val, updatedAt: new Date().toISOString() });
    return val;
  });
  return next;
}

export async function fsSaveBill(bill, { overwrite = false } = {}) {
  const uid = requireUid();
  const id = String(bill?.id || genDocId());
  const billsCol = collection(db, 'users', uid, 'bills');

  if (!overwrite && bill?.invoiceNumber) {
    const q = query(billsCol, where('invoiceNumber', '==', bill.invoiceNumber));
    const dupSnap = await getDocs(q);
    const conflict = dupSnap.docs.find((d) => d.id !== id);
    if (conflict) {
      const err = new Error(`Invoice number "${bill.invoiceNumber}" already exists.`);
      err.status = 409;
      throw err;
    }
  }

  const payload = stripUndefined({ ...bill, id, updatedAt: new Date().toISOString() });
  await setDoc(doc(db, 'users', uid, 'bills', id), payload);
  return payload;
}

export async function fsDeleteBill(id) {
  const uid = requireUid();
  const docId = String(id);
  const billRef = doc(db, 'users', uid, 'bills', docId);
  const snap = await getDoc(billRef);
  if (snap.exists()) {
    await setDoc(doc(db, 'users', uid, 'trash', docId), {
      ...snap.data(),
      id: docId,
      trashedAt: new Date().toISOString(),
    });
    await deleteDoc(billRef);
  }
  return { ok: true };
}

export async function fsRestoreTrashedBill(id) {
  const uid = requireUid();
  const docId = String(id);
  const trashRef = doc(db, 'users', uid, 'trash', docId);
  const snap = await getDoc(trashRef);
  if (snap.exists()) {
    const data = { ...snap.data(), id: docId };
    delete data.trashedAt;
    await setDoc(doc(db, 'users', uid, 'bills', docId), data);
    await deleteDoc(trashRef);
  }
  return { ok: true };
}

export async function fsGetProfile() {
  const uid = requireUid();
  const snap = await getDoc(doc(db, 'users', uid, 'meta', 'primary_profile'));
  return snap.exists() ? snap.data()?.value || {} : {};
}

export async function fsSaveProfile(profile) {
  const uid = requireUid();
  const cleaned = stripUndefined({ value: profile || {}, updatedAt: new Date().toISOString() });
  await setDoc(doc(db, 'users', uid, 'meta', 'primary_profile'), cleaned);
  return profile;
}

const CLOUD_COLLECTIONS = [
  ['bills', 'bills'],
  ['clients', 'clients'],
  ['termsTemplates', 'templates'],
  ['products', 'products'],
  ['productions', 'productions'],
  ['expenses', 'expenses'],
  ['cashBook', 'cashBook'],
  ['recurring', 'recurring'],
  ['receipts', 'receipts'],
  ['purchases', 'purchases'],
  ['purchaseOrders', 'purchaseOrders'],
  ['profiles', 'profiles'],
];

export async function fsExportAll() {
  const uid = requireUid();
  const out = { profile: await fsGetProfile(), meta: {} };
  await Promise.all(
    CLOUD_COLLECTIONS.map(async ([exportKey, colName]) => {
      out[exportKey] = await fsGetAll(colName);
    })
  );
  const metaSnap = await getDocs(collection(db, 'users', uid, 'meta'));
  metaSnap.docs.forEach((d) => {
    if (d.id === 'primary_profile') return;
    try {
      out.meta[decodeURIComponent(d.id)] = d.data()?.value;
    } catch {
      out.meta[d.id] = d.data()?.value;
    }
  });
  return out;
}

export async function fsImportAll(payload) {
  const uid = requireUid();
  const ops = [];

  if (payload.profile) {
    ops.push({
      ref: doc(db, 'users', uid, 'meta', 'primary_profile'),
      data: stripUndefined({ value: payload.profile, updatedAt: new Date().toISOString() }),
    });
  }

  for (const [exportKey, colName] of CLOUD_COLLECTIONS) {
    const list = payload[exportKey];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || genDocId());
      ops.push({
        ref: doc(db, 'users', uid, colName, id),
        data: stripUndefined({ ...item, id }),
      });
    }
  }

  if (payload.meta && typeof payload.meta === 'object') {
    for (const [k, v] of Object.entries(payload.meta)) {
      ops.push({
        ref: doc(db, 'users', uid, 'meta', safeMetaId(k)),
        data: stripUndefined({ value: v === undefined ? null : v }),
      });
    }
  }

  const CHUNK = 450;
  for (let i = 0; i < ops.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + CHUNK)) {
      batch.set(op.ref, op.data, { merge: true });
    }
    await batch.commit();
  }
  return { ok: true, imported: ops.length };
}
