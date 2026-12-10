import {
  BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer,
  PieChart, Pie, Cell, Legend
} from 'recharts';

type NamedCount = Record<string, number>;

const cardClass = 'rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900';
const chartPalette = ['var(--chart-blue)', 'var(--chart-green)', 'var(--chart-rose)'];
const tick = { fill: 'var(--chart-text)', fontSize: 11 };
const tooltip = { color: 'var(--chart-text)', backgroundColor: 'var(--chart-surface)', borderColor: 'var(--chart-grid)' };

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
    <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
      <section className={cardClass} aria-label="Leads by status chart">
        <h3 className="text-lg font-semibold">Leads by status</h3>
        {!leads ? <p className="mt-2 text-sm text-slate-500">No leads yet.</p> : (
          <div className="workspace-chart mt-3 h-48 min-w-0" data-chart="leads-by-status">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={asChartData(leads)}>
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="name" tick={tick} tickLine={false} axisLine={{ stroke: 'var(--chart-grid)' }} />
                <YAxis allowDecimals={false} width="auto" tick={tick} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={tooltip} />
                <Bar dataKey="value" fill="var(--chart-blue)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
      <section className={cardClass} aria-label="Deals by status chart">
        <h3 className="text-lg font-semibold">Deals by status</h3>
        {!deals ? <p className="mt-2 text-sm text-slate-500">No deals yet.</p> : (
          <div className="workspace-chart mt-3 h-48 min-w-0" data-chart="deals-by-status">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={asChartData(deals)} dataKey="value" nameKey="name" outerRadius="70%" stroke="var(--chart-surface)" strokeWidth={2}>
                  {asChartData(deals).map((entry, idx) => (
                    <Cell key={entry.name} fill={chartPalette[idx % chartPalette.length]} />
                  ))}
                </Pie>
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Tooltip contentStyle={tooltip} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
      <section className={cardClass} aria-label="Activities by status chart">
        <h3 className="text-lg font-semibold">Activities by status</h3>
        {!activities ? <p className="mt-2 text-sm text-slate-500">No activities yet.</p> : (
          <div className="workspace-chart mt-3 h-48 min-w-0" data-chart="activities-by-status">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={asChartData(activities)}>
                <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="name" tick={tick} tickLine={false} axisLine={{ stroke: 'var(--chart-grid)' }} />
                <YAxis allowDecimals={false} width="auto" tick={tick} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={tooltip} />
                <Bar dataKey="value" fill="var(--chart-green)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
