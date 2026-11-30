import type { Metric } from "../instance-report/instance-report.service";
import type { build } from "./build-app";

type App = Awaited<ReturnType<typeof build>>;

/** Writes one stored event straight to the table, so a test controls receivedAt and order. */
export async function insertRow(
  app: App,
  row: {
    instanceId: string;
    batchId: string;
    label?: string | null;
    n8nVersion?: string;
    dataPoints: Metric[];
    receivedAt: string;
    consumerId?: string | null;
  },
): Promise<void> {
  await app.dataSource.query(
    `INSERT INTO instance_reports (instanceId, batchId, label, n8nVersion, data, receivedAt, consumerId)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      row.instanceId,
      row.batchId,
      row.label ?? null,
      row.n8nVersion ?? "1.99.0",
      JSON.stringify(row.dataPoints),
      row.receivedAt,
      row.consumerId ?? null,
    ],
  );
}
