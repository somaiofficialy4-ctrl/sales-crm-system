import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AuthUser } from '../lib/auth';

type BusinessProfileData = {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  currency: string | null;
};

type ProfileForm = {
  name: string;
  email: string;
  phone: string;
  address: string;
  currency: string;
};

const emptyForm: ProfileForm = {
  name: '', email: '', phone: '', address: '', currency: ''
};

const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';

function toForm(profile: BusinessProfileData): ProfileForm {
  return {
    name: profile.name,
    email: profile.email ?? '',
    phone: profile.phone ?? '',
    address: profile.address ?? '',
    currency: profile.currency ?? ''
  };
}

export default function BusinessProfile({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [profile, setProfile] = useState<BusinessProfileData | null>(null);
  const [form, setForm] = useState<ProfileForm>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [validationError, setValidationError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [success, setSuccess] = useState('');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const response = await fetch('/api/business', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (response.status === 404) {
        setProfile(null);
        setMissing(true);
        setForm(emptyForm);
        setEditing(isAdmin);
        return;
      }
      if (!response.ok) throw new Error('Unable to load the business profile. Please try again.');
      const data = await response.json() as BusinessProfileData;
      setProfile(data);
      setMissing(false);
      setForm(toForm(data));
      setEditing(false);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Unable to load the business profile.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  function updateField(field: keyof ProfileForm, value: string) {
    setForm(current => ({ ...current, [field]: field === 'currency' ? value.toUpperCase() : value }));
    setValidationError('');
    setSaveError('');
    setSuccess('');
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidationError('');
    setSaveError('');
    setSuccess('');

    const name = form.name.trim();
    const email = form.email.trim();
    const currency = form.currency.trim().toUpperCase();
    if (!name) {
      setValidationError('Enter a business name.');
      document.getElementById('business-name')?.focus();
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setValidationError('Enter a valid email address.');
      document.getElementById('business-email')?.focus();
      return;
    }
    if (currency && !/^[A-Z]{3}$/.test(currency)) {
      setValidationError('Currency must be a three-letter code, such as USD.');
      document.getElementById('business-currency')?.focus();
      return;
    }

    setSaving(true);
    try {
      const response = await fetch('/api/business', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': user.csrfToken
        },
        body: JSON.stringify({
          name,
          ...(email ? { email } : {}),
          ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
          ...(form.address.trim() ? { address: form.address.trim() } : {}),
          ...(currency ? { currency } : {})
        })
      });
      if (response.status === 400) {
        setValidationError('Some profile details are invalid. Review the fields and try again.');
        return;
      }
      if (response.status === 403) {
        setSaveError('You are not authorized to change this profile, or your security token expired. Refresh and try again.');
        return;
      }
      if (!response.ok) throw new Error('Unable to save the business profile. Please try again.');
      const saved: BusinessProfileData = {
        name,
        email: email || null,
        phone: form.phone.trim() || null,
        address: form.address.trim() || null,
        currency: currency || null
      };
      setProfile(saved);
      setMissing(false);
      setForm(toForm(saved));
      setEditing(false);
      setSuccess('Business profile saved successfully.');
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Unable to save the business profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <h2 className="text-3xl font-bold">Business Profile</h2>
        <p className="mt-2 text-slate-500">Business contact and regional information.</p>
      </header>

      {success && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200">{success}</p>}

      {loading && <p role="status" className={cardClass}>Loading business profile…</p>}

      {!loading && loadError && (
        <div className={cardClass}>
          <p role="alert" className="text-red-700 dark:text-red-300">{loadError}</p>
          <button type="button" onClick={() => void loadProfile()} className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700">Retry</button>
        </div>
      )}

      {!loading && !loadError && missing && !isAdmin && (
        <section className={cardClass}>
          <h3 className="text-lg font-semibold">No business profile yet</h3>
          <p className="mt-2 text-slate-500">An administrator can create the business profile. Check back after it has been set up.</p>
        </section>
      )}

      {!loading && !loadError && !editing && profile && (
        <section aria-labelledby="profile-details-heading" className={`${cardClass} space-y-6`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h3 id="profile-details-heading" className="text-xl font-semibold">{profile.name}</h3>
              <p className="mt-1 text-sm text-slate-500">{isAdmin ? 'Manage the information associated with your business.' : 'Business profile information (read only).'}</p>
            </div>
            {isAdmin && <button type="button" onClick={() => { setEditing(true); setSuccess(''); }} className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700">Edit profile</button>}
          </div>
          <dl className="grid gap-5 sm:grid-cols-2">
            <div><dt className="text-sm text-slate-500">Email</dt><dd className="mt-1 break-words">{profile.email || 'Not provided'}</dd></div>
            <div><dt className="text-sm text-slate-500">Phone</dt><dd className="mt-1 break-words">{profile.phone || 'Not provided'}</dd></div>
            <div><dt className="text-sm text-slate-500">Address</dt><dd className="mt-1 whitespace-pre-wrap break-words">{profile.address || 'Not provided'}</dd></div>
            <div><dt className="text-sm text-slate-500">Currency</dt><dd className="mt-1">{profile.currency || 'Not provided'}</dd></div>
          </dl>
        </section>
      )}

      {!loading && !loadError && editing && isAdmin && (
        <section className={`${cardClass} space-y-5`}>
          <div>
            <h3 className="text-xl font-semibold">{missing ? 'Create business profile' : 'Edit business profile'}</h3>
            <p className="mt-1 text-sm text-slate-500">Fields marked required must be completed.</p>
          </div>
          <form onSubmit={saveProfile} noValidate className="space-y-5">
            {validationError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{validationError}</p>}
            {saveError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{saveError}</p>}
            {success && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800 dark:bg-green-950 dark:text-green-200">{success}</p>}
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="business-name" className="mb-1 block text-sm font-medium">Business name <span aria-hidden="true">*</span></label>
                <input id="business-name" name="name" autoComplete="organization" maxLength={255} required value={form.name} onChange={event => updateField('name', event.target.value)} className={inputClass} />
              </div>
              <div>
                <label htmlFor="business-email" className="mb-1 block text-sm font-medium">Email</label>
                <input id="business-email" name="email" type="email" autoComplete="email" maxLength={254} value={form.email} onChange={event => updateField('email', event.target.value)} className={inputClass} />
              </div>
              <div>
                <label htmlFor="business-phone" className="mb-1 block text-sm font-medium">Phone</label>
                <input id="business-phone" name="phone" type="tel" autoComplete="tel" maxLength={50} value={form.phone} onChange={event => updateField('phone', event.target.value)} className={inputClass} />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="business-address" className="mb-1 block text-sm font-medium">Address</label>
                <textarea id="business-address" name="address" autoComplete="street-address" maxLength={255} rows={3} value={form.address} onChange={event => updateField('address', event.target.value)} className={inputClass} />
              </div>
              <div>
                <label htmlFor="business-currency" className="mb-1 block text-sm font-medium">Currency</label>
                <input id="business-currency" name="currency" autoComplete="off" maxLength={3} pattern="[A-Za-z]{3}" aria-describedby="currency-hint" value={form.currency} onChange={event => updateField('currency', event.target.value)} className={inputClass} />
                <p id="currency-hint" className="mt-1 text-xs text-slate-500">Three-letter currency code, for example USD.</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-5 py-2 font-medium text-white hover:bg-blue-700 disabled:cursor-wait">{saving ? 'Saving…' : missing ? 'Create profile' : 'Save changes'}</button>
              {!missing && <button type="button" disabled={saving} onClick={() => { setForm(toForm(profile!)); setEditing(false); setValidationError(''); setSaveError(''); }} className="rounded-lg border border-slate-300 px-5 py-2 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">Cancel</button>}
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
