import { useRef, useState } from 'react';
import type { FormEvent } from 'react';

type Product = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  stock_quantity: number;
};

type MovementType = 'in' | 'out' | 'adjustment';

type Props = {
  product: Product;
  onClose: () => void;
  onSaved: () => void;
};

const inputClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950';

export default function StockMovementForm({
  product,
  onClose,
  onSaved
}: Props) {
  const [type, setType] = useState<MovementType>('in');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const lock = useRef(false);

  const validQuantity =
    /^\d+$/.test(quantity) &&
    Number.isSafeInteger(Number(quantity)) &&
    Number(quantity) >= (type === 'adjustment' ? 0 : 1);

  const amount = validQuantity ? BigInt(quantity) : 0n;
  const before = BigInt(product.stock_quantity);

  const after = type === 'in'
    ? before + amount
    : type === 'out'
      ? before - amount
      : amount;

  const validBalance =
    validQuantity &&
    after >= 0n &&
    after <= BigInt(Number.MAX_SAFE_INTEGER) &&
    after !== before;

  const canSave =
    validBalance &&
    reason.trim().length > 0 &&
    reason.trim().length <= 2000 &&
    !saving &&
    !uncertain;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (lock.current || !canSave) return;

    lock.current = true;
    setSaving(true);
    setError('');

    let dispatched = false;

    try {
      const auth = await fetch('/api/auth/me', {
        credentials: 'same-origin',
        cache: 'no-store'
      });

      if (!auth.ok) {
        throw new Error('Session unavailable. Please sign in again.');
      }

      const identity = await auth.json() as {
        csrfToken?: string;
      };

      if (!identity.csrfToken) {
        throw new Error('Missing security token.');
      }

      const payload = {
        product_id: product.id,
        movement_type: type,
        quantity: Number(quantity),
        reason: reason.trim(),
        ...(type === 'adjustment'
          ? { expected_stock: product.stock_quantity }
          : {})
      };

      dispatched = true;

      const response = await fetch('/api/inventory/movements', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': identity.csrfToken
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as {
          error?: string;
        };

        if (response.status >= 500 || response.status === 409) {
          setUncertain(true);
        }

        throw new Error(body.error || 'Unable to save movement.');
      }

      onSaved();
    } catch (cause) {
      if (dispatched && cause instanceof TypeError) {
        setUncertain(true);
        setError(
          'Connection interrupted. Refresh stock and check movement history before retrying.'
        );
      } else {
        setError(cause instanceof Error
          ? cause.message
          : 'Unable to save movement.');
      }
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="stock-movement-heading"
      className="rounded-xl border border-blue-300 bg-white p-5 dark:border-blue-800 dark:bg-slate-900"
    >
      <div className="mb-4">
        <h2 id="stock-movement-heading" className="text-lg font-semibold">
          Record Stock Movement
        </h2>
        <p className="mt-1 break-words font-medium">{product.name}</p>
        <p className="text-sm text-slate-500 break-all">{product.sku}</p>
        <p className="mt-2 text-sm">
          Current stock: {product.stock_quantity.toLocaleString()} {product.unit}
        </p>
      </div>

      <form onSubmit={submit} className="space-y-4">
        <fieldset disabled={saving || uncertain} className="space-y-4">
          <label htmlFor="stock-movement-type" className="block space-y-1">
            <span className="text-sm font-medium">Movement type</span>
            <select
              id="stock-movement-type"
              aria-label="Movement type"
              className={inputClass}
              value={type}
              onChange={event => {
                setType(event.target.value as MovementType);
                setQuantity('');
                setError('');
              }}
            >
              <option value="in">Stock In</option>
              <option value="out">Stock Out</option>
              <option value="adjustment">Stock Adjustment</option>
            </select>
          </label>

          <label htmlFor="stock-movement-quantity" className="block space-y-1">
            <span className="text-sm font-medium">
              {type === 'adjustment' ? 'New stock quantity' : 'Quantity'}
            </span>
            <input
              id="stock-movement-quantity"
              aria-label={type === 'adjustment' ? 'New stock quantity' : 'Quantity'}
              className={inputClass}
              inputMode="numeric"
              maxLength={16}
              value={quantity}
              required
              onChange={event => setQuantity(event.target.value)}
            />
          </label>

          {type === 'adjustment' && (
            <p className="text-sm text-slate-500">
              Enter the actual counted stock, not the difference.
            </p>
          )}

          <label htmlFor="stock-movement-reason" className="block space-y-1">
            <span className="text-sm font-medium">Reason</span>
            <textarea
              id="stock-movement-reason"
              aria-label="Reason"
              className={inputClass}
              rows={3}
              maxLength={2000}
              required
              value={reason}
              onChange={event => setReason(event.target.value)}
              placeholder="Explain why stock is changing"
            />
          </label>
        </fieldset>

        {quantity !== '' && !validBalance && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            Enter a valid whole-number quantity that changes stock
            without producing a negative or unsafe balance.
          </p>
        )}

        {validBalance && (
          <div className="rounded-lg bg-slate-100 p-4 dark:bg-slate-800">
            <p className="text-sm font-medium">Estimated stock after movement</p>
            <p className="mt-1 text-xl font-bold break-all">
              {after.toLocaleString()} {product.unit}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              The server validates the final balance when saving.
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400 break-words">
            {error}
          </p>
        )}

        {uncertain && (
          <p className="text-sm text-amber-700 dark:text-amber-400">
            Close this form, refresh stock and verify movement history
            before submitting another movement.
          </p>
        )}

        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={!canSave}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Movement'}
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-50 dark:border-slate-700"
          >
            {uncertain ? 'Close and Refresh' : 'Cancel'}
          </button>
        </div>
      </form>
    </section>
  );
}
