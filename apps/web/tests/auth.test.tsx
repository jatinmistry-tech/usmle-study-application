// @vitest-environment jsdom
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
const sdk = vi.hoisted(() => ({
  isLoading: false, isAuthenticated: false, error: undefined as Error | undefined,
  loginWithRedirect: vi.fn().mockResolvedValue(undefined), logout: vi.fn().mockResolvedValue(undefined), getAccessTokenSilently: vi.fn().mockResolvedValue('sdk-token'),
}));
vi.mock('@auth0/auth0-react', () => ({ Auth0Provider: ({ children }: { children: import('react').ReactNode }) => children, useAuth0: () => sdk }));
vi.mock('../src/api', () => ({ useMockData: false, setAccessTokenProvider: vi.fn(), authenticatedProfile: vi.fn().mockResolvedValue({ name: 'Test Student', email: 'test@example.test', role: 'STUDENT' }) }));
let Authentication: typeof import('../src/auth').Authentication;
beforeAll(async () => {
  vi.stubEnv('VITE_AUTH0_DOMAIN', 'test.auth0.com'); vi.stubEnv('VITE_AUTH0_CLIENT_ID', 'test-spa'); vi.stubEnv('VITE_AUTH0_AUDIENCE', 'test-api');
  ({ Authentication } = await import('../src/auth'));
});
afterEach(() => { cleanup(); sdk.isLoading = false; sdk.isAuthenticated = false; sdk.error = undefined; vi.clearAllMocks(); });
describe('Auth0 study access', () => {
  it('shows loading and protects student content', () => {
    sdk.isLoading = true;
    render(<MemoryRouter><Authentication><p>Private study records</p></Authentication></MemoryRouter>);
    expect(screen.getByRole('status').textContent).toContain('Checking');
    expect(screen.queryByText('Private study records')).toBeNull();
  });
  it('starts login and registration through the Auth0 SDK', () => {
    render(<MemoryRouter><Authentication><p>Private study records</p></Authentication></MemoryRouter>);
    expect(screen.queryByText('Private study records')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(sdk.loginWithRedirect).toHaveBeenCalledWith(expect.objectContaining({ appState: expect.any(Object) }));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(sdk.loginWithRedirect).toHaveBeenCalledWith(expect.objectContaining({ authorizationParams: { screen_hint: 'signup' } }));
  });
  it('shows authenticated application profile and supports logout', async () => {
    sdk.isAuthenticated = true;
    render(<MemoryRouter><Authentication><p>Private study records</p></Authentication></MemoryRouter>);
    await screen.findByText('Private study records');
    expect(screen.getByText(/Test Student/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(sdk.logout).toHaveBeenCalledWith({ logoutParams: { returnTo: window.location.origin } });
  });
  it('shows a friendly authentication error without token details', () => {
    sdk.error = new Error('SECRET TOKEN');
    render(<MemoryRouter><Authentication><p>Private study records</p></Authentication></MemoryRouter>);
    expect(screen.getByRole('alert').textContent).toContain('We couldn’t sign you in');
    expect(screen.queryByText(/SECRET TOKEN/)).toBeNull();
  });
});
