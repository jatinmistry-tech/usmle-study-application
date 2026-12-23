import { useNavigate } from 'react-router-dom';
import { Auth0Provider, useAuth0 } from '@auth0/auth0-react';
import { useEffect, useState, type ReactNode } from 'react';
import { authenticatedProfile, setAccessTokenProvider, useMockData } from './api';
const domain = import.meta.env.VITE_AUTH0_DOMAIN;
const clientId = import.meta.env.VITE_AUTH0_CLIENT_ID;
const audience = import.meta.env.VITE_AUTH0_AUDIENCE;
export function Authentication({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  if (useMockData) return children;
  if (!domain || !clientId || !audience) return <main className="p-10"><h1>Sign-in is not configured</h1><p>Configure the Auth0 environment variables to connect your study account.</p></main>;
  return <Auth0Provider domain={domain} clientId={clientId} cacheLocation="memory" authorizationParams={{ redirect_uri: window.location.origin, audience, scope: 'openid profile email' }} onRedirectCallback={state => {
    const target = state?.returnTo;
    navigate(typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') && !target.includes('\\') ? target : '/', { replace: true });
  }}><AuthenticatedStudy>{children}</AuthenticatedStudy></Auth0Provider>;
}
function AuthenticatedStudy({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated, error, loginWithRedirect, logout, getAccessTokenSilently } = useAuth0();
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    setAccessTokenProvider(async () => { const token = await getAccessTokenSilently(); if (!token) throw new Error('Sign in again to continue.'); return token; });
    setReady(true);
    return () => setAccessTokenProvider(undefined);
  }, [getAccessTokenSilently]);
  if (isLoading || !ready) return <main className="p-10" role="status">Checking your study account…</main>;
  const login = (signup = false) => { void loginWithRedirect({ appState: { returnTo: window.location.pathname + window.location.search }, authorizationParams: signup ? { screen_hint: 'signup' } : {} }).catch(() => setFailure(true)); };
  if (error || failure) return <main className="p-10" role="alert"><h1>We couldn’t sign you in</h1><p>Please try again or contact support if the problem continues.</p><button onClick={() => window.location.assign('/')}>Try again</button></main>;
  if (!isAuthenticated) return <main className="mx-auto max-w-lg p-10"><h1 className="text-3xl font-bold">Your Step 1 study space</h1><p className="my-6">Sign in to save your practice, bookmarks, and progress.</p><button className="primary" onClick={() => login()}>Log in</button> <button className="primary" onClick={() => login(true)}>Create account</button></main>;
  return <Profile logout={() => { void logout({ logoutParams: { returnTo: window.location.origin } }).catch(() => setFailure(true)); }}>{children}</Profile>;
}
function Profile({ children, logout }: { children: ReactNode; logout: () => void }) {
  const [profile, setProfile] = useState<{ name: string; email: string; role: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    authenticatedProfile(controller.signal).then(setProfile).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  if (failed) return <main className="p-10" role="alert"><p>Unable to access your study account. Contact support if access is denied.</p><button onClick={() => window.location.reload()}>Retry</button> <button onClick={logout}>Log out</button></main>;
  if (!profile) return <main className="p-10" role="status">Loading your study account…</main>;
  return <><div className="flex justify-end gap-4 border-b bg-white p-3"><span>{profile.name} · {profile.email} · {profile.role}</span><button onClick={logout}>Log out</button></div>{children}</>;
}
