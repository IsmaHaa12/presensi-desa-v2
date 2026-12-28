import { createHash, randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { privateEvidence } from './private-reader.js';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException,
  PayloadTooLargeException, UnsupportedMediaTypeException, type OnModuleDestroy, type OnModuleInit,
} from '@nestjs/common';
import { attendanceErrors } from '@sipdes/contracts';
import type { Request } from 'express';
import sharp from 'sharp';
import { PrismaService } from '../database/prisma.service.js';

export const maxEvidenceBytes = 1_500_000;
const maxPixels = 1920 * 1440;
const objectName = /^attendance-[a-f0-9]{32}\.jpg$/;

export function sha256(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

function inside(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
}

async function readJpeg(request: Request): Promise<Buffer> {
  if (request.get('content-type') !== 'image/jpeg' || ![undefined, 'identity'].includes(request.get('content-encoding'))) {
    throw new UnsupportedMediaTypeException(attendanceErrors.image);
  }
  if (Number(request.get('content-length')) > maxEvidenceBytes) throw new PayloadTooLargeException(attendanceErrors.imageSize);
  const timeout = setTimeout(() => request.destroy(), 12_000).unref();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxEvidenceBytes) throw new PayloadTooLargeException(attendanceErrors.imageSize);
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timeout);
    request.resume();
  }
  return Buffer.concat(chunks);
}

async function normalizeJpeg(bytes: Buffer) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
    throw new BadRequestException(attendanceErrors.image);
  }
  try {
    const image = sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning' });
    const { format, width, height, pages } = await image.metadata();
    if (format !== 'jpeg' || (pages ?? 1) !== 1 || !width || !height || Math.min(width, height) < 120
        || Math.max(width, height) > 1920 || width * height > maxPixels) {
      throw new Error('Invalid image dimensions.');
    }
    const result = await image.autoOrient().resize(1280, 960, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 }).toBuffer();
    if (result.length > maxEvidenceBytes) throw new Error('Normalized image exceeds its limit.');
    return result;
  } catch {
    throw new BadRequestException(attendanceErrors.image);
  }
}

export type StagedEvidence = {
  key: string; rawDigest: string; digest: string; bytes: number;
  publish(): Promise<void>;
};

@Injectable()
export class EvidenceStorage implements OnModuleInit, OnModuleDestroy {
  private root?: Promise<string>;
  private rootIdentity?: string;
  private readers = 0;
  private pending = 0;
  private timer?: NodeJS.Timeout;
  private sweepCursor = '';
  private sweep?: Promise<void>;
  private readonly logger = new Logger(EvidenceStorage.name);

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.reconcile(), 15 * 60 * 1000).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.sweep;
  }

  async withUpload<T>(request: Request, work: (image: StagedEvidence) => Promise<T>) {
    if (this.pending >= 4) throw new HttpException(attendanceErrors.busy, HttpStatus.TOO_MANY_REQUESTS);
    this.pending++;
    try {
      const raw = await readJpeg(request);
      const normalized = await normalizeJpeg(raw);
      const root = await this.location();
      const stem = 'attendance-' + randomBytes(16).toString('hex');
      const key = stem + '.jpg';
      const digest = sha256(normalized);
      const binding = this.rootIdentity!;
      return await work({
        key, rawDigest: sha256(raw), digest, bytes: normalized.length,
        publish: async () => {
          await privateEvidence(root, [binding, 'publish', key, String(normalized.length), digest], 128, normalized);
        },
      });
    } finally {
      this.pending--;
    }
  }

  async read(key: string, length: number, digest: string) {
    if (!objectName.test(key) || !Number.isSafeInteger(length) || length < 1 || length > maxEvidenceBytes
        || !/^[a-f0-9]{64}$/.test(digest)) throw new NotFoundException(attendanceErrors.notFound);
    if (this.readers >= 4) throw new HttpException(attendanceErrors.busy, HttpStatus.TOO_MANY_REQUESTS);
    this.readers++;
    try {
      const root = await this.location();
      if (!this.rootIdentity) throw new Error();
      return await privateEvidence(root, [this.rootIdentity, key, String(length), digest], length);
    } catch {
      throw new NotFoundException(attendanceErrors.notFound);
    } finally {
      this.readers--;
    }
  }

  reconcile() {
    this.sweep ??= this.sweepBatch()
      .catch(() => this.logger.warn('Attendance evidence reconciliation will retry.'))
      .finally(() => { this.sweep = undefined; });
    return this.sweep;
  }

  private location() {
    this.root ??= this.openRoot().catch((error: unknown) => { this.root = undefined; throw error; });
    return this.root;
  }

  private async openRoot() {
    const project = await realpath(fileURLToPath(new URL('../../../../', import.meta.url)));
    const base = join(project, '.local');
    const path = resolve(process.env.ATTENDANCE_EVIDENCE_DIR ?? join(base, 'attendance-evidence'));
    if (!inside(base, path) || dirname(path) !== base) {
      throw new Error('Attendance evidence requires a private project data directory.');
    }
    this.rootIdentity = (await privateEvidence(path, ['init'], 128)).toString('ascii');
    return path;
  }

  private async sweepBatch() {
    const root = await this.location();
    const binding = this.rootIdentity!;
    const batch = await privateEvidence(root, [binding, 'scan', this.sweepCursor], 65536);
    const [cursor, candidates]: [string, [string, string][]] = JSON.parse(batch.toString('utf8'));
    const keys = candidates.map(([name]) => name).filter(name => objectName.test(name));
    const referenced = new Set((await this.db.attendanceEvidence.findMany({
      where: { objectKey: { in: keys } }, select: { objectKey: true },
    })).map(row => row.objectKey));
    const remove = candidates.filter(([name]) => !referenced.has(name));
    if (remove.length) await privateEvidence(root, [binding, 'remove'], 128, Buffer.from(JSON.stringify(remove)));
    this.sweepCursor = cursor;
  }
}
