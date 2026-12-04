import { createContext, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  sendPasswordResetEmail,
  updateProfile,
  signOut,
} from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query, setDoc, serverTimestamp } from 'firebase/firestore';
import { seedDemoData } from '../utils/sampleData';
import {
  ReceiptText,
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  Cloud,
} from 'lucide-react';
import { auth, db, googleProvider } from '../firebase';

const AuthContext = createContext({ user: null, signOutUser: async () => {} });

export const useAuthUser = () => useContext(AuthContext);

function mapFirebaseAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'Invalid email or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Please use at least 6 characters.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a few minutes and try again.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before completing.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Auth settings. Add this domain under Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled yet in Firebase Console → Authentication → Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network error. Check your internet connection and try again.';
    default:
      return err?.message || 'Authentication failed. Please try again.';
  }
}

const ACTIVE_UID_KEY = 'fgsb_active_uid';

function clearUserBrowserState() {
  try {
    const toDelete = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('gst_') || k.startsWith('freegstbill_') || k === 'fgsb_previewCollapsed' || k === ACTIVE_UID_KEY)) {
        toDelete.push(k);
      }
    }
    toDelete.forEach((k) => localStorage.removeItem(k));
    sessionStorage.removeItem('gst_currentView');
  } catch { /* ignore */ }
}

async function syncUserPrefsOnLogin(uid) {
  try {
    const prevUid = localStorage.getItem(ACTIVE_UID_KEY);
    if (prevUid !== uid) {
      clearUserBrowserState();
      const snap = await getDoc(doc(db, 'users', uid, 'meta', 'localPrefs'));
      if (snap.exists()) {
        const map = snap.data()?.value;
        if (map && typeof map === 'object') {
          for (const [k, v] of Object.entries(map)) {
            if (typeof v === 'string') localStorage.setItem(k, v);
          }
        }
      }
      localStorage.setItem(ACTIVE_UID_KEY, uid);
    }
  } catch { /* offline or blocked storage */ }
}

async function ensureDemoDataSeeded(uid) {
  try {
    const markerRef = doc(db, 'users', uid, 'meta', 'demoSeeded');
    const markerSnap = await getDoc(markerRef);
    if (markerSnap.exists() && markerSnap.data()?.value) return;
    const billsSnap = await getDocs(query(collection(db, 'users', uid, 'bills'), limit(1)));
    if (billsSnap.empty) {
      await seedDemoData();
    }
    await setDoc(markerRef, { value: true, updatedAt: new Date().toISOString() });
  } catch { /* ignore if Firestore rules not published yet */ }
}

export default function AuthGate({ children }) {
  const [user, setUser] = useState(undefined); // undefined = loading
  const [prefsReady, setPrefsReady] = useState(false);
  const [mode, setMode] = useState('login'); // 'login' | 'signup' | 'reset'
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;
      if (!firebaseUser) {
        setPrefsReady(false);
        setUser(null);
        return;
      }
      setPrefsReady(false);
      setUser(firebaseUser);
      await syncUserPrefsOnLogin(firebaseUser.uid);
      await ensureDemoDataSeeded(firebaseUser.uid);
      if (!active) return;
      setPrefsReady(true);
      setDoc(
        doc(db, 'users', firebaseUser.uid),
        {
          uid: firebaseUser.uid,
          email: firebaseUser.email || '',
          displayName: firebaseUser.displayName || '',
          lastLoginAt: serverTimestamp(),
        },
        { merge: true }
      ).catch(() => {});
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const signOutUser = async () => {
    await signOut(auth);
    clearUserBrowserState();
  };

  const resetMessages = () => {
    setError('');
    setInfo('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    resetMessages();
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }

    if (mode === 'reset') {
      setBusy(true);
      try {
        await sendPasswordResetEmail(auth, trimmedEmail);
        setInfo('Password reset link sent! Check your email inbox (and spam folder).');
      } catch (err) {
        setError(mapFirebaseAuthError(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!password || password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Please enter your name or business name.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === 'login') {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      } else {
        const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
        if (name.trim()) {
          await updateProfile(cred.user, { displayName: name.trim() });
        }
        await setDoc(
          doc(db, 'users', cred.user.uid),
          {
            uid: cred.user.uid,
            email: trimmedEmail,
            displayName: name.trim(),
            createdAt: serverTimestamp(),
            lastLoginAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    } catch (err) {
      setError(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    resetMessages();
    setBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setError(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  if (user === undefined || (user && !prefsReady)) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg, #f8fafc)',
          color: 'var(--text, #0f172a)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', fontSize: '0.95rem', fontWeight: 500 }}>
          <span
            style={{
              width: 18,
              height: 18,
              border: '2.5px solid rgba(37, 99, 235, 0.2)',
              borderTopColor: '#2563eb',
              borderRadius: '50%',
              animation: 'spin 0.8s linear infinite',
            }}
          />
          Connecting to your cloud workspace…
        </div>
      </div>
    );
  }

  if (user) {
    return (
      <AuthContext.Provider value={{ user, signOutUser }}>
        <div key={user.uid}>{children}</div>
      </AuthContext.Provider>
    );
  }

  const inputWrap = {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
  };
  const iconStyle = {
    position: 'absolute',
    left: 12,
    color: '#64748b',
    pointerEvents: 'none',
  };
  const inputStyle = {
    width: '100%',
    padding: '0.7rem 0.85rem 0.7rem 2.5rem',
    borderRadius: 10,
    border: '1px solid #cbd5e1',
    fontSize: '0.95rem',
    outline: 'none',
    background: '#ffffff',
    color: '#0f172a',
    transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem',
        background: 'linear-gradient(135deg, #eff6ff 0%, #f8fafc 55%, #eef2ff 100%)',
        color: '#0f172a',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 440,
          background: '#ffffff',
          borderRadius: 18,
          border: '1px solid rgba(15, 23, 42, 0.08)',
          boxShadow: '0 20px 45px -12px rgba(15, 23, 42, 0.12)',
          padding: '2rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.25rem' }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 6px 14px -3px rgba(37, 99, 235, 0.45)',
              flexShrink: 0,
            }}
          >
            <ReceiptText size={22} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700, lineHeight: 1.2, color: '#0f172a' }}>
              GST Billing Cloud
            </h1>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.84rem', color: '#475569' }}>
              {mode === 'login'
                ? 'Sign in to access your invoices & products'
                : mode === 'signup'
                  ? 'Create your free cloud billing account'
                  : 'Reset your account password'}
            </p>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            gap: '0.5rem',
            padding: 4,
            borderRadius: 10,
            background: '#f1f5f9',
            marginBottom: '1.25rem',
          }}
        >
          <button
            type="button"
            onClick={() => {
              setMode('login');
              resetMessages();
            }}
            style={{
              flex: 1,
              padding: '0.5rem',
              borderRadius: 8,
              border: 0,
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.88rem',
              background: mode === 'login' ? '#ffffff' : 'transparent',
              color: mode === 'login' ? '#0f172a' : '#475569',
              boxShadow: mode === 'login' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              resetMessages();
            }}
            style={{
              flex: 1,
              padding: '0.5rem',
              borderRadius: 8,
              border: 0,
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.88rem',
              background: mode === 'signup' ? '#ffffff' : 'transparent',
              color: mode === 'signup' ? '#0f172a' : '#475569',
              boxShadow: mode === 'signup' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            Sign Up
          </button>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.55rem',
              padding: '0.75rem 0.9rem',
              borderRadius: 10,
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              fontSize: '0.85rem',
              marginBottom: '1rem',
              lineHeight: 1.45,
            }}
          >
            <AlertCircle size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{error}</span>
          </div>
        )}

        {info && (
          <div
            role="status"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.55rem',
              padding: '0.75rem 0.9rem',
              borderRadius: 10,
              background: '#f0fdf4',
              border: '1px solid #bbf7d0',
              color: '#166534',
              fontSize: '0.85rem',
              marginBottom: '1rem',
              lineHeight: 1.45,
            }}
          >
            <CheckCircle2 size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{info}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          {mode === 'signup' && (
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: 5, color: '#334155' }}>
                Full Name / Business Name
              </label>
              <div style={inputWrap}>
                <User size={17} style={iconStyle} />
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. TCL TECH"
                  style={inputStyle}
                  autoComplete="name"
                />
              </div>
            </div>
          )}

          <div>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: 5, color: '#334155' }}>
              Email Address
            </label>
            <div style={inputWrap}>
              <Mail size={17} style={iconStyle} />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                style={inputStyle}
                autoComplete="email"
                required
              />
            </div>
          </div>

          {mode !== 'reset' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
                <label style={{ fontSize: '0.82rem', fontWeight: 600, color: '#334155' }}>Password</label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      resetMessages();
                    }}
                    style={{
                      background: 'none',
                      border: 0,
                      padding: 0,
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      color: '#2563eb',
                      cursor: 'pointer',
                    }}
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div style={inputWrap}>
                <Lock size={17} style={iconStyle} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  style={{ ...inputStyle, paddingRight: '2.5rem' }}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  style={{
                    position: 'absolute',
                    right: 10,
                    background: 'none',
                    border: 0,
                    padding: 4,
                    cursor: 'pointer',
                    color: '#64748b',
                    display: 'flex',
                  }}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>
          )}

          {mode === 'signup' && (
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: 5, color: '#334155' }}>
                Confirm Password
              </label>
              <div style={inputWrap}>
                <Lock size={17} style={iconStyle} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  style={inputStyle}
                  autoComplete="new-password"
                  required
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            style={{
              marginTop: '0.25rem',
              width: '100%',
              padding: '0.75rem 1rem',
              borderRadius: 10,
              border: 0,
              background: busy ? '#93c5fd' : 'linear-gradient(135deg, #2563eb, #4f46e5)',
              color: '#ffffff',
              fontWeight: 600,
              fontSize: '0.95rem',
              cursor: busy ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem',
              boxShadow: '0 6px 16px -4px rgba(37, 99, 235, 0.45)',
            }}
          >
            <span>
              {busy
                ? 'Please wait…'
                : mode === 'login'
                  ? 'Sign In'
                  : mode === 'signup'
                    ? 'Create Account'
                    : 'Send Reset Link'}
            </span>
            {!busy && <ArrowRight size={17} />}
          </button>

          {mode === 'reset' && (
            <button
              type="button"
              onClick={() => {
                setMode('login');
                resetMessages();
              }}
              style={{
                background: 'none',
                border: 0,
                color: '#475569',
                fontSize: '0.85rem',
                fontWeight: 600,
                cursor: 'pointer',
                padding: '0.25rem',
              }}
            >
              Back to Sign In
            </button>
          )}
        </form>

        {mode !== 'reset' && (
          <>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.75rem',
                margin: '1.15rem 0',
                color: '#94a3b8',
                fontSize: '0.78rem',
                fontWeight: 600,
              }}
            >
              <span style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
              OR
              <span style={{ flex: 1, height: 1, background: '#e2e8f0' }} />
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={busy}
              style={{
                width: '100%',
                padding: '0.7rem 1rem',
                borderRadius: 10,
                border: '1px solid #cbd5e1',
                background: '#ffffff',
                color: '#0f172a',
                fontWeight: 600,
                fontSize: '0.9rem',
                cursor: busy ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.6rem',
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              Continue with Google
            </button>
          </>
        )}

        <div
          style={{
            marginTop: '1.25rem',
            paddingTop: '1rem',
            borderTop: '1px solid #f1f5f9',
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: '0.76rem',
            color: '#64748b',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Cloud size={14} /> Cloud Synced
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={14} /> Private per Account
          </span>
        </div>
      </div>
    </div>
  );
}
