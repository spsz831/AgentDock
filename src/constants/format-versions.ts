/**
 * 安装包元数据格式版本（包根目录 `package.json` 的 `formatVersion` 字段）。
 *
 * 兼容规则：
 * - 旧包没有 `package.json` 或没有 `formatVersion` → 视为 1，正常安装；
 * - `formatVersion` 大于本常量 → 明确报错 `PACKAGE_FORMAT_UNSUPPORTED`，不崩溃；
 * - 新增不破坏旧包读取能力的字段时，才提升此版本号。
 */
export const PACKAGE_FORMAT_VERSION = 1;

/**
 * `--json` 输出的 schema 版本（`schemaVersion` 字段）。
 * 1.0 起冻结：字段只增不删、语义不改；破坏性调整必须提升版本号。
 */
export const JSON_SCHEMA_VERSION = 1;
