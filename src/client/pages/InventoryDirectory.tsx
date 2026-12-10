import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { formatAmount, parseAmountMajor, amountMinorToMajorInput } from '../../shared/money';
import { currencyCodes } from '../../shared/currency';
import { Link } from 'react-router-dom';
import type { AuthUser } from '../lib/auth';

type Kind = 'products' | 'categories';

type Category = {
  id: string;
  name: string;
  description: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
};

type Product = Category & {
  sku: string;
  category_id: string | null;
  category_name: string | null;
  category_archived: number | null;
  unit: string;
  price_minor: number;
  cost_minor?: number;
  currency: string;
  stock_quantity: number;
  low_stock_threshold: number;
};

type RecordItem = Category | Product;

type DirectoryResponse = {
  products?: Product[];
  categories?: Category[];
  page: number;
  pageCount: number;
  total: number;
};

const pageSize = 20;

const cardClass =
  'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';

const inputClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

const buttonClass =
  'rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800';

function isProduct(item: RecordItem): item is Product {
  return 'sku' in item;
}

function displayMoney(value: number, currency: string): string {
  return `${formatAmount(value, currency)} (${currency})`;
}

type InventoryForm = {
  name: string;
  description: string;
  sku: string;
  category_id: string;
  unit: string;
  price: string;
  cost: string;
  currency: string;
  threshold: string;
};

const emptyForm: InventoryForm = {
  name: '',
  description: '',
  sku: '',
  category_id: '',
  unit: 'piece',
  price: '0',
  cost: '0',
  currency: 'USD',
  threshold: '0'
};

export default function InventoryDirectory({
  user,
  kind
}: {
  user: AuthUser;
  kind: Kind;
}) {
  const productsMode = kind === 'products';
  const title = productsMode ? 'Products' : 'Categories';
  const endpoint = productsMode
    ? '/api/products'
    : '/api/product-categories';

  const canManage = user.role === 'admin' || user.role === 'manager';

  const [form, setForm] = useState<InventoryForm>(emptyForm);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RecordItem | null>(null);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryLoading, setCategoryLoading] = useState(false);
  const [categoryError, setCategoryError] = useState('');
  const [categoryRetry, setCategoryRetry] = useState(0);

  const [records, setRecords] = useState<RecordItem[]>([]);
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [lowStock, setLowStock] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [archiveError, setArchiveError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [businessMissing, setBusinessMissing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<RecordItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    async function load() {
      setLoading(true);
      setError('');
      setBusinessMissing(false);
      setRecords([]);

      try {
        const params = new URLSearchParams({
          search,
          archived: archived ? '1' : '0',
          page: String(page),
          limit: String(pageSize)
        });

        if (productsMode && lowStock !== 'all') {
          params.set('lowStock', lowStock);
        }

        if (productsMode && categoryFilter) {
          params.set('categoryId', categoryFilter);
        }

        const response = await fetch(`${endpoint}?${params}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal
        });

        if (signal.aborted) return;

        if (response.status === 400) {
          const body = await response.json() as { error?: string };

          if (signal.aborted) return;

          if (body.error === 'Business not configured') {
            setBusinessMissing(true);
            setTotal(0);
            setPageCount(1);
            return;
          }
        }

        if (!response.ok) {
          throw new Error(
            response.status === 401
              ? 'Your session has expired. Sign in again.'
              : `Unable to load ${title.toLowerCase()}. Please try again.`
          );
        }

        const data = await response.json() as DirectoryResponse;

        if (signal.aborted) return;

        setRecords(
          productsMode ? data.products ?? [] : data.categories ?? []
        );

        setTotal(data.total);
        setPageCount(data.pageCount);

        if (data.page !== page) setPage(data.page);
      } catch (cause) {
        if (signal.aborted) return;

        setRecords([]);
        setTotal(0);
        setPageCount(1);

        setError(
          cause instanceof Error ? cause.message : 'Unable to load records.'
        );
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void load();

    return () => controller.abort();
  }, [endpoint, productsMode, title, search, archived, page, lowStock, categoryFilter, refresh]);

  useEffect(() => {
    if (!selectedId) return;

    const controller = new AbortController();
    const signal = controller.signal;

    async function loadDetails() {
      setDetailLoading(true);
      setDetailError('');
      setSelected(null);

      try {
        const response = await fetch(`${endpoint}/${selectedId}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal
        });

        if (!response.ok) {
          throw new Error('Unable to load record details.');
        }

        const data = await response.json() as RecordItem;

        if (!signal.aborted) setSelected(data);
      } catch (cause) {
        if (!signal.aborted) {
          setDetailError(
            cause instanceof Error ? cause.message : 'Unable to load details.'
          );
        }
      } finally {
        if (!signal.aborted) setDetailLoading(false);
      }
    }

    void loadDetails();

    return () => controller.abort();
  }, [endpoint, selectedId]);

  useEffect(() => {
    if (!productsMode) return;

    const controller = new AbortController();
    const signal = controller.signal;

    async function loadCategories() {
      setCategoryLoading(true);
      setCategoryError('');
      setCategories([]);

      try {
        const all: Category[] = [];
        let current = 1;
        let last = 1;

        for (const archiveState of ['0', '1']) {
          current = 1;
          last = 1;

          do {
          const params = new URLSearchParams({
            archived: archiveState,
            page: String(current),
            limit: '100'
          });

          const response = await fetch(
            `/api/product-categories?${params}`,
            { credentials: 'same-origin', cache: 'no-store', signal }
          );

          if (!response.ok) throw new Error('Unable to load categories.');

          const data = await response.json() as DirectoryResponse;

          if (signal.aborted) return;

          all.push(...(data.categories ?? []));
          last = data.pageCount;
          current += 1;
          } while (current <= last);
        }

        if (!signal.aborted) {
          setCategories(Array.from(
            new Map(all.map(item => [item.id, item])).values()
          ));
        }
      } catch {
        if (!signal.aborted) {
          setCategoryError('Unable to load categories. Please retry.');
        }
      } finally {
        if (!signal.aborted) setCategoryLoading(false);
      }
    }

    void loadCategories();
    return () => controller.abort();
  }, [productsMode, categoryRetry, refresh]);

  function beginCreate() {
    if (!canManage || saving || archived || businessMissing) return;
    closeDetails();
    setEditing(null);
    setForm({ ...emptyForm });
    setFormError('');
    setSuccess('');
    setFormOpen(true);
  }

  function beginEdit(item: RecordItem) {
    if (!canManage || saving || item.archived) return;
    if (isProduct(item) && item.cost_minor === undefined) return;

    closeDetails();
    setEditing(item);
    setForm({
      ...emptyForm,
      name: item.name,
      description: item.description ?? '',
      ...(isProduct(item) ? {
        sku: item.sku,
        category_id: item.category_id ?? '',
        unit: item.unit,
        price: amountMinorToMajorInput(item.price_minor, item.currency),
        cost: amountMinorToMajorInput(item.cost_minor ?? 0, item.currency),
        currency: item.currency,
        threshold: String(item.low_stock_threshold)
      } : {})
    });
    setFormError('');
    setSuccess('');
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditing(null);
    setForm({ ...emptyForm });
    setFormError('');
  }

  function changeField(key: keyof InventoryForm, value: string) {
    setForm(current => ({ ...current, [key]: value }));
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canManage || saveLock.current || !formOpen || archived) return;

    setFormError('');
    setSuccess('');

    if (!form.name.trim()) {
      setFormError('Enter a name.');
      return;
    }

    const payload: Record<string, string | number | null> = {
      name: form.name.trim(),
      description: form.description.trim() || null
    };

    if (productsMode) {
      if (categoryLoading || categoryError) return;

      const price = parseAmountMajor(form.price, form.currency);
      const cost = parseAmountMajor(form.cost, form.currency);
      const threshold = Number(form.threshold);

      if (!form.sku.trim() || !form.unit.trim()) {
        setFormError('Enter a SKU and unit.');
        return;
      }

      if (price === null || cost === null) {
        setFormError('Enter valid non-negative prices for the selected currency.');
        return;
      }

      if (!/^[0-9]+$/.test(form.threshold) ||
          !Number.isSafeInteger(threshold) || threshold < 0) {
        setFormError('Enter a valid whole-number stock threshold.');
        return;
      }

      Object.assign(payload, {
        sku: form.sku.trim(),
        category_id: form.category_id || null,
        unit: form.unit.trim(),
        price_minor: price,
        cost_minor: cost,
        currency: form.currency,
        low_stock_threshold: threshold
      });
    }

    saveLock.current = true;
    setSaving(true);

    try {
      const response = await fetch(
        editing ? `${endpoint}/${editing.id}` : endpoint,
        {
          method: editing ? 'PUT' : 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': user.csrfToken
          },
          body: JSON.stringify(payload)
        }
      );

      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };

        if (response.status === 401 || response.status === 403) {
          throw new Error('Session expired or permission denied. Sign in again.');
        }

        if (response.status === 400 || response.status === 409) {
          throw new Error(body.error || 'Review the entered details.');
        }

        throw new Error('Unable to save this record. Please try again.');
      }

      setSuccess(editing ? 'Record updated successfully.' : 'Record created successfully.');
      closeForm();
      resetFilters();
      setRefresh(value => value + 1);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : 'Unable to save record.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  async function archiveRecord(item: RecordItem) {
    if (!canManage || saveLock.current || item.archived) return;

    setArchiveError('');

    if (isProduct(item) && item.stock_quantity !== 0) {
      setArchiveError('Product stock must be zero before archiving.');
      return;
    }

    const message = isProduct(item)
      ? 'Archived products become read-only.'
      : 'Existing products retain this category, but new associations are blocked.';

    if (!window.confirm(`Archive ${item.name}? ${message}`)) return;

    saveLock.current = true;
    setSaving(true);
    setSuccess('');
    closeDetails();
    closeForm();

    try {
      const response = await fetch(
        `${endpoint}/${item.id}/archive`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': user.csrfToken
          },
          body: '{}'
        }
      );

      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };

        if (response.status === 401 || response.status === 403) {
          throw new Error('Session expired or permission denied.');
        }

        if (response.status === 409) {
          throw new Error(body.error || 'This record cannot be archived.');
        }

        throw new Error('Unable to archive this record.');
      }

      setSuccess('Record archived successfully. It is now read-only.');
      setRefresh(value => value + 1);
    } catch (cause) {
      setArchiveError(cause instanceof Error
        ? cause.message
        : 'Unable to archive this record.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  function closeDetails() {
    setSelectedId(null);
    setSelected(null);
    setDetailError('');
    setDetailLoading(false);
  }

  function resetFilters() {
    closeDetails();
    setSearch('');
    setLowStock('all');
    setCategoryFilter('');
    setArchiveError('');
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">
            Product management
          </p>
          <h2 className="mt-1 text-3xl font-bold">{title}</h2>
          <p className="mt-2 text-slate-500">
            {productsMode
              ? 'Browse products, prices and stock availability.'
              : 'Organize products into business categories.'}
          </p>
        </div>

        <Link
          to={productsMode ? '/product-categories' : '/products'}
          className={buttonClass}
        >
          {productsMode ? 'View categories' : 'View products'}
        </Link>
      </header>

      {canManage && !archived && !businessMissing && !formOpen && (
        <button
          type="button"
          onClick={beginCreate}
          disabled={saving || loading || Boolean(error)}
          className="rounded-lg bg-blue-600 px-4 py-2.5 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {productsMode ? 'Add product' : 'Add category'}
        </button>
      )}

      {archiveError && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800 dark:bg-red-950 dark:text-red-200">
          {archiveError}
        </p>
      )}

      {success && (
        <p role="status" className="rounded-lg bg-green-50 p-3 text-green-800 dark:bg-green-950 dark:text-green-200">
          {success}
        </p>
      )}

      {formOpen && canManage && !archived && (
        <section className={`${cardClass} space-y-5`} aria-labelledby="inventory-form-title">
          <h3 id="inventory-form-title" className="text-xl font-semibold">
            {editing ? 'Edit' : 'Create'} {productsMode ? 'product' : 'category'}
          </h3>

          <form onSubmit={submitForm} className="space-y-5">
            {formError && <p role="alert" className="text-red-600">{formError}</p>}

            <fieldset disabled={saving} className="grid gap-4 sm:grid-cols-2">
              <label htmlFor="inventory-name" className="block text-sm font-medium">
                Name
                <input id="inventory-name" required maxLength={255} className={inputClass}
                  value={form.name} onChange={e => changeField('name', e.target.value)} />
              </label>

              {productsMode && (
                <>
                  <label htmlFor="inventory-sku" className="block text-sm font-medium">
                    SKU
                    <input id="inventory-sku" required maxLength={100} className={inputClass}
                      value={form.sku} onChange={e => changeField('sku', e.target.value)} />
                  </label>

                  <label htmlFor="inventory-category" className="block text-sm font-medium">
                    Category
                    <select id="inventory-category" aria-label="Category" className={inputClass} value={form.category_id}
                      disabled={categoryLoading || Boolean(categoryError)}
                      onChange={e => changeField('category_id', e.target.value)}>
                      <option value="">Uncategorized</option>
                      {editing && isProduct(editing) && editing.category_id &&
                        !categories.some(item => item.id === editing.category_id) && (
                          <option value={editing.category_id}>
                            {editing.category_name || 'Historical category'}
                            {editing.category_archived === 1 ? ' (archived)' : ''}
                          </option>
                        )}
                      {categories.filter(item =>
                        !item.archived ||
                        (editing && isProduct(editing) && editing.category_id === item.id)
                      ).map(item => (
                        <option key={item.id} value={item.id}>
                          {item.name}{item.archived ? ' (archived)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label htmlFor="inventory-unit" className="block text-sm font-medium">
                    Unit
                    <input id="inventory-unit" required maxLength={50} className={inputClass}
                      value={form.unit} onChange={e => changeField('unit', e.target.value)} />
                  </label>

                  <label htmlFor="inventory-currency" className="block text-sm font-medium">
                    Currency
                    <select id="inventory-currency" aria-label="Currency" className={inputClass} value={form.currency}
                      disabled={Boolean(editing)}
                      onChange={e => changeField('currency', e.target.value)}>
                      {currencyCodes.map(code => <option key={code}>{code}</option>)}
                    </select>
                  </label>

                  <label htmlFor="inventory-price" className="block text-sm font-medium">
                    Selling price ({form.currency})
                    <input id="inventory-price" required inputMode="decimal" maxLength={32} className={inputClass}
                      value={form.price} onChange={e => changeField('price', e.target.value)} />
                  </label>

                  <label htmlFor="inventory-cost" className="block text-sm font-medium">
                    Cost price ({form.currency})
                    <input id="inventory-cost" required inputMode="decimal" maxLength={32} className={inputClass}
                      value={form.cost} onChange={e => changeField('cost', e.target.value)} />
                  </label>

                  <label htmlFor="inventory-threshold" className="block text-sm font-medium">
                    Low-stock threshold
                    <input id="inventory-threshold" required inputMode="numeric" maxLength={16} className={inputClass}
                      value={form.threshold} onChange={e => changeField('threshold', e.target.value)} />
                  </label>
                </>
              )}

              <label htmlFor="inventory-description" className="block text-sm font-medium sm:col-span-2">
                Description
                <textarea id="inventory-description" rows={3} maxLength={2000} className={inputClass}
                  value={form.description} onChange={e => changeField('description', e.target.value)} />
              </label>
            </fieldset>

            {productsMode && categoryLoading && <p role="status">Loading categories…</p>}

            {productsMode && categoryError && (
              <div>
                <p role="alert" className="text-red-600">{categoryError}</p>
                <button type="button" className={buttonClass}
                  onClick={() => setCategoryRetry(value => value + 1)}>
                  Retry categories
                </button>
              </div>
            )}

            {productsMode && (
              <p className="text-sm text-slate-500">
                Stock quantities are managed through inventory movements.
                {editing ? ' Currency cannot be changed in this form.' : ' New products start with zero stock.'}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <button type="submit"
                disabled={saving || (productsMode && (categoryLoading || Boolean(categoryError)))}
                className="rounded-lg bg-blue-600 px-5 py-2 text-white disabled:opacity-50">
                {saving ? 'Saving…' : editing ? 'Save changes' : productsMode ? 'Create product' : 'Create category'}
              </button>
              <button type="button" disabled={saving} onClick={closeForm} className={buttonClass}>
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {!canManage && (
        <p className="rounded-lg border border-slate-200 p-3 text-sm text-slate-500 dark:border-slate-800">
          Read-only access. Contact an administrator or manager to make changes.
        </p>
      )}

      {businessMissing && (
        <section className={cardClass} role="status">
          <h3 className="font-semibold">Business profile required</h3>
          <p className="mt-2 text-sm text-slate-500">
            Configure your business before managing products and categories.
          </p>
          <Link
            to="/business-profile"
            className="mt-3 inline-block font-medium text-blue-700 underline dark:text-blue-300"
          >
            Set up business profile
          </Link>
        </section>
      )}

      {detailLoading && <p role="status">Loading details…</p>}
      {detailError && <p role="alert" className="text-red-600">{detailError}</p>}

      {selected && (
        <section className={`${cardClass} space-y-4`} aria-label="Record details">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-xl font-semibold break-all">{selected.name}</h3>
            <button type="button" className={buttonClass} onClick={closeDetails}>
              Close details
            </button>
          </div>

          {selected.archived === 1 && (
            <p className="text-sm text-slate-500">Archived · read only</p>
          )}

          <p className="whitespace-pre-wrap break-words">
            {selected.description || 'No description provided.'}
          </p>

          {isProduct(selected) && (
            <dl className="grid gap-4 sm:grid-cols-2">
              <div><dt className="text-sm text-slate-500">SKU</dt><dd>{selected.sku}</dd></div>
              <div><dt className="text-sm text-slate-500">Category</dt><dd>{selected.category_name || 'Uncategorized'}{selected.category_archived === 1 ? ' (archived)' : ''}</dd></div>
              <div><dt className="text-sm text-slate-500">Selling price</dt><dd>{displayMoney(selected.price_minor, selected.currency)}</dd></div>
              {canManage && selected.cost_minor !== undefined && (
                <div><dt className="text-sm text-slate-500">Cost price</dt><dd>{displayMoney(selected.cost_minor, selected.currency)}</dd></div>
              )}
              <div><dt className="text-sm text-slate-500">Stock quantity</dt><dd>{selected.stock_quantity} {selected.unit}</dd></div>
              <div><dt className="text-sm text-slate-500">Low-stock threshold</dt><dd>{selected.low_stock_threshold}</dd></div>
            </dl>
          )}
        </section>
      )}

      <section className={`${cardClass} space-y-5`} aria-label={`${title} directory`}>
        <div className="flex flex-wrap gap-2">
          {[false, true].map(value => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={archived === value}
              className={archived === value
                ? 'rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white'
                : buttonClass}
              onClick={() => {
                if (saving) return;
                closeForm();
                closeDetails();
                setSuccess('');
                setArchived(value);
                setPage(1);
              }}
            >
              {value ? 'Archived' : 'Active'}
            </button>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div>
            <label htmlFor="inventory-search" className="mb-1 block text-sm font-medium">
              Search {title.toLowerCase()}
            </label>
            <input
              id="inventory-search"
              type="search"
              maxLength={255}
              className={inputClass}
              value={search}
              onChange={event => {
                closeDetails();
                setSearch(event.target.value);
                setPage(1);
              }}
            />
          </div>

          <button type="button" className={buttonClass} onClick={resetFilters}>
            Clear filters
          </button>
        </div>

        {productsMode && (
          <div className="max-w-xs">
            <label htmlFor="category-filter" className="mb-1 block text-sm font-medium">
              Filter by category
            </label>
            <select
              id="category-filter"
              className={inputClass}
              disabled={categoryLoading || Boolean(categoryError) || saving}
              value={categoryFilter}
              onChange={event => {
                closeDetails();
                setCategoryFilter(event.target.value);
                setPage(1);
              }}
            >
              <option value="">All categories</option>
              {categories.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}{item.archived ? ' (archived)' : ''}
                </option>
              ))}
            </select>
            {categoryError && (
              <div className="mt-2">
                <p role="alert" className="text-sm text-red-600">{categoryError}</p>
                <button type="button" className={buttonClass}
                  onClick={() => setCategoryRetry(value => value + 1)}>
                  Retry category filter
                </button>
              </div>
            )}
          </div>
        )}

        {productsMode && (
          <div className="max-w-xs">
            <label htmlFor="stock-filter" className="mb-1 block text-sm font-medium">
              Stock availability
            </label>
            <select
              id="stock-filter"
              className={inputClass}
              value={lowStock}
              onChange={event => {
                closeDetails();
                setLowStock(event.target.value);
                setPage(1);
              }}
            >
              <option value="all">All stock levels</option>
              <option value="1">Low stock</option>
              <option value="0">Above threshold</option>
            </select>
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-red-50 p-4 dark:bg-red-950">
            <p role="alert" className="text-sm text-red-800 dark:text-red-200">{error}</p>
            <button
              type="button"
              className={`${buttonClass} mt-3`}
              onClick={() => setRefresh(value => value + 1)}
            >
              Retry
            </button>
          </div>
        )}

        {loading && (
          <p role="status" className="py-8 text-center text-slate-500">
            Loading {title.toLowerCase()}…
          </p>
        )}

        {!loading && !error && !businessMissing && records.length === 0 && (
          <div className="py-10 text-center">
            <h3 className="font-semibold">No {archived ? 'archived ' : ''}{title.toLowerCase()} found</h3>
            <p className="mt-2 text-sm text-slate-500">
              {search || lowStock !== 'all' || categoryFilter
                ? 'Try changing or clearing your filters.'
                : 'Records will appear here when available.'}
            </p>
          </div>
        )}

        {!loading && !error && records.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[650px] text-left text-sm">
                <caption className="sr-only">{archived ? 'Archived' : 'Active'} {title.toLowerCase()}</caption>
                <thead className="border-b border-slate-200 text-xs uppercase text-slate-500 dark:border-slate-800">
                  <tr>
                    <th scope="col" className="p-3">Name</th>
                    {productsMode ? (
                      <>
                        <th scope="col" className="p-3">SKU</th>
                        <th scope="col" className="p-3">Category</th>
                        <th scope="col" className="p-3">Selling price</th>
                        <th scope="col" className="p-3">Stock</th>
                      </>
                    ) : (
                      <th scope="col" className="p-3">Description</th>
                    )}
                    <th scope="col" className="p-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {records.map(item => (
                    <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                      <th scope="row" className="max-w-52 break-words p-3 font-medium">{item.name}</th>
                      {isProduct(item) ? (
                        <>
                          <td className="p-3">{item.sku}</td>
                          <td className="p-3">{item.category_name || 'Uncategorized'}{item.category_archived === 1 ? ' (archived)' : ''}</td>
                          <td className="p-3">{displayMoney(item.price_minor, item.currency)}</td>
                          <td className="p-3">
                            <span>{item.stock_quantity}</span>
                            {!item.archived && item.stock_quantity <= item.low_stock_threshold && (
                              <span className="ml-2 rounded-full bg-amber-100 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                                Low stock
                              </span>
                            )}
                          </td>
                        </>
                      ) : (
                        <td className="max-w-80 break-words p-3">{item.description || '—'}</td>
                      )}
                      <td className="p-3">
                        <button
                          type="button"
                          className="font-medium text-blue-700 underline dark:text-blue-300"
                          onClick={() => setSelectedId(item.id)}
                        >
                          View
                        </button>
                        {canManage && !item.archived && !archived && (
                          <button type="button" disabled={saving}
                            onClick={() => beginEdit(item)}
                            className="ml-3 font-medium text-blue-700 underline disabled:opacity-50 dark:text-blue-300">
                            Edit
                          </button>
                        )}
                        {canManage && !item.archived && !archived && (
                          <button
                            type="button"
                            disabled={saving || (isProduct(item) && item.stock_quantity !== 0)}
                            title={isProduct(item) && item.stock_quantity !== 0
                              ? 'Stock must be zero before archiving'
                              : undefined}
                            onClick={() => void archiveRecord(item)}
                            className="ml-3 font-medium text-red-700 underline disabled:opacity-50 dark:text-red-300"
                          >
                            Archive
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
              <p className="text-sm text-slate-500">
                Page {page} of {pageCount} · {total} matching records
              </p>

              <div className="flex gap-2">
                <button
                  type="button"
                  className={buttonClass}
                  disabled={page <= 1}
                  onClick={() => {
                    closeDetails();
                    setLoading(true);
                    setRecords([]);
                    setPage(value => Math.max(1, value - 1));
                  }}
                >
                  Previous
                </button>

                <button
                  type="button"
                  className={buttonClass}
                  disabled={page >= pageCount}
                  onClick={() => {
                    closeDetails();
                    setLoading(true);
                    setRecords([]);
                    setPage(value => Math.min(pageCount, value + 1));
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
