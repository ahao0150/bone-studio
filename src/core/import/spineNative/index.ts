/**
 * 自研 Spine 解析内核入口（clean-room）。
 *
 * 与官方 `@esotericsoftware/spine-core` 的数据结构同构，可在不打包官方运行时的情况下
 * 完成 JSON 解析与结构转换；求值器在后续阶段补齐。
 */
export { parseSpineJson, type ParseResult } from './parse';
export { parseAttachment } from './attachments';
export { parseConstraints } from './constraints';
export { parseAnimations } from './timelines';
