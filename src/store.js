// Hybrid Cloud Firestore + Local Express API storage
// When signed in via Firebase Auth, all business data persists to Cloud Firestore
// under users/{uid}/... (with offline IndexedDB persistence). Falls back to
// local Express /api/* JSON storage if unauthenticated.

import { getFinancialYearLabel, parseLocalDate, nextCounterValue, startFor, numberSeriesFor, counterKeyFor, formatDocNumber, INVOICE_TYPES, savedPdfNameFor, stockUpdates } from './utils';
import { poCounterKey, formatPoNumber } from './utils/purchaseOrders';
import { logProblem } from './utils/problemLog';
import {
  getCloudUid,
  fsGetAll,
  fsGetDoc,
  fsSaveDoc,
  fsDeleteDoc,
  fsGetMeta,
  fsSetMeta,
  fsIncrementCounter,
  fsSaveBill,
  fsDeleteBill,
  fsRestoreTrashedBill,
  fsGetProfile,
  fsSaveProfile,
  fsExportAll,
  fsImportAll,
} from './cloudStore';

const API = '/api';

const logApiProblem = (options, url, status, message) => {
  logProblem({ kind: 'api', message, api: { method: options.method || 'GET', path: url, status } });
};

async function apiFetch(url, options = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
  } catch (e) {
    logApiProblem(options, url, 0, e?.message || 'Network error');
    if (e && typeof e === 'object') e.problemLogged = true;
    throw e;
  }
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON body */ }
    const err = new Error(body?.error || `API error: ${res.status}`);
    err.status = res.status;
    err.body = body;
    if (res.status >= 500) {
      logApiProblem(options, url, res.status, err.message);
      err.problemLogged = true;
    }
    throw err;
  }
  return res.json();
}

// ---- PIN lock ----
export const getLockStatus = () => apiFetch(`${API}/lock`);
export const verifyPin = (pin) => apiFetch(`${API}/lock/verify`, { method: 'POST', body: JSON.stringify({ pin }) });
export const setLockPin = (pin, currentPin) => apiFetch(`${API}/lock/set`, { method: 'POST', body: JSON.stringify({ pin, currentPin }) });

export const getMetaValue = async (key) => {
  if (getCloudUid()) return fsGetMeta(key);
  const res = await apiFetch(`${API}/meta/${encodeURIComponent(key)}`);
  return res?.value ?? null;
};

// ---- Invoice Number Settings ----
const DEFAULT_INV_SETTINGS = {
  format: 'branded',
  brandPrefix: '',
  separator: '/',
  showFinYear: true,
  startNumber: 1,
  padDigits: 4,
};

export const getInvoiceNumberSettings = async () => {
  if (getCloudUid()) {
    const value = await fsGetMeta('invoiceNumberSettings');
    return { ...DEFAULT_INV_SETTINGS, ...(value || {}) };
  }
  const { value } = await apiFetch(`${API}/meta/invoiceNumberSettings`);
  return { ...DEFAULT_INV_SETTINGS, ...(value || {}) };
};

export const saveInvoiceNumberSettings = async (settings) => {
  if (getCloudUid()) return fsSetMeta('invoiceNumberSettings', settings);
  await apiFetch(`${API}/meta/invoiceNumberSettings`, {
    method: 'POST',
    body: JSON.stringify({ value: settings }),
  });
};

export const getNumberSeriesMap = async () => {
  if (getCloudUid()) {
    const value = await fsGetMeta('invoiceNumberSeries');
    return value && typeof value === 'object' ? value : {};
  }
  const { value } = await apiFetch(`${API}/meta/invoiceNumberSeries`);
  return value && typeof value === 'object' ? value : {};
};

export const saveNumberSeriesMap = async (map) => {
  if (getCloudUid()) return fsSetMeta('invoiceNumberSeries', map || {});
  return apiFetch(`${API}/meta/invoiceNumberSeries`, {
    method: 'POST', body: JSON.stringify({ value: map || {} }),
  });
};

export const renameNumberSeries = async (from, to) => {
  if (getCloudUid()) {
    if (!from || !to || from === to) return { ok: true };
    const map = await getNumberSeriesMap();
    if (map[from]) {
      map[to] = map[from];
      delete map[from];
      await saveNumberSeriesMap(map);
    }
    return { ok: true };
  }
  return apiFetch(`${API}/number-series/rename`, {
    method: 'POST', body: JSON.stringify({ from, to }),
  });
};

export const getNumberSeries = async (businessKey) => {
  const [shared, map] = await Promise.all([getInvoiceNumberSettings(), businessKey ? getNumberSeriesMap() : {}]);
  return numberSeriesFor(shared, map, businessKey);
};

// ---- Cost Centres ----
export const getCostCentres = async () => {
  if (getCloudUid()) {
    const value = await fsGetMeta('costCentres');
    return Array.isArray(value) ? value : [];
  }
  const { value } = await apiFetch(`${API}/meta/costCentres`);
  return Array.isArray(value) ? value : [];
};

export const saveCostCentres = async (list) => {
  if (getCloudUid()) return fsSetMeta('costCentres', list || []);
  return apiFetch(`${API}/meta/costCentres`, {
    method: 'POST', body: JSON.stringify({ value: list || [] }),
  });
};

// ---- Stock-alert Settings ----
const DEFAULT_STOCK_ALERT_SETTINGS = {
  enabled: true,
  threshold: 5,
};

export const getStockAlertSettings = async () => {
  if (getCloudUid()) {
    const value = await fsGetMeta('stockAlertSettings');
    return { ...DEFAULT_STOCK_ALERT_SETTINGS, ...(value || {}) };
  }
  const { value } = await apiFetch(`${API}/meta/stockAlertSettings`);
  return { ...DEFAULT_STOCK_ALERT_SETTINGS, ...(value || {}) };
};

export const saveStockAlertSettings = async (settings) => {
  if (getCloudUid()) return fsSetMeta('stockAlertSettings', settings);
  await apiFetch(`${API}/meta/stockAlertSettings`, {
    method: 'POST',
    body: JSON.stringify({ value: settings }),
  });
};

export const applyStockChanges = async (changes) => {
  const ids = Object.keys(changes || {}).filter((id) => changes[id]);
  if (!ids.length) return [];
  const products = await getAllProducts();
  const saved = [];
  for (const next of stockUpdates(products, changes)) {
    await saveProduct(next);
    saved.push(next);
  }
  return saved;
};

// ---- Invoice Display Options ----
export const getInvoiceDisplayOptions = async () => {
  if (getCloudUid()) return (await fsGetMeta('invoiceDisplayOptions')) || null;
  const { value } = await apiFetch(`${API}/meta/invoiceDisplayOptions`);
  return value || null;
};

export const saveInvoiceDisplayOptions = async (options) => {
  if (getCloudUid()) return fsSetMeta('invoiceDisplayOptions', options);
  await apiFetch(`${API}/meta/invoiceDisplayOptions`, {
    method: 'POST',
    body: JSON.stringify({ value: options }),
  });
};

export const patchInvoiceDefaults = async (patch) => {
  if (!patch || !Object.keys(patch).length) return;
  try {
    const local = JSON.parse(localStorage.getItem('freegstbill_invoiceOptions') || '{}');
    localStorage.setItem('freegstbill_invoiceOptions', JSON.stringify({ ...local, ...patch }));
  } catch { /* ignore */ }
  try {
    const server = (await getInvoiceDisplayOptions()) || {};
    await saveInvoiceDisplayOptions({ ...server, ...patch });
  } catch { /* ignore */ }
};

// ---- Region preference ----
const REGION_KEY = 'gst_regionMode';
export const getRegionMode = () => {
  try { return localStorage.getItem(REGION_KEY) || 'both'; } catch { return 'both'; }
};
export const setRegionMode = (mode) => {
  if (!['india', 'international', 'both'].includes(mode)) return;
  try { localStorage.setItem(REGION_KEY, mode); } catch { /* ignore */ }
  if (getCloudUid()) {
    fsSetMeta('regionMode', mode).catch(() => {});
  } else {
    apiFetch(`${API}/meta/regionMode`, { method: 'POST', body: JSON.stringify({ value: mode }) }).catch(() => {});
  }
};

// ---- Enabled feature modules ----
const MODULES_KEY = 'gst_enabledModules';
export const getEnabledModules = () => {
  try {
    const raw = localStorage.getItem(MODULES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
};
const MENU_EVENT = 'fgsb-menu-changed';
const menuChanged = () => { try { window.dispatchEvent(new Event(MENU_EVENT)); } catch { /* no window */ } };
export const onMenuChanged = (fn) => {
  window.addEventListener(MENU_EVENT, fn);
  return () => window.removeEventListener(MENU_EVENT, fn);
};
export const setEnabledModules = (map) => {
  try { localStorage.setItem(MODULES_KEY, JSON.stringify(map || {})); } catch { /* ignore */ }
  if (getCloudUid()) {
    fsSetMeta('enabledModules', map || {}).catch(() => {});
  } else {
    apiFetch(`${API}/meta/enabledModules`, { method: 'POST', body: JSON.stringify({ value: map || {} }) }).catch(() => {});
  }
  menuChanged();
};

const BUSINESS_TYPE_KEY = 'gst_businessType';
export const getBusinessType = () => {
  try { return localStorage.getItem(BUSINESS_TYPE_KEY) || null; } catch { return null; }
};
export const setBusinessType = (id) => {
  try { localStorage.setItem(BUSINESS_TYPE_KEY, id); } catch { /* ignore */ }
};
const MENU_ORDER_KEY = 'gst_menuOrder';
export const getMenuOrder = () => {
  try {
    const v = JSON.parse(localStorage.getItem(MENU_ORDER_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
};
export const setMenuOrder = (order) => {
  try {
    if (order?.length) localStorage.setItem(MENU_ORDER_KEY, JSON.stringify(order));
    else localStorage.removeItem(MENU_ORDER_KEY);
  } catch { /* ignore */ }
  menuChanged();
};

// ---- Invoice counter ----
export const getNextInvoiceNumber = async (prefix = 'INV', { peek = false, explicitPrefix = false, invoiceType = null, businessKey = '', invoiceDate = '' } = {}) => {
  const settings = await getNumberSeries(businessKey);
  const typePrefix = settings.own ? (INVOICE_TYPES[invoiceType]?.prefix || prefix) : prefix;
  const key = counterKeyFor(typePrefix, settings, businessKey);
  const start = invoiceType ? startFor(invoiceType, settings) : 1;
  let next;
  if (getCloudUid()) {
    if (peek) {
      const current = await fsGetMeta(key);
      next = nextCounterValue(current, start);
    } else {
      next = await fsIncrementCounter(key, start);
    }
  } else if (peek) {
    const { value: current } = await apiFetch(`${API}/meta/${encodeURIComponent(key)}`);
    next = nextCounterValue(current, start);
  } else {
    const inc = await apiFetch(`${API}/meta/${encodeURIComponent(key)}/increment`, { method: 'POST', body: JSON.stringify({ start }) });
    next = inc.value;
  }

  return formatDocNumber({
    settings, typePrefix, next,
    explicitPrefix: settings.own ? false : explicitPrefix,
    fyLabel: getFinancialYearLabel(invoiceDate ? parseLocalDate(invoiceDate) : new Date()),
  });
};

// ---- Bills ----
export const saveBill = async (bill, { overwrite = false } = {}) => {
  if (getCloudUid()) return fsSaveBill(bill, { overwrite });
  const qs = overwrite ? '?overwrite=1' : '';
  return apiFetch(`${API}/bills${qs}`, { method: 'POST', body: JSON.stringify(bill) });
};

export const getAllBills = async () => {
  if (getCloudUid()) return fsGetAll('bills');
  return apiFetch(`${API}/bills`);
};

export const deleteBill = async (id) => {
  if (getCloudUid()) return fsDeleteBill(id);
  return apiFetch(`${API}/bills/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Backups + Trash ----
export const getBackupsList = async () => apiFetch(`${API}/backups`);
export const restoreBackup = async (date) => apiFetch(`${API}/backups/${encodeURIComponent(date)}/restore`, { method: 'POST', body: JSON.stringify({}) });
export const triggerBackup = async () => apiFetch(`${API}/backups/now`, { method: 'POST', body: JSON.stringify({}) });
export const deleteBackup = async (date) => apiFetch(`${API}/backups/${encodeURIComponent(date)}`, { method: 'DELETE' });
export const getBackupFolder = async () => apiFetch(`${API}/backup-folder`);
export const setBackupFolder = async (folder) => apiFetch(`${API}/backup-folder`, { method: 'POST', body: JSON.stringify({ path: folder }) });

export const getTrashedBills = async () => {
  if (getCloudUid()) return fsGetAll('trash');
  return apiFetch(`${API}/trash`);
};
export const restoreTrashedBill = async (id) => {
  if (getCloudUid()) return fsRestoreTrashedBill(id);
  return apiFetch(`${API}/trash/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({}) });
};
export const purgeTrashedBill = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('trash', id);
  return apiFetch(`${API}/trash/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Profile ----
export const saveProfile = async (profile) => {
  if (getCloudUid()) return fsSaveProfile(profile);
  return apiFetch(`${API}/profile`, { method: 'POST', body: JSON.stringify(profile) });
};

export const getProfile = async () => {
  if (getCloudUid()) return fsGetProfile();
  return apiFetch(`${API}/profile`);
};

// ---- Saved Clients ----
export const saveClient = async (client) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('clients', client);
    client.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/clients`, { method: 'POST', body: JSON.stringify(client) });
  if (res.id) client.id = res.id;
  return client;
};

export const getAllClients = async () => {
  if (getCloudUid()) return fsGetAll('clients');
  return apiFetch(`${API}/clients`);
};

export const deleteClient = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('clients', id);
  return apiFetch(`${API}/clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Terms Templates ----
export const getTermsTemplates = async () => {
  if (getCloudUid()) return fsGetAll('templates');
  return apiFetch(`${API}/templates`);
};

export const saveTermsTemplate = async (template) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('templates', template);
    template.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/templates`, { method: 'POST', body: JSON.stringify(template) });
  if (res.id) template.id = res.id;
  return template;
};

export const deleteTermsTemplate = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('templates', id);
  return apiFetch(`${API}/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Products / Inventory ----
export const getAllProducts = async () => {
  if (getCloudUid()) return fsGetAll('products');
  return apiFetch(`${API}/products`);
};

export const saveProduct = async (product) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('products', product);
    product.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/products`, { method: 'POST', body: JSON.stringify(product) });
  if (res.id) product.id = res.id;
  return product;
};

export const deleteProduct = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('products', id);
  return apiFetch(`${API}/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Production ----
export const getAllProductions = async () => {
  if (getCloudUid()) return fsGetAll('productions');
  return apiFetch(`${API}/productions`);
};
export const saveProduction = async (entry) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('productions', entry);
    if (entry?.stockApplied && Object.keys(entry.stockApplied).length) {
      await applyStockChanges(entry.stockApplied);
    }
    return saved;
  }
  return apiFetch(`${API}/productions`, { method: 'POST', body: JSON.stringify(entry) });
};
export const deleteProduction = async (id) => {
  if (getCloudUid()) {
    const existing = await fsGetDoc('productions', id);
    if (existing?.stockApplied && Object.keys(existing.stockApplied).length) {
      const reversed = {};
      for (const [pid, delta] of Object.entries(existing.stockApplied)) {
        reversed[pid] = -(Number(delta) || 0);
      }
      await applyStockChanges(reversed);
    }
    return fsDeleteDoc('productions', id);
  }
  return apiFetch(`${API}/productions/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Expenses ----
export const getAllExpenses = async () => {
  if (getCloudUid()) return fsGetAll('expenses');
  return apiFetch(`${API}/expenses`);
};

export const saveExpense = async (expense) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('expenses', expense);
    expense.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/expenses`, { method: 'POST', body: JSON.stringify(expense) });
  if (res.id) expense.id = res.id;
  return expense;
};

export const deleteExpense = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('expenses', id);
  return apiFetch(`${API}/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Purchases ----
export const getAllPurchases = async () => {
  if (getCloudUid()) return fsGetAll('purchases');
  return apiFetch(`${API}/purchases`);
};

export const savePurchase = async (purchase) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('purchases', purchase);
    purchase.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/purchases`, { method: 'POST', body: JSON.stringify(purchase) });
  if (res.id) purchase.id = res.id;
  return purchase;
};

export const deletePurchase = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('purchases', id);
  return apiFetch(`${API}/purchases/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Purchase orders ----
export const getAllPurchaseOrders = async () => {
  if (getCloudUid()) return fsGetAll('purchaseOrders');
  return apiFetch(`${API}/purchase-orders`);
};

export const savePurchaseOrder = async (order) => {
  if (getCloudUid()) return fsSaveDoc('purchaseOrders', order);
  const res = await apiFetch(`${API}/purchase-orders`, { method: 'POST', body: JSON.stringify(order) });
  return res.id ? { ...order, id: res.id } : order;
};

export const getNextPoNumber = async ({ peek = false, businessKey = '', date = '' } = {}) => {
  const rawKey = poCounterKey(businessKey);
  let next;
  if (getCloudUid()) {
    next = peek
      ? nextCounterValue(await fsGetMeta(rawKey))
      : await fsIncrementCounter(rawKey, 1);
  } else {
    const key = encodeURIComponent(rawKey);
    next = peek
      ? nextCounterValue((await apiFetch(`${API}/meta/${key}`)).value)
      : (await apiFetch(`${API}/meta/${key}/increment`, { method: 'POST', body: JSON.stringify({}) })).value;
  }
  return formatPoNumber(next, date);
};

// ---- Recurring Invoices ----
export const getAllRecurring = async () => {
  if (getCloudUid()) return fsGetAll('recurring');
  return apiFetch(`${API}/recurring`);
};

export const saveRecurring = async (item) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('recurring', item);
    item.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/recurring`, { method: 'POST', body: JSON.stringify(item) });
  if (res.id) item.id = res.id;
  return item;
};

export const generateRecurringNow = async (id) => {
  return apiFetch(`${API}/recurring/${encodeURIComponent(id)}/generate`, { method: 'POST', body: JSON.stringify({}) });
};

export const deleteRecurring = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('recurring', id);
  return apiFetch(`${API}/recurring/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Cash book ----
export const getAllCashEntries = async () => {
  if (getCloudUid()) return fsGetAll('cashBook');
  return apiFetch(`${API}/cash-book`);
};
export const saveCashEntry = async (entry) => {
  if (getCloudUid()) return fsSaveDoc('cashBook', entry);
  return (await apiFetch(`${API}/cash-book`, { method: 'POST', body: JSON.stringify(entry) })).entry;
};
export const deleteCashEntry = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('cashBook', id);
  return apiFetch(`${API}/cash-book/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Receipts / Payment Vouchers ----
export const getAllReceipts = async () => {
  if (getCloudUid()) return fsGetAll('receipts');
  return apiFetch(`${API}/receipts`);
};

export const saveReceipt = async (receipt) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('receipts', receipt);
    receipt.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/receipts`, { method: 'POST', body: JSON.stringify(receipt) });
  if (res.id) receipt.id = res.id;
  return receipt;
};

export const markSavedPdfCancelled = (bill, cancelled) => apiFetch(`${API}/saved-pdf/cancel-mark`, {
  method: 'POST', body: JSON.stringify({ ...savedPdfNameFor(bill), cancelled }),
}).catch(() => ({ ok: false }));

export const trashSavedPdf = (bill) => apiFetch(`${API}/trash-pdf`, {
  method: 'POST', body: JSON.stringify(savedPdfNameFor(bill)),
}).catch(() => ({ ok: false }));

export const deleteReceipt = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('receipts', id);
  return apiFetch(`${API}/receipts/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Business Profiles (multi-business) ----
export const getAllProfiles = async () => {
  if (getCloudUid()) return fsGetAll('profiles');
  return apiFetch(`${API}/profiles`);
};

export const saveBusinessProfile = async (profile) => {
  if (getCloudUid()) {
    const saved = await fsSaveDoc('profiles', profile);
    profile.id = saved.id;
    return saved;
  }
  const res = await apiFetch(`${API}/profiles`, { method: 'POST', body: JSON.stringify(profile) });
  if (res.id) profile.id = res.id;
  return profile;
};

export const deleteBusinessProfile = async (id) => {
  if (getCloudUid()) return fsDeleteDoc('profiles', id);
  return apiFetch(`${API}/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

// ---- Export / Import ----
const EXPORTABLE_LOCALSTORAGE_KEYS = [
  'gst_customUnits',
  'gst_regionMode',
  'gst_enabledModules',
  'gst_businessType',
  'gst_offlineMode',
  'gst_menuOrder',
  'gst_filing_status',
  'gst_printSettings',
  'gst_itrCalcInputs',
  'gst_itrPresumptive',
  'gst_itrAdvanceTax',
  'gst_stockAlertSettings',
  'freegstbill_invoiceOptions',
  'freegstbill_theme',
  'freegstbill_onboarded',
  'freegstbill_dismissedUpdate',
  'freegstbill_pwa_dismissed_at',
];

const EXPORTABLE_LOCALSTORAGE_PREFIXES = [
  'gst_lastUsedAccountId_',
];

const collectLocalStorage = () => {
  const out = {};
  EXPORTABLE_LOCALSTORAGE_KEYS.forEach(k => {
    try { const v = localStorage.getItem(k); if (v !== null) out[k] = v; } catch { /* sandboxed */ }
  });
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (EXPORTABLE_LOCALSTORAGE_PREFIXES.some(p => k.startsWith(p))) {
        out[k] = localStorage.getItem(k);
      }
    }
  } catch { /* sandboxed */ }
  return out;
};

const isRestorable = (k) => EXPORTABLE_LOCALSTORAGE_KEYS.includes(k)
  || EXPORTABLE_LOCALSTORAGE_PREFIXES.some(p => k.startsWith(p));

const restoreLocalStorage = (map) => {
  if (!map || typeof map !== 'object') return;
  Object.entries(map).forEach(([k, v]) => {
    if (!isRestorable(k)) return;
    try { localStorage.setItem(k, v); } catch { /* ignore */ }
  });
};

let cachedAppVersion = null;
const getAppVersion = async () => {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const { current } = await apiFetch(`${API}/version`);
    if (current) { cachedAppVersion = current; return current; }
  } catch { /* server down */ }
  return 'unknown';
};

export const runUpdateNow = async () => {
  try {
    const res = await fetch('/api/control-panel/launch-script', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update' }),
    });
    const data = await res.json();
    if (!data.ok) return { ok: false, error: data.error || data.stderr || 'The update script did not finish.' };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
};

export const exportAllData = async (selection) => {
  const [all, version] = await Promise.all([
    getCloudUid() ? fsExportAll() : apiFetch(`${API}/export`),
    getAppVersion(),
  ]);
  const sel = selection || { profile: true, profiles: true, bills: true, clients: true, products: true, expenses: true, purchases: true, recurring: true, receipts: true, termsTemplates: true, meta: true, localStorage: true };

  const data = { exportedAt: new Date().toISOString(), version, __freegstbill_backup: true };
  if (sel.profile)        data.profile = all.profile;
  if (sel.profiles)       data.profiles = all.profiles;
  if (sel.bills)          data.bills = all.bills;
  if (sel.clients)        data.clients = all.clients;
  if (sel.termsTemplates) data.termsTemplates = all.termsTemplates;
  if (sel.products)       data.products = all.products;
  if (sel.products && all.productions) data.productions = all.productions;
  if (sel.expenses)       data.expenses = all.expenses;
  if (sel.expenses)       data.cashBook = all.cashBook;
  if (sel.recurring)      data.recurring = all.recurring;
  if (sel.receipts)       data.receipts = all.receipts;
  if (sel.purchases)      data.purchases = all.purchases;
  if (sel.purchases)      data.purchaseOrders = all.purchaseOrders;
  if (sel.meta)           data.meta = all.meta;
  if (sel.localStorage)   data.localStorage = collectLocalStorage();

  return JSON.stringify(data, null, 2);
};

export const inspectBackup = (jsonString) => {
  let data;
  try { data = JSON.parse(jsonString); }
  catch { throw new Error('Not a valid JSON file'); }
  return {
    valid: !!data && (data.__freegstbill_backup || data.bills || data.profile),
    exportedAt: data.exportedAt || null,
    version: data.version || null,
    counts: {
      profile: data.profile && Object.keys(data.profile).length > 0 ? 1 : 0,
      profiles: Array.isArray(data.profiles) ? data.profiles.length : 0,
      bills: Array.isArray(data.bills) ? data.bills.length : 0,
      clients: Array.isArray(data.clients) ? data.clients.length : 0,
      termsTemplates: Array.isArray(data.termsTemplates) ? data.termsTemplates.length : 0,
      products: Array.isArray(data.products) ? data.products.length : 0,
      expenses: Array.isArray(data.expenses) ? data.expenses.length : 0,
      purchases: Array.isArray(data.purchases) ? data.purchases.length : 0,
      recurring: Array.isArray(data.recurring) ? data.recurring.length : 0,
      receipts: Array.isArray(data.receipts) ? data.receipts.length : 0,
      meta: data.meta ? Object.keys(data.meta).length : 0,
      localStorage: data.localStorage ? Object.keys(data.localStorage).length : 0,
    },
    raw: data,
  };
};

export const importData = async (jsonString, selection) => {
  const inspected = typeof jsonString === 'string' ? inspectBackup(jsonString) : { raw: jsonString };
  const data = inspected.raw;
  const sel = selection || { profile: true, profiles: true, bills: true, clients: true, products: true, expenses: true, purchases: true, recurring: true, receipts: true, termsTemplates: true, meta: true, localStorage: true };

  const payload = {};
  if (sel.profile && data.profile)               payload.profile = data.profile;
  if (sel.profiles && data.profiles)             payload.profiles = data.profiles;
  if (sel.bills && data.bills)                   payload.bills = data.bills;
  if (sel.clients && data.clients)               payload.clients = data.clients;
  if (sel.termsTemplates && data.termsTemplates) payload.termsTemplates = data.termsTemplates;
  if (sel.products && data.products)             payload.products = data.products;
  if (sel.products && data.productions)          payload.productions = data.productions;
  if (sel.expenses && data.expenses)             payload.expenses = data.expenses;
  if (sel.expenses && data.cashBook)             payload.cashBook = data.cashBook;
  if (sel.recurring && data.recurring)           payload.recurring = data.recurring;
  if (sel.receipts && data.receipts)             payload.receipts = data.receipts;
  if (sel.purchases && data.purchases)           payload.purchases = data.purchases;
  if (sel.purchases && data.purchaseOrders)      payload.purchaseOrders = data.purchaseOrders;
  if (sel.meta && data.meta)                     payload.meta = data.meta;

  const result = getCloudUid()
    ? await fsImportAll(payload)
    : await apiFetch(`${API}/import`, { method: 'POST', body: JSON.stringify(payload) });

  if (sel.localStorage && data.localStorage) restoreLocalStorage(data.localStorage);

  return result;
};
