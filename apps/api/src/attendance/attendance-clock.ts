import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

const jakarta = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', calendar: 'iso8601', numberingSystem: 'latn',
  year: 'numeric', month: '2-digit', day: '2-digit',
});

export function businessDay(now: Date) {
  const { year, month, day } = Object.fromEntries(jakarta.formatToParts(now).map(({ type, value }) => [type, value]));
  return year + '-' + month + '-' + day;
}

export function dateOnly(day: string) {
  return new Date(day + 'T00:00:00.000Z');
}

@Injectable()
export class AttendanceClock {
  async now(tx: Prisma.TransactionClient) {
    const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return row.now;
  }
}
