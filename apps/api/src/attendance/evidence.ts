import { createHash, randomBytes } from 'node:crypto';
import type { Dir } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, unlink } from 'node:fs/promises';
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
const orphanGraceMs = 60 * 60 * 1000;
const objectName = /^attendance-[a-f0-9]{32}\.jpg$/;
const stagedName = /^attendance-[a-f0-9]{32}\.part$/;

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
  private directory?: Dir;
  private sweep?: Promise<void>;
  private readonly logger = new Logger(EvidenceStorage.name);

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.reconcile(), 15 * 60 * 1000).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.sweep;
    await this.directory?.close();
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
      const staged = join(root, stem + '.part');
      const handle = await open(staged, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(normalized);
          await handle.sync();
        } finally {
          await handle.close();
        }
        return await work({
          key, rawDigest: sha256(raw), digest: sha256(normalized), bytes: normalized.length,
          publish: () => link(staged, join(root, key)),
        });
      } finally {
        await unlink(staged).catch(() => undefined);
      }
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
    await mkdir(base, { recursive: true, mode: 0o700 });
    if (await realpath(base) !== base) throw new Error('Private data directory must not be linked.');
    this.rootIdentity = (await privateEvidence(path, ['init'], 128)).toString('ascii');
    return path;
  }

  private async sweepBatch() {
    const root = await this.location();
    this.directory ??= await opendir(root);
    const cutoff = Date.now() - orphanGraceMs;
    for (let count = 0; count < 200; count++) {
      const entry = await this.directory.read();
      if (!entry) {
        await this.directory.close();
        this.directory = undefined;
        break;
      }
      if (!entry.isFile() || (!objectName.test(entry.name) && !stagedName.test(entry.name))) continue;
      const path = join(root, entry.name);
      const info = await lstat(path).catch(() => undefined);
      if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
      if (objectName.test(entry.name) && await this.db.attendanceEvidence.findUnique({
        where: { objectKey: entry.name }, select: { id: true },
      })) continue;
      await unlink(path).catch(() => undefined);
    }
  }
}
