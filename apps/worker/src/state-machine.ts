import type { AuditStatus } from '../../../packages/engine/src/pipeline/persistence.ts';

/**
 * Audit state machine.
 *
 * The pipeline is asynchronous and multi-stage, so a late-arriving job can
 * always try to write a status the audit has already moved past — an
 * enrichment finishing after the user cancelled, a retry of a stage that
 * already completed. Without an explicit transition table those writes land,
 * and a CANCELED audit silently becomes COMPLETED.
 */

export const AUDIT_STATUSES = [
  'QUEUED', 'CRAWLING', 'ANALYZING', 'SCORING', 'ENRICHING',
  'COMPLETED', 'FAILED', 'CANCELED',
] as const;

/** No job may move an audit out of these. */
export const TERMINAL_STATUSES: readonly AuditStatus[] = ['COMPLETED', 'FAILED', 'CANCELED'];

/**
 * Legal forward transitions. FAILED and CANCELED are reachable from any
 * non-terminal state and are therefore not listed per-state.
 */
const FORWARD: Record<AuditStatus, readonly AuditStatus[]> = {
  QUEUED: ['CRAWLING'],
  CRAWLING: ['ANALYZING'],
  ANALYZING: ['SCORING'],
  SCORING: ['ENRICHING', 'COMPLETED'],
  // Enrichment refines a score that has already been published, so COMPLETED
  // is reachable from here more than once as each provider lands.
  ENRICHING: ['COMPLETED'],
  COMPLETED: [],
  FAILED: [],
  CANCELED: [],
};

export function isTerminal(status: AuditStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function canTransition(from: AuditStatus, to: AuditStatus): boolean {
  if (from === to) return true; // idempotent re-writes are harmless
  if (isTerminal(from)) return false;
  if (to === 'FAILED' || to === 'CANCELED') return true;
  return FORWARD[from].includes(to);
}

export class IllegalTransitionError extends Error {
  readonly from: AuditStatus;
  readonly to: AuditStatus;
  constructor(from: AuditStatus, to: AuditStatus) {
    super(`Illegal audit transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function assertTransition(from: AuditStatus, to: AuditStatus): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

/**
 * Tracks one audit's status and rejects illegal moves.
 *
 * `apply` returns false rather than throwing for terminal states: a job
 * finishing after cancellation is expected, not exceptional, and should be
 * dropped quietly rather than retried.
 */
export class AuditStateMachine {
  private current: AuditStatus;
  private readonly log: Array<{ from: AuditStatus; to: AuditStatus; at: Date }> = [];

  constructor(initial: AuditStatus = 'QUEUED') {
    this.current = initial;
  }

  get status(): AuditStatus {
    return this.current;
  }

  get history(): ReadonlyArray<{ from: AuditStatus; to: AuditStatus; at: Date }> {
    return this.log;
  }

  get isTerminal(): boolean {
    return isTerminal(this.current);
  }

  /** @returns true if the transition was applied. */
  apply(to: AuditStatus, now: Date = new Date()): boolean {
    if (this.current === to) return true;
    if (!canTransition(this.current, to)) return false;
    this.log.push({ from: this.current, to, at: now });
    this.current = to;
    return true;
  }

  /** Throwing form, for transitions a bug — not a race — would cause. */
  transition(to: AuditStatus, now?: Date): void {
    if (this.current === to) return;
    assertTransition(this.current, to);
    this.apply(to, now);
  }
}
