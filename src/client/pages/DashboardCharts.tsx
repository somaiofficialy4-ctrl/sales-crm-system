import {
  BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer,
  PieChart, Pie, Cell, Legend
} from 'recharts';

type NamedCount = Record<string, number>;

const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';
const chartPalette = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#7c3aed'];

function asChartData(counts: NamedCount): { name: string; value: number }[] {
  return Object.entries(counts).map(([name, value]) => ({ name: name[0].toUpperCase() + name.slice(1), value: Number(value) }));
}

export default function DashboardCharts({
  leads, deals, activities
}: {
  leads: NamedCount | null;
  deals: NamedCount | null;
  activities: NamedCount | null;
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className={cardClass} aria-label="Leads by status chart">
        <h3 className="text-lg font-semibold">Leads by status</h3>
        {!leads ? <p className="mt-2 text-sm text-slate-500">No leads yet.</p> : (
          <div className="mt-3 h-64 min-w-0" data-chart="leads-by-status">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={asChartData(leads)}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="value" fill="#2563eb" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
      <section className={cardClass} aria-label="Deals by status chart">
        <h3 className="text-lg font-semibold">Deals by status</h3>
        {!deals ? <p className="mt-2 text-sm text-slate-500">No deals yet.</p> : (
          <div className="mt-3 h-64 min-w-0" data-chart="deals-by-status">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={asChartData(deals)} dataKey="value" nameKey="name" outerRadius={80} label>
                  {asChartData(deals).map((entry, idx) => (
                    <Cell key={entry.name} fill={chartPalette[idx % chartPalette.length]} />
                  ))}
                </Pie>
                <Legend />
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
      <section className={`${cardClass} lg:col-span-2`} aria-label="Activities by status chart">
        <h3 className="text-lg font-semibold">Activities by status</h3>
        {!activities ? <p className="mt-2 text-sm text-slate-500">No activities yet.</p> : (
          <div className="mt-3 h-64 min-w-0" data-chart="activities-by-status">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={asChartData(activities)}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="value" fill="#16a34a" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
