export interface AuthUser {
  email: string;
  role: 'admin' | 'manager' | 'sales';
  csrfToken: string;
}

export async function getSetupStatus(): Promise<boolean> {
  const response = await fetch('/api/auth/status', {
    credentials: 'same-origin',
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new Error('Unable to check setup status');
  }

  const data = await response.json();
  return data.setupRequired === true;
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const response = await fetch('/api/auth/me', {
    credentials: 'same-origin',
    cache: 'no-store'
  });

  if (response.status === 401) return null;

  if (!response.ok) {
    throw new Error('Unable to verify session');
  }

  return response.json();
}

export async function logout(user: AuthUser): Promise<void> {
  const response = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': user.csrfToken
    },
    body: '{}'
  });

  if (!response.ok && response.status !== 401) {
    throw new Error('Logout failed');
  }
}
