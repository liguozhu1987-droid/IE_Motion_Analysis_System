/**
 * 单文件可执行程序打包管线（Node SEA + esbuild）。
 *
 *   node scripts/package-sea.mjs
 *   $env:IE_PACKAGE_BUILD_TAG='YYYYMMDD-HHmm'; node scripts/package-sea.mjs
 *
 * 产物：build/sea/IE-Platform.exe（自包含 Node 运行时 + 全站 bundle，
 *       目标机器无需 Node/npm/源码，双击即跑）。
 *
 * 前置：已执行 npx tsc -p tsconfig.json（dist/ 就绪）且 web/dist 已构建
 *      （前端由 exe 在运行期托管，不内嵌，见 src/core/web-assets.ts）。
 *
 * 原理：
 *  ① esbuild 把 dist/src/cli.js 及全部纯 JS 依赖打成单 CJS bundle
 *     （keepNames：NestJS/TypeORM 元数据依赖类名，禁改名）；
 *  ② node --experimental-sea-config 生成 sea-prep.blob；
 *  ③ 复制当前 node.exe 为 IE-Platform.exe，postject 把 blob 注入
 *     NODE_SEA_BLOB 哨兵段并翻闸 FUSE。
 *
 * 已知边界：
 *  - 原生 .node 模块无法内联（SEA 只能读 PE 内 blob，不能 dlopen 其中文件）。
 *    本生产链路（mssql/tedious/bcryptjs/prom-client…）全为纯 JS，不涉及；
 *    ffmpeg-static 标记 external——其 require 在 videos.service.ts 有
 *    try/catch 兜底，运行期缺失即跳过，转码改由随包 bin/ffmpeg.exe 提供。
 *  - 产出 exe 未做代码签名：目标机首次运行可能有 SmartScreen 提示，
 *    需管理员放行（或改用自有证书签名，见交付文档）。
 */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const postject = require('postject');
const ffmpegStaticPath = require('ffmpeg-static');

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(apiRoot, '..', '..');
const standardFormatDir = path.join(projectRoot, 'standard_format');
const requiredStandardTemplates = [
  '增值非增值分析表.xlsx',
  '动作分析表(LCA).xlsx',
  'BOL Template v01 20201015.xlsx',
];
const workDir = path.join(apiRoot, 'build', 'sea');
const bundleFile = path.join(workDir, 'ie-platform.bundle.cjs');
const blobFile = path.join(workDir, 'sea-prep.blob');
const exeName = 'IE-Platform.exe';
const exeFile = path.join(workDir, exeName);
const packageBuildTag = process.env.IE_PACKAGE_BUILD_TAG?.trim();
if (packageBuildTag && !/^\d{8}(?:-\d{4})?$/.test(packageBuildTag)) fail('IE_PACKAGE_BUILD_TAG 必须为 YYYYMMDD 或 YYYYMMDD-HHmm');
const releaseName = `IE-Platform-v1.0.2${packageBuildTag ? `-${packageBuildTag}` : ''}`;
const releaseDir = path.join(projectRoot, 'deliverables', releaseName);
const zipFile = `${releaseDir}.zip`;

function fail(msg) {
  console.error(`[package-sea] ${msg}`);
  process.exit(1);
}

if (process.platform !== 'win32') fail('本打包脚本面向 Windows Server 部署，仅支持 win32');
if (process.arch !== 'x64') fail(`仅支持 x64，当前 ${process.arch}`);
if (!fs.existsSync(path.join(apiRoot, 'dist', 'src', 'cli.js'))) fail('缺少 dist/src/cli.js，请先执行 npx tsc -p tsconfig.json');
if (typeof ffmpegStaticPath !== 'string' || !fs.existsSync(ffmpegStaticPath)) fail('缺少 ffmpeg-static Windows 可执行文件');
const missingTemplates = requiredStandardTemplates.filter((name) => !fs.existsSync(path.join(standardFormatDir, name)));
if (missingTemplates.length > 0) fail(`standard_format 模板缺失：${missingTemplates.join(', ')}`);
if (fs.existsSync(releaseDir)) fail(`发布目录已存在：${releaseDir}；请归档旧包或提升版本号后再构建`);
if (fs.existsSync(zipFile)) fail(`发布 ZIP 已存在：${zipFile}；请归档旧包或提升版本号后再构建`);

let ffmpegVersion;
try {
  const versionOutput = execFileSync(ffmpegStaticPath, ['-hide_banner', '-version'], { encoding: 'utf8' });
  ffmpegVersion = versionOutput.split(/\r?\n/, 1)[0].trim();
  execFileSync(ffmpegStaticPath, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=0.1',
    '-frames:v', '1', '-threads', '1', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-f', 'null', 'NUL',
  ], { stdio: 'ignore', timeout: 15000 });
} catch (e) {
  fail(`ffmpeg-static 未通过 libx264 冒烟测试：${e.message}`);
}
const ffmpegHash = createHash('sha256').update(fs.readFileSync(ffmpegStaticPath)).digest('hex').toUpperCase();
console.log(`[package-sea] FFmpeg：${ffmpegVersion}（libx264 smoke PASS，SHA-256 ${ffmpegHash}）`);

// 0) 清理工作目录（幂等重打）
fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });

// 1) esbuild：整站单 bundle
console.log('[package-sea] 1/4 esbuild 打包单 bundle …');
await build({
  entryPoints: [path.join(apiRoot, 'dist', 'src', 'cli.js')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: bundleFile,
  keepNames: true,
  // ffmpeg-static：videos.service.ts 有 try/catch 兜底，缺失即跳过（转码改由随包 bin/ffmpeg.exe 提供）；
  // @xenova/transformers：浪费向量后端按需加载，缺失时由服务回退到关键词召回；
  // @nestjs 三个可选适配器：@nestjs/core 经 optionalRequire/loadPackage 惰性加载且 try/catch 兜底，
  // 本项目纯 HTTP 服务不启用 websockets/microservices，外置后运行期 require 失败即静默回落。
  // @aws-sdk/client-s3：unzipper 0.12.x 的 s3_v3 惰性路径专用（函数内 require），ExcelJS 只走 Parse；
  // 不安装该 SDK，外置后运行期不进入 S3 分支。
  external: [
    'ffmpeg-static',
    '@xenova/transformers',
    '@aws-sdk/client-s3',
    '@nestjs/websockets/socket-module',
    '@nestjs/microservices/microservices-module',
    '@nestjs/microservices',
  ],
  logLevel: 'warning',
  logLimit: 50,
}).catch((e) => fail(`esbuild 失败：${e.message}`));
if (!fs.existsSync(bundleFile)) fail('esbuild 未产出 bundle');

// 2) SEA 配置 + blob
console.log('[package-sea] 2/4 生成 SEA blob …');
const seaConfigPath = path.join(workDir, 'sea-config.json');
fs.writeFileSync(seaConfigPath, JSON.stringify({
  main: bundleFile,
  output: blobFile,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: true,
}, null, 2));
execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' });
if (!fs.existsSync(blobFile)) fail('node 未产出 sea-prep.blob');

// 3) node.exe 副本 + postject 注入
console.log('[package-sea] 3/4 注入 SEA blob 到 node 副本 …');
fs.copyFileSync(process.execPath, exeFile);
await postject.inject(exeFile, 'NODE_SEA_BLOB', fs.readFileSync(blobFile), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
});

// 4) 自检：产物能跑 version 子命令（不碰数据库/网络，最轻量验证）
console.log('[package-sea] 4/4 自检 …');
const out = execFileSync(exeFile, ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (!String(out).trim().startsWith('IE-Platform 1.0.2 ')) fail(`自检异常输出：${out}`);
const sizeMb = (fs.statSync(exeFile).size / 1024 / 1024).toFixed(1);
console.log(`[package-sea] 完成：${exeFile}（${sizeMb} MB）`);
console.log(`[package-sea] 自检输出：${String(out).trim()}`);

// 5) 组装发布包（deliverables/IE-Platform-v1.0.2/）
console.log('[package-sea] 5/5 组装发布包 …');
fs.mkdirSync(releaseDir, { recursive: true });
const apiReleaseDir = path.join(releaseDir, 'app', 'api');
const cpTree = (src, dest) => fs.cpSync(src, dest, { recursive: true });
const cpFile = (src, dest) => {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
};

cpFile(exeFile, path.join(apiReleaseDir, exeName));                                 // 主程序
cpFile(ffmpegStaticPath, path.join(apiReleaseDir, 'bin', 'ffmpeg.exe'));
cpTree(path.join(apiRoot, '..', 'config', 'rules'), path.join(releaseDir, 'app', 'config', 'rules'));
cpFile(path.join(apiRoot, '..', 'config', 'benefit_params.json'), path.join(releaseDir, 'app', 'config', 'benefit_params.json'));
cpTree(standardFormatDir, path.join(releaseDir, 'standard_format'));
cpTree(path.join(apiRoot, '..', 'web', 'dist'), path.join(apiReleaseDir, 'web', 'dist')); // 前端（exe 托管）
for (const d of ['storage/videos', 'logs']) {
  fs.mkdirSync(path.join(apiReleaseDir, d), { recursive: true });
  fs.writeFileSync(path.join(apiReleaseDir, d, '.gitkeep'), '');
}
cpFile(path.join(apiRoot, '.env.example'), path.join(apiReleaseDir, '.env.example'));
cpFile(path.join(apiRoot, 'configure-server.ps1'), path.join(apiReleaseDir, 'configure-server.ps1'));
for (const f of ['start.bat', 'stop.bat', 'install-service.bat', 'uninstall-service.bat']) {
  cpFile(path.join(apiRoot, 'packaging', f), path.join(apiReleaseDir, f));
}
for (const f of ['2026-11-06-auth-sso.sql', '2026-11-06-video-retention.sql']) {
  cpFile(path.join(projectRoot, 'deploy', 'sql', 'manual', f), path.join(releaseDir, 'deploy', 'sql', 'manual', f));
}
cpFile(path.join(apiRoot, 'packaging', '部署与使用说明.md'), path.join(releaseDir, '部署与使用说明.md'));
const sourceCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();
const sourceWorktree = execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }).trim()
  ? 'modified'
  : 'clean';
const standardFormatFileCount = fs.readdirSync(path.join(releaseDir, 'standard_format'))
  .filter((name) => fs.statSync(path.join(releaseDir, 'standard_format', name)).isFile()).length;
fs.writeFileSync(path.join(releaseDir, 'RELEASE-MANIFEST.txt'),
  `version=${releaseName}\nsource_commit=${sourceCommit}\nsource_worktree=${sourceWorktree}\nnode_runtime=${process.version}\nplatform=${process.platform}-${process.arch}\nffmpeg_version=${ffmpegVersion}\nffmpeg_sha256=${ffmpegHash}\nstandard_format_file_count=${standardFormatFileCount}\n`,
  'utf8');

const pkgSizeMb = (fs.statSync(path.join(apiReleaseDir, exeName)).size
  + fs.statSync(path.join(apiReleaseDir, 'bin', 'ffmpeg.exe')).size
  + dirSize(path.join(apiReleaseDir, 'web', 'dist'))
  + dirSize(path.join(releaseDir, 'standard_format'))) / 1024 / 1024;
function dirSize(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return total;
}
console.log(`[package-sea] 发布包就绪：${releaseDir}（约 ${pkgSizeMb.toFixed(0)} MB）`);

console.log('[package-sea] 6/6 压缩发布 ZIP …');
const psSourcePath = `${releaseDir}${path.sep}*`.replaceAll("'", "''");
const psZipPath = zipFile.replaceAll("'", "''");
execFileSync('powershell.exe', [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-Command',
  `Compress-Archive -Path '${psSourcePath}' -DestinationPath '${psZipPath}' -CompressionLevel Optimal`,
], { stdio: 'inherit' });
if (!fs.existsSync(zipFile)) fail('未产出发布 ZIP');
const zipHash = createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex').toUpperCase();
const zipSizeMb = (fs.statSync(zipFile).size / 1024 / 1024).toFixed(1);
console.log(`[package-sea] ZIP 就绪：${zipFile}（${zipSizeMb} MB）`);
console.log(`[package-sea] SHA-256：${zipHash}`);
