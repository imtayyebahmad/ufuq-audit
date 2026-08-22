import { NextResponse } from 'next/server';
import { getHealthReport } from '@/lib/health';

/**
 * Deployment health check — validates Postgres and Redis connectivity and
 * reports which optional API keys are configured. Meant for uptime monitors
 * and a manual `curl` during deploys, not for the browser UI.
 */
export async function GET() {
  const report = await getHealthReport();
  const httpStatus = report.status === 'down' ? 503 : 200;
  return NextResponse.json(report, { status: httpStatus, headers: { 'Cache-Control': 'no-store' } });
}
