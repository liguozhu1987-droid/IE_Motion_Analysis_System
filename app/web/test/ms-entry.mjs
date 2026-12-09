// 动作标准离线回归共享入口：仅转发被测纯函数（esbuild 打包成 CJS）
export {
  parseCustomActionDesc, parseDescToFields, parseFormat, buildPreview, motionFormatHint,
  CUSTOM_ACTION_FORMAT,
  reachOptionsFor, BODY_REACH, EYE_REACH, REACH_LEGACY,
} from '../src/motionStandard.ts';