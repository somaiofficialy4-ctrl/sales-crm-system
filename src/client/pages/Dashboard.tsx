export default function Dashboard() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold">Dashboard</h2>
        <p className="text-slate-500 mt-2">
          Welcome to your business management workspace.
        </p>
      </div>

      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {['Customers', 'Sales', 'Revenue'].map(title => (
          <article
            key={title}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5"
          >
            <h3 className="font-medium">{title}</h3>
            <p className="text-3xl mt-3 text-slate-400">—</p>
            <p className="text-xs text-slate-500 mt-3">
              Module not yet implemented
            </p>
          </article>
        ))}
      </div>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <h3 className="font-semibold text-lg">
          Application foundation
        </h3>

        <p className="text-slate-500 mt-2">
          Authentication is connected to the local database.
          Business modules will be enabled in future batches.
        </p>
      </section>
    </div>
  );
}
