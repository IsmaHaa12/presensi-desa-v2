import { ConflictException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
  employeeErrors, type Employee, type EmployeeCreate, type EmployeeListQuery, type EmployeePage,
  type EmployeeProvision, type EmployeeStatusChange, type EmployeeUpdate,
} from '@sipdes/contracts';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { PasswordVerifier } from '../auth/password.js';
import { requireTransactionSession } from '../auth/transaction-session.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

const employeeSelection = {
  id: true, employeeCode: true, name: true, position: true, active: true, version: true, userId: true, updatedAt: true,
} satisfies Prisma.EmployeeSelect;
type EmployeeRow = Prisma.EmployeeGetPayload<{ select: typeof employeeSelection }>;

function toEmployee(row: EmployeeRow): Employee {
  return {
    id: row.id.toString(), employeeCode: row.employeeCode, name: row.name, position: row.position,
    status: row.active ? 'active' : 'inactive', version: row.version, accountProvisioned: row.userId !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class EmployeeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(PasswordVerifier) private readonly passwords: PasswordVerifier,
  ) {}

  async list({ q, status, page, pageSize }: EmployeeListQuery): Promise<EmployeePage> {
    const search = { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } as const;
    const where: Prisma.EmployeeWhereInput = {
      active: status === 'all' ? undefined : status === 'active',
      OR: q ? [{ employeeCode: search }, { name: search }, { position: search }] : undefined,
    };
    const [rows, total] = await this.db.$transaction([
      this.db.employee.findMany({
        where, orderBy: { id: 'asc' }, skip: (page - 1) * pageSize, take: pageSize, select: employeeSelection,
      }),
      this.db.employee.count({ where }),
    ], { isolationLevel: 'RepeatableRead' });
    return { items: rows.map(toEmployee), total, page, pageSize };
  }

  async detail(id: bigint) {
    return toEmployee(await this.requireEmployee(this.db, id));
  }

  async create(actor: AuthenticatedSession, input: EmployeeCreate) {
    return this.lifecycle(actor, null, null, true, input);
  }

  async update(actor: AuthenticatedSession, id: bigint, { version, ...changes }: EmployeeUpdate) {
    return this.write(actor, id, async (tx) => {
      this.requireVersion(await this.requireEmployee(tx, id), version);
      const row = await tx.employee.update({ where: { id, version }, data: changes, select: employeeSelection });
      await tx.auditEvent.create({
        data: { actorUserId: actor.userId, action: 'employee.updated', targetType: 'employee',
          targetId: id.toString(), metadata: { fields: Object.keys(changes) } },
        select: { id: true },
      });
      return toEmployee(row);
    });
  }

  async changeStatus(actor: AuthenticatedSession, id: bigint, { version, status }: EmployeeStatusChange) {
    return this.lifecycle(actor, id, version, status === 'active');
  }

  async provision(actor: AuthenticatedSession, id: bigint, input: EmployeeProvision) {
    this.requireProvisionable(await this.requireEmployee(this.db, id), input.version);
    const digest = await this.passwords.hash(input.password);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '1200ms'`;
      const [result] = await tx.$queryRaw<{ status: string }[]>`
        SELECT ${this.db.table('provision_employee_account')}(
          ${actor.userId}, ${actor.sessionId}, ${id}, ${input.version}::integer, ${input.username}, ${digest}
        ) AS status
      `.catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.meta?.code === '55P03') {
          throw new ConflictException(employeeErrors.changed);
        }
        throw error;
      });
      if (result?.status === 'unauthorized') throw new UnauthorizedException('Authentication required.');
      if (result?.status === 'missing') throw new NotFoundException(employeeErrors.notFound);
      if (result?.status === 'changed') throw new ConflictException(employeeErrors.changed);
      if (result?.status === 'duplicate_username') throw new ConflictException(employeeErrors.duplicateUsername);
      if (result?.status !== 'provisioned') throw new ConflictException(employeeErrors.account);
      return toEmployee(await this.requireEmployee(tx, id));
    });
  }

  private async requireEmployee(db: Pick<Prisma.TransactionClient, 'employee'>, id: bigint) {
    const row = await db.employee.findUnique({ where: { id }, select: employeeSelection });
    if (!row) throw new NotFoundException(employeeErrors.notFound);
    return row;
  }

  private requireVersion(row: EmployeeRow, version: number) {
    if (row.version !== version) throw new ConflictException(employeeErrors.changed);
  }

  private requireProvisionable(row: EmployeeRow, version: number) {
    this.requireVersion(row, version);
    if (!row.active || row.userId !== null) throw new ConflictException(employeeErrors.account);
  }

  private async lifecycle(actor: AuthenticatedSession, id: bigint | null, version: number | null, active: boolean,
    input?: EmployeeCreate) {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '1200ms'`;
      const [result] = await tx.$queryRaw<{ outcome: string; result_id: bigint }[]>`
        SELECT * FROM ${this.db.table('apply_employment_change')}(
          ${actor.userId}, ${actor.sessionId}, ${id}::bigint, ${version}::integer, ${active},
          ${input?.employeeCode ?? null}::text, ${input?.name ?? null}::text, ${input?.position ?? null}::text)
      `.catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && ['23P01', '55P03'].includes(String(error.meta?.code))) {
          throw new ConflictException(employeeErrors.changed);
        }
        throw error;
      });
      if (result.outcome === 'unauthorized') throw new UnauthorizedException('Authentication required.');
      if (result.outcome === 'missing') throw new NotFoundException(employeeErrors.notFound);
      if (result.outcome === 'duplicate') throw new ConflictException(employeeErrors.duplicateCode);
      if (result.outcome !== 'ok') throw new ConflictException(employeeErrors.status);
      return toEmployee(await this.requireEmployee(tx, result.result_id));
    });
  }

  private async write<T>(actor: AuthenticatedSession, id: bigint, mutate: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM ${this.db.table('employees')} WHERE id = ${id} FOR NO KEY UPDATE`;
        await requireTransactionSession(this.db, tx, actor, 'admin');
        return mutate(tx);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new ConflictException(employeeErrors.duplicateCode);
        if (error.code === 'P2025') throw new ConflictException(employeeErrors.changed);
      }
      throw error;
    }
  }

}
