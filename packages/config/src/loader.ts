/**
 * 配置加载器
 *
 * 优先级（从高到低）：
 * 1. CHATLAB_* 环境变量
 * 2. 配置根目录的 config.toml（或 config.json）；默认 ~/.chatlab
 * 3. Zod schema 默认值
 *
 * 配置根目录在每次调用时解析：ChatHelper 桌面的启动引导会设置内部根目录，
 * 不能把根目录固定为模块加载时的值，否则静态导入顺序会先读到原版目录。
 */

import * as fs from 'fs'
import * as path from 'path'
import { parse as parseToml } from 'smol-toml'
import { configSchema, type ChatLabConfig } from './schema'
import { getConfigDir } from './root'

export { getConfigDir }

function getConfigFilePaths(): { dir: string; toml: string; json: string } {
  const dir = getConfigDir()
  return { dir, toml: path.join(dir, 'config.toml'), json: path.join(dir, 'config.json') }
}

/**
 * 加载完整配置
 */
export function loadConfig(overrides?: Partial<ChatLabConfig>): ChatLabConfig {
  const fileConfig = loadConfigFile()
  const envConfig = loadEnvConfig()

  const merged = deepMerge(deepMerge(fileConfig, envConfig), overrides ?? {})
  return configSchema.parse(merged)
}

/**
 * 获取配置文件路径（返回实际存在的路径或默认 TOML 路径）
 */
export function getConfigPath(): string {
  const { toml, json } = getConfigFilePaths()
  if (fs.existsSync(toml)) return toml
  if (fs.existsSync(json)) return json
  return toml
}

/**
 * 从文件加载配置
 */
function loadConfigFile(): Record<string, unknown> {
  const { toml, json } = getConfigFilePaths()
  if (fs.existsSync(toml)) {
    try {
      const content = fs.readFileSync(toml, 'utf-8')
      return parseToml(content) as Record<string, unknown>
    } catch (err) {
      console.warn(`[Config] Failed to parse ${toml}:`, err)
    }
  }

  if (fs.existsSync(json)) {
    try {
      const content = fs.readFileSync(json, 'utf-8')
      return JSON.parse(content) as Record<string, unknown>
    } catch (err) {
      console.warn(`[Config] Failed to parse ${json}:`, err)
    }
  }

  return {}
}

/**
 * 从 CHATLAB_* 环境变量加载配置
 *
 * 映射规则：
 * - CHATLAB_DATA_DIR       -> data.user_data_dir
 * - CHATLAB_API_PORT       -> api.port
 * - CHATLAB_API_HOST       -> api.host
 * - CHATLAB_LLM_PROVIDER   -> llm.provider
 * - CHATLAB_LLM_MODEL      -> llm.model
 * - CHATLAB_LLM_BASE_URL   -> llm.base_url
 * - CHATLAB_LOCALE_LANG    -> locale.lang
 * - CHATLAB_CLI_ALLOW_RAW  -> cli.allow_raw ('1'/'true' enables)
 */
function loadEnvConfig(): Record<string, unknown> {
  const result: Record<string, Record<string, unknown>> = {}

  const envMap: Array<{ env: string; section: string; key: string; transform?: (v: string) => unknown }> = [
    { env: 'CHATLAB_DATA_DIR', section: 'data', key: 'user_data_dir' },
    { env: 'CHATLAB_API_PORT', section: 'api', key: 'port', transform: (v) => parseInt(v, 10) },
    { env: 'CHATLAB_API_HOST', section: 'api', key: 'host' },
    { env: 'CHATLAB_LLM_PROVIDER', section: 'llm', key: 'provider' },
    { env: 'CHATLAB_LLM_MODEL', section: 'llm', key: 'model' },
    { env: 'CHATLAB_LLM_BASE_URL', section: 'llm', key: 'base_url' },
    { env: 'CHATLAB_LOCALE_LANG', section: 'locale', key: 'lang' },
    { env: 'CHATLAB_CLI_ALLOW_RAW', section: 'cli', key: 'allow_raw', transform: (v) => v === '1' || v === 'true' },
  ]

  for (const { env, section, key, transform } of envMap) {
    const value = process.env[env]
    if (value !== undefined && value !== '') {
      if (!result[section]) result[section] = {}
      result[section][key] = transform ? transform(value) : value
    }
  }

  return result
}

/**
 * 写入 config.toml 的某个字段
 *
 * 如果文件不存在则创建，如果已存在则保留其他内容，只更新指定字段。
 * 采用简单的 TOML 序列化：仅支持一级 section + 字符串/数字值。
 */
export function writeConfigField(section: string, key: string, value: string | number | boolean): void {
  const { dir, toml, json } = getConfigFilePaths()
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  let existing: Record<string, Record<string, unknown>> = {}
  if (fs.existsSync(toml)) {
    try {
      const content = fs.readFileSync(toml, 'utf-8')
      existing = parseToml(content) as Record<string, Record<string, unknown>>
    } catch {
      // 解析失败时从空开始，旧文件会被覆盖
    }
  } else if (fs.existsSync(json)) {
    try {
      const content = fs.readFileSync(json, 'utf-8')
      existing = JSON.parse(content) as Record<string, Record<string, unknown>>
    } catch {
      // Match loadConfigFile: unreadable legacy JSON does not seed TOML writes.
    }
  }

  if (!existing[section] || typeof existing[section] !== 'object') {
    existing[section] = {}
  }
  if (section === 'ui' && key === 'default_session_tab') {
    if (value === 'memory') {
      existing.ui.default_session_tab = 'overview'
      existing.ui.default_session_tab_override = 'memory'
    } else {
      existing.ui.default_session_tab = value
      delete existing.ui.default_session_tab_override
    }
  } else {
    existing[section][key] = value
  }

  const lines: string[] = []
  for (const [sec, entries] of Object.entries(existing)) {
    if (typeof entries !== 'object' || entries === null) continue
    lines.push(`[${sec}]`)
    for (const [k, v] of Object.entries(entries as Record<string, unknown>)) {
      if (typeof v === 'string') {
        lines.push(`${k} = ${JSON.stringify(v)}`)
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        lines.push(`${k} = ${v}`)
      }
    }
    lines.push('')
  }

  fs.writeFileSync(toml, lines.join('\n'), 'utf-8')
}

function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const result = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = { ...(result[key] as object), ...(value as object) }
    } else if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}
