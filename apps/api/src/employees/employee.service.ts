import { ConflictException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
  employeeErrors, type Employee, type EmployeeCreate, type EmployeeListQuery, type EmployeePage,
  type EmployeeProvision, type EmployeeStatusChange, type EmployeeUpdate,
} from '@sipdes/contracts';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { PasswordVerifier } from '../auth/password.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

const employeeSelection = {
  id: true, employeeCode: true, name: true, position: true, active: true, version: true, userId: true, updatedAt: true,
} satisfies Prisma.EmployeeSelect;
type EmployeeRow = Prisma.EmployeeGetPayload<{ select: typeof employeeSelection }>;
type EmployeeAction = 'employee.created' | 'employee.updated' | 'employee.activated'
  | 'employee.deactivated' | 'employee.account_provisioned';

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
    return this.write(actor, async (tx) => {
      // Keep generated status, timestamps and version outside the runtime's INSERT grant.
      const [record] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO ${this.db.table('employees')} (employee_code, name, position)
        VALUES (${input.employeeCode}, ${input.name}, ${input.position})
        ON CONFLICT (employee_code) DO NOTHING
        RETURNING id
      `;
      if (!record) throw new ConflictException(employeeErrors.duplicateCode);
      await this.audit(tx, actor, record.id, 'employee.created');
      return toEmployee(await this.requireEmployee(tx, record.id));
    });
  }

  async update(actor: AuthenticatedSession, id: bigint, { version, ...changes }: EmployeeUpdate) {
    return this.write(actor, async (tx) => {
      this.requireVersion(await this.requireEmployee(tx, id), version);
      const row = await tx.employee.update({ where: { id, version }, data: changes, select: employeeSelection });
      await this.audit(tx, actor, id, 'employee.updated', { fields: Object.keys(changes) });
      return toEmployee(row);
    });
  }

  async changeStatus(actor: AuthenticatedSession, id: bigint, { version, status }: EmployeeStatusChange) {
    return this.write(actor, async (tx) => {
      const current = await this.requireEmployee(tx, id);
      this.requireVersion(current, version);
      const active = status === 'active';
      if (current.active === active || (current.userId !== null && !await tx.user.findFirst({
        where: { id: current.userId, role: 'employee' }, select: { id: true },
      }))) {
        throw new ConflictException(employeeErrors.status);
      }
      const row = await tx.employee.update({ where: { id, version }, data: { active }, select: employeeSelection });
      await this.audit(tx, actor, id, active ? 'employee.activated' : 'employee.deactivated');
      return toEmployee(row);
    });
  }

  async provision(actor: AuthenticatedSession, id: bigint, input: EmployeeProvision) {
    this.requireProvisionable(await this.requireEmployee(this.db, id), input.version);
    const digest = await this.passwords.hash(input.password);
    return this.write(actor, async (tx) => {
      this.requireProvisionable(await this.requireEmployee(tx, id), input.version);
      const [result] = await tx.$queryRaw<{ status: string }[]>`
        SELECT ${this.db.table('provision_employee_account')}(
          ${id}, ${input.version}::integer, ${input.username}, ${digest}
        ) AS status
      `;
      if (result?.status === 'duplicate_username') throw new ConflictException(employeeErrors.duplicateUsername);
      if (result?.status !== 'provisioned') throw new ConflictException(employeeErrors.account);
      await this.audit(tx, actor, id, 'employee.account_provisioned');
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

  private async write<T>(actor: AuthenticatedSession, mutate: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await this.db.$transaction(async (tx) => {
        const [admin] = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT id FROM ${this.db.table('users')} WHERE id = ${actor.userId}
            AND active AND role::text = 'admin' FOR NO KEY UPDATE
        `;
        if (!admin) throw new UnauthorizedException('Authentication required.');
        const [session] = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT s.id FROM ${this.db.table('auth_sessions')} AS s
          WHERE s.id = ${actor.sessionId} AND s.user_id = ${actor.userId} AND s.revoked_at IS NULL
            AND s.mfa_verified_at IS NOT NULL AND s.idle_expires_at > statement_timestamp()
            AND s.absolute_expires_at > statement_timestamp() AND EXISTS (
              SELECT 1 FROM ${this.db.table('admin_mfa')} AS factor
              WHERE factor.user_id = s.user_id AND factor.encrypted_secret IS NOT NULL
            )
          FOR NO KEY UPDATE
        `;
        if (!session) throw new UnauthorizedException('Authentication required.');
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

  private audit(tx: Prisma.TransactionClient, actor: AuthenticatedSession, id: bigint, action: EmployeeAction,
    metadata?: { fields: string[] }) {
    return tx.auditEvent.create({
      data: { actorUserId: actor.userId, action, targetType: 'employee', targetId: id.toString(), metadata },
      select: { id: true },
    });
  }
}
