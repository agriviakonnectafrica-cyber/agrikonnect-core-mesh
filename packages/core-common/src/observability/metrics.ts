export interface MetricLabels {
  [label: string]: string | number;
}

function labelKey(labels: MetricLabels): string {
  return Object.keys(labels).sort().map((key) => `${key}=${String(labels[key])}`).join('|');
}

function formatLabels(labels: MetricLabels): string {
  const entries = Object.entries(labels);
  if (entries.length === 0) return '';
  return `{${entries.map(([key, value]) => `${key}="${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '')}"`).join(',')}}`;
}

export class PrometheusRegistry {
  private counters = new Map<string, { help: string; values: Map<string, { labels: MetricLabels; value: number }> }>();
  private histograms = new Map<string, { help: string; buckets: number[]; values: Map<string, { labels: MetricLabels; counts: number[]; sum: number; count: number }> }>();

  counter(name: string, help: string, labels: MetricLabels, increment = 1): void {
    let metric = this.counters.get(name);
    if (!metric) { metric = { help, values: new Map() }; this.counters.set(name, metric); }
    const key = labelKey(labels);
    const current = metric.values.get(key) ?? { labels, value: 0 };
    current.value += increment;
    metric.values.set(key, current);
  }

  observe(name: string, help: string, labels: MetricLabels, value: number, buckets: number[]): void {
    let metric = this.histograms.get(name);
    if (!metric) { metric = { help, buckets, values: new Map() }; this.histograms.set(name, metric); }
    const key = labelKey(labels);
    const current = metric.values.get(key) ?? { labels, counts: buckets.map(() => 0), sum: 0, count: 0 };
    buckets.forEach((bucket, index) => { if (value <= bucket) current.counts[index]! += 1; });
    current.sum += value;
    current.count += 1;
    metric.values.set(key, current);
  }

  render(): string {
    const lines: string[] = [];
    for (const [name, metric] of this.counters) {
      lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} counter`);
      for (const { labels, value } of metric.values.values()) lines.push(`${name}${formatLabels(labels)} ${value}`);
    }
    for (const [name, metric] of this.histograms) {
      lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} histogram`);
      for (const { labels, counts, sum, count } of metric.values.values()) {
        counts.forEach((bucketCount, index) => lines.push(`${name}_bucket${formatLabels({ ...labels, le: metric.buckets[index]! })} ${bucketCount}`));
        lines.push(`${name}_bucket${formatLabels({ ...labels, le: '+Inf' })} ${count}`);
        lines.push(`${name}_sum${formatLabels(labels)} ${sum}`, `${name}_count${formatLabels(labels)} ${count}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }
}

export const metrics = new PrometheusRegistry();