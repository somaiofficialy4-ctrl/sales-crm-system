import { useEffect, useState } from 'react';
import type { AuthUser } from '../lib/auth';
import StockMovementForm from './StockMovementForm';

type Product = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  stock_quantity: number;
  stock_version: number;
  low_stock_threshold: number;
};

type Movement = {
  id: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  product_unit: string;
  product_archived: number;
  movement_type: 'in' | 'out' | 'adjustment';
  ledger_seq: number;
  quantity_delta: number;
  quantity_before: number;
  quantity_after: number;
  reason: string;
  actor_email: string;
  created_at: string;
};

type PageData<T> = {
  page: number;
  pageCount: number;
  total: number;
} & T;

const cardClass =
  'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';

const inputClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950';

const buttonClass =
  'rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-50 dark:border-slate-700';

const number = (value: number) => value.toLocaleString();

const movementLabels = {
  in: 'Stock In',
  out: 'Stock Out',
  adjustment: 'Adjustment'
};

async function load<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as {
      error?: string;
    };

    throw new Error(body.error || 'Unable to load inventory.');
  }

  return await response.json() as T;
}

export default function Inventory({ user }: { user: AuthUser }) {
  const canManage = user.role === 'admin' || user.role === 'manager';

  const [tab, setTab] = useState<'stock' | 'history'>('stock');
  const [search, setSearch] = useState('');
  const [lowStock, setLowStock] = useState(false);
  const [movementType, setMovementType] = useState('');
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [products, setProducts] = useState<Product[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [notice, setNotice] = useState('');

  function closeMovement() {
    setSelectedProduct(null);
    setLoading(true);
    setProducts([]);
    setMovements([]);
    setRefresh(value => value + 1);
  }

  function movementSaved() {
    closeMovement();
    setNotice('Stock movement recorded successfully.');
  }

  function resetList() {
    setLoading(true);
    setProducts([]);
    setMovements([]);
    setError('');
    setPage(1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function fetchList() {
      setLoading(true);
      setError('');

      try {
        const params = new URLSearchParams({
          search: search.trim(),
          page: String(page),
          limit: '20'
        });

        if (tab === 'stock') {
          params.set('archived', '0');

          if (lowStock) params.set('lowStock', '1');

          const result = await load<PageData<{
            products: Product[];
          }>>(`/api/products?${params}`, signal);

          if (signal.aborted) return;

          setProducts(result.products);
          setPageCount(result.pageCount);
          setTotal(result.total);
          setPage(result.page);
        } else {
          if (movementType) {
            params.set('movementType', movementType);
          }

          const result = await load<PageData<{
            movements: Movement[];
          }>>(`/api/inventory/movements?${params}`, signal);

          if (signal.aborted) return;

          setMovements(result.movements);
          setPageCount(result.pageCount);
          setTotal(result.total);
          setPage(result.page);
        }
      } catch (cause) {
        if (!signal.aborted) {
          setError(cause instanceof Error
            ? cause.message
            : 'Unable to load inventory.');
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void fetchList();

    return () => controller.abort();
  }, [tab, search, lowStock, movementType, page, refresh]);

  function changePage(next: number) {
    setLoading(true);
    setProducts([]);
    setMovements([]);
    setPage(next);
  }

  return (
    <div className="space-y-6 min-w-0">
      <div>
        <h1 className="text-2xl font-bold">Inventory Management</h1>
        <p className="mt-1 text-sm text-slate-500">
          Monitor stock balances and inventory movement history.
        </p>
        <p className="mt-2 text-sm text-slate-500">
          {canManage ? 'Inventory management access' : 'Read-only access'}
        </p>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-green-300 p-3 text-green-700 dark:border-green-800 dark:text-green-400">
          {notice}
        </p>
      )}

      {canManage && selectedProduct && (
        <StockMovementForm
          key={selectedProduct.id}
          product={selectedProduct}
          csrfToken={user.csrfToken}
          onClose={closeMovement}
          onSaved={movementSaved}
        />
      )}

      <div className="flex flex-wrap gap-2">
        <button
          aria-pressed={tab === 'stock'}
          disabled={selectedProduct !== null}
          className={`${buttonClass} ${tab === 'stock' ? 'bg-blue-600 text-white' : ''}`}
          onClick={() => {
            if (tab === 'stock' || selectedProduct) return;
            resetList();
            setSearch('');
            setTab('stock');
          }}
        >
          Stock Overview
        </button>

        <button
          aria-pressed={tab === 'history'}
          disabled={selectedProduct !== null}
          className={`${buttonClass} ${tab === 'history' ? 'bg-blue-600 text-white' : ''}`}
          onClick={() => {
            if (tab === 'history' || selectedProduct) return;
            resetList();
            setSearch('');
            setTab('history');
          }}
        >
          Movement History
        </button>
      </div>

      <section className={cardClass}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-sm font-medium">Search inventory</span>
            <input
              className={inputClass}
              value={search}
              disabled={selectedProduct !== null}
              maxLength={255}
              placeholder="Search name, SKU or reason"
              onChange={event => {
                resetList();
                setSearch(event.target.value);
              }}
            />
          </label>

          {tab === 'stock' ? (
            <label className="flex items-center gap-2 self-end py-2">
              <input
                type="checkbox"
                checked={lowStock}
                disabled={selectedProduct !== null}
                onChange={event => {
                  resetList();
                  setLowStock(event.target.checked);
                }}
              />
              Low stock only
            </label>
          ) : (
            <label htmlFor="inventory-movement-filter" className="space-y-1">
              <span className="text-sm font-medium">Movement type</span>
              <select
                id="inventory-movement-filter"
                aria-label="Movement type"
                className={inputClass}
                value={movementType}
                onChange={event => {
                  resetList();
                  setMovementType(event.target.value);
                }}
              >
                <option value="">All movements</option>
                <option value="in">Stock In</option>
                <option value="out">Stock Out</option>
                <option value="adjustment">Adjustment</option>
              </select>
            </label>
          )}
        </div>
      </section>

      <section className={cardClass} aria-busy={loading}>
        {loading ? (
          <p role="status">Loading inventory...</p>
        ) : error ? (
          <div className="space-y-3">
            <p role="alert" className="text-red-600 break-words">
              {error}
            </p>
            <button
              className={buttonClass}
              onClick={() => {
                setLoading(true);
                setRefresh(value => value + 1);
              }}
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <p className="mb-4 text-sm text-slate-500">
              {number(total)} {tab === 'stock' ? 'products' : 'movements'}
            </p>

            {total === 0 ? (
              <p>No inventory records found.</p>
            ) : tab === 'stock' ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b dark:border-slate-700">
                    <tr>
                      {['Product', 'SKU', 'Stock', 'Threshold', 'Status', ...(canManage ? ['Actions'] : [])].map(label => (
                        <th key={label} className="p-3">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {products.map(product => (
                      <tr key={product.id} className="border-b dark:border-slate-800">
                        <td className="p-3 font-medium break-words">
                          {product.name}
                        </td>
                        <td className="p-3 break-all">{product.sku}</td>
                        <td className="p-3 whitespace-nowrap">
                          {number(product.stock_quantity)} {product.unit}
                        </td>
                        <td className="p-3">
                          {number(product.low_stock_threshold)}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          {product.stock_quantity === 0 ? (
                            <span className="text-red-600 dark:text-red-400">
                              Out of stock
                            </span>
                          ) : product.stock_quantity <= product.low_stock_threshold ? (
                            <span className="text-amber-700 dark:text-amber-400">
                              Low stock
                            </span>
                          ) : (
                            <span className="text-green-700 dark:text-green-400">
                              In stock
                            </span>
                          )}
                        </td>
                        {canManage && (
                          <td className="p-3">
                            <button
                              className={buttonClass}
                              disabled={selectedProduct !== null}
                              aria-label={`Record movement for ${product.name}`}
                              onClick={() => {
                                setNotice('');
                                setSelectedProduct(product);
                              }}
                            >
                              Record Movement
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="space-y-3">
                {movements.map(movement => (
                  <article
                    key={movement.id}
                    className="rounded-lg border border-slate-200 p-4 dark:border-slate-700"
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="font-semibold break-words">
                          {movement.product_name}
                        </h3>
                        <p className="text-xs text-slate-500 break-all">
                          {movement.product_sku}
                          {movement.product_archived ? ' · Archived' : ''}
                        </p>
                      </div>
                      <span className="text-sm font-medium">
                        {movementLabels[movement.movement_type]}
                      </span>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <p className="text-xs text-slate-500">Before</p>
                        <p className="font-semibold break-all">
                          {number(movement.quantity_before)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-500">Change</p>
                        <p className="font-semibold break-all">
                          {movement.quantity_delta > 0 ? '+' : ''}
                          {number(movement.quantity_delta)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-500">After</p>
                        <p className="font-semibold break-all">
                          {number(movement.quantity_after)}
                        </p>
                      </div>
                    </div>

                    <p className="mt-3 text-sm whitespace-pre-wrap break-words">
                      {movement.reason}
                    </p>

                    <p className="mt-3 text-xs text-slate-500 break-all">
                      {movement.actor_email} · Ledger #{movement.ledger_seq}
                    </p>

                    <time
                      className="text-xs text-slate-500"
                      dateTime={movement.created_at}
                    >
                      {new Date(movement.created_at).toLocaleString()}
                    </time>
                  </article>
                ))}
              </div>
            )}

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <button
                className={buttonClass}
                disabled={page <= 1 || selectedProduct !== null}
                onClick={() => changePage(page - 1)}
              >
                Previous
              </button>

              <span className="text-sm">
                Page {page} of {Math.max(1, pageCount)}
              </span>

              <button
                className={buttonClass}
                disabled={page >= pageCount || selectedProduct !== null}
                onClick={() => changePage(page + 1)}
              >
                Next
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
