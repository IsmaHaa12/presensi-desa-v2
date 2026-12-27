import {
  HttpException, Inject, Injectable, NotFoundException, OnModuleDestroy,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import type { PdfReportRequest } from '@sipdes/contracts';
import { newToken, tokenDigest } from '../auth/auth-http.js';
import { AuthService, type AuthenticatedSession } from '../auth/auth.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PdfData } from './pdf-data.js';
import { renderAttendancePdf } from './pdf-renderer.js';

const lifetimeMs = 300_000;
const rateWindowMs = 60_000;
const maxExports = 8;
const maxDeliveries = 12;
const maxConcurrent = 2;
const maxRateBuckets = 128;
type Export = {
  owner: bigint; session: bigint; expires: number; bytes: Buffer; filename: string;
  kind: PdfReportRequest['kind']; deliveries: number;
};

@Injectable()
export class PdfExports implements OnModuleDestroy {
  private readonly exports = new Map<string, Export>();
  private readonly limits = new Map<bigint, { count: number; expires: number }>();
  private readonly generating = new Set<bigint>();
  private readonly cleanup = setInterval(() => this.prune(Date.now()), 30_000).unref();

  constructor(
    @Inject(PdfData) private readonly data: PdfData,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(PrismaService) private readonly db: PrismaService,
  ) {}

  onModuleDestroy() {
    clearInterval(this.cleanup);
    this.exports.clear();
  }

  private prune(now: number) {
    for (const [id, entry] of this.exports) if (entry.expires <= now) this.exports.delete(id);
    for (const [id, limit] of this.limits) if (limit.expires <= now) this.limits.delete(id);
  }

  async create(input: PdfReportRequest, session: AuthenticatedSession, sessionDigest: string | undefined, disconnected: AbortSignal) {
    const now = Date.now();
    this.prune(now);
    if (!sessionDigest) throw new UnauthorizedException('Authentication required.');
    if (this.generating.has(session.userId)) throw new HttpException('Try again later.', 429);
    if (this.exports.size + this.generating.size >= maxExports || this.generating.size >= maxConcurrent) {
      throw new ServiceUnavailableException();
    }
    const existing = this.limits.get(session.userId);
    if ((existing?.count ?? 0) >= 4) throw new HttpException('Try again later.', 429);
    if (!existing && this.limits.size >= maxRateBuckets) throw new ServiceUnavailableException();
    this.limits.set(session.userId, { count: (existing?.count ?? 0) + 1, expires: existing?.expires ?? now + rateWindowMs });
    this.generating.add(session.userId);
    try {
      const snapshot = await this.data.snapshot(input);
      const signal = AbortSignal.any([disconnected, AbortSignal.timeout(5_000)]);
      const bytes = await renderAttendancePdf(snapshot, signal);
      const current = await this.auth.authenticate(sessionDigest);
      if (!current || current.sessionId !== session.sessionId || current.userId !== session.userId || current.role !== 'admin') {
        throw new UnauthorizedException('Authentication required.');
      }
      await this.db.auditEvent.create({ data: {
        actorUserId: current.userId, action: 'report.pdf_generated', targetType: 'attendance_report', targetId: input.kind,
        metadata: { from: snapshot.from, to: snapshot.to, employees: snapshot.total, bytes: bytes.length },
      }, select: { id: true } });
      signal.throwIfAborted();
      const reportId = newToken();
      const expires = Math.min(Date.now() + lifetimeMs, current.expiresAt.getTime());
      if (expires <= Date.now()) throw new UnauthorizedException('Authentication required.');
      this.exports.set(tokenDigest(reportId), {
        owner: current.userId, session: current.sessionId, expires, bytes, deliveries: 0,
        kind: input.kind, filename: 'sipdes-simulasi-' + input.kind + '-' + snapshot.from + '-' + snapshot.to + '.pdf',
      });
      return { reportId, expiresAt: new Date(expires).toISOString(), generatedAt: snapshot.generatedAt.toISOString(),
        simulation: true as const, empty: snapshot.total === 0 };
    } catch (error) {
      if (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name)) throw new ServiceUnavailableException();
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.meta?.code === '57014') {
        throw new ServiceUnavailableException();
      }
      throw error;
    } finally {
      this.generating.delete(session.userId);
    }
  }

  async read(id: string, session: AuthenticatedSession, digest: string | undefined, mode: 'inline' | 'attachment') {
    const now = Date.now();
    this.prune(now);
    const entry = this.exports.get(tokenDigest(id));
    if (!entry || entry.owner !== session.userId || entry.session !== session.sessionId) throw new NotFoundException();
    const current = digest && await this.auth.authenticate(digest);
    if (!current || current.role !== 'admin' || current.sessionId !== entry.session || current.userId !== entry.owner) {
      throw new UnauthorizedException('Authentication required.');
    }
    if (entry.expires <= Date.now()) throw new NotFoundException();
    if (entry.deliveries >= maxDeliveries) throw new HttpException('Try again later.', 429);
    // Reserve synchronously at the authorization decision, before yielding to audit I/O.
    entry.deliveries++;
    try {
      await this.db.auditEvent.create({ data: {
        actorUserId: session.userId, action: 'report.pdf_delivery_authorized', targetType: 'attendance_report', targetId: entry.kind,
        metadata: { mode },
      }, select: { id: true } });
    } catch (error) {
      entry.deliveries--;
      throw error;
    }
    return entry;
  }
}
