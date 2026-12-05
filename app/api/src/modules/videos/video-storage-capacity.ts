import { HttpException, Logger, ServiceUnavailableException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { CapacityConfig } from './derivative-capacity';

const log = new Logger('VideoCapacity');

export interface SourceVideoFile {
  name: string;
  size: number;
}

export function readSourceVideoFiles(directory: string): SourceVideoFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    throw new ServiceUnavailableException('无法读取源视频存储目录，已拒绝上传');
  }

  const files: SourceVideoFile[] = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.mp4')) continue;
    try {
      const stat = fs.statSync(path.join(directory, name));
      if (stat.isFile()) files.push({ name, size: stat.size });
    } catch {
      throw new ServiceUnavailableException('无法准确统计源视频占用，已拒绝上传');
    }
  }
  return files;
}

export function readAvailableBytes(directory: string): number {
  try {
    const stat = fs.statfsSync(directory);
    return stat.bavail * stat.bsize;
  } catch {
    throw new ServiceUnavailableException('无法读取应用磁盘剩余空间，已拒绝上传以保护系统');
  }
}

export function assertSourceCapacity(
  usedBytes: number,
  incomingBytes: number,
  capacity: CapacityConfig,
): void {
  if (capacity.sourceMaxGb == null) {
    throw new ServiceUnavailableException('VIDEO_SOURCE_MAX_GB 配置无效，已拒绝视频上传');
  }
  const limitBytes = capacity.sourceMaxGb * 1024 ** 3;
  if (usedBytes + incomingBytes > limitBytes) {
    log.warn(`源视频容量触顶：当前 ${(usedBytes / 1024 ** 3).toFixed(3)}GB，新增 ${(incomingBytes / 1024 ** 3).toFixed(3)}GB，上限 ${capacity.sourceMaxGb}GB；拒绝上传`);
    throw new HttpException(
      `源视频总量将超过 ${capacity.sourceMaxGb}GB 上限；请先通过视频库清理或扩容后重试`,
      507,
    );
  }
}

export function assertDiskReserve(
  availableBytes: number,
  additionalBytes: number,
  capacity: CapacityConfig,
): void {
  if (capacity.minFreeGb == null) {
    throw new ServiceUnavailableException('VIDEO_MIN_FREE_GB 配置无效，已拒绝视频上传');
  }
  const requiredBytes = capacity.minFreeGb * 1024 ** 3 + additionalBytes;
  if (availableBytes < requiredBytes) {
    log.warn(`应用磁盘余量不足：当前 ${(availableBytes / 1024 ** 3).toFixed(3)}GB，最低保留 ${capacity.minFreeGb}GB，预计新增 ${(additionalBytes / 1024 ** 3).toFixed(3)}GB；拒绝上传`);
    throw new HttpException(
      `应用磁盘可用空间不足；上传后至少须保留 ${capacity.minFreeGb}GB 空闲空间`,
      507,
    );
  }
}
