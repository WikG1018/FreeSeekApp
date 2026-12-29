import { isChinese } from '../i18n/locales.js'
import type { ProviderProtocol } from './providers.js'
import type { Locale } from './settings.js'

type AccessId = 'api' | 'tokenPlan' | 'codingPlan' | 'go'
export type ProviderAccess = {
  id: AccessId
  connectionName?: string
  connectionNameEn?: string
  url: string
  modelListUrl?: string
  protocol: ProviderProtocol
  docs: string
  streamUsage?: boolean
  completionTokens?: boolean
  fixedEndpoint?: boolean
  models?: readonly string[]
}
export type ProviderPreset = {
  id: string
  name: string
  nameEn?: string
  region: 'domestic' | 'international'
  access: ProviderAccess[]
}

const api = (url: string, docs: string, protocol: ProviderProtocol = 'openai'): ProviderAccess => ({
  id: 'api',
  url,
  docs,
  protocol,
})
const plan = (url: string, docs: string): ProviderAccess => ({ ...api(url, docs), id: 'tokenPlan' })
const mimoDocs = 'https://mimo.mi.com/docs/tokenplan/integration'
export const MIMO_API_BASE_URL = 'https://api.xiaomimimo.com/v1'
export const MIMO_TOKEN_PLAN_BASE_URL = 'https://token-plan-cn.xiaomimimo.com/v1'
const miniMaxApi = 'https://api.minimax.cn/v1'
const openCodeOrigin = 'https://opencode.ai'
export const OPEN_CODE_GO_PATH = '/inference/go'
export const isOpenCodeGoUrl = (url: URL) =>
  url.origin === openCodeOrigin && /^\/(?:zen|inference)\/go(?:\/|$)/.test(url.pathname)
export const isMiMoHost = (host: string) => /^(?:api|token-plan-[\w-]+)\.xiaomimimo\.com$/.test(host)
export const MIMO_V26_CONTEXT_WINDOW = 1_000_000
export const MIMO_V26_OUTPUT_LIMIT = 131_072
export const isOfficialMiMoV26 = (address: string, model: string): boolean => {
  if (!/^mimo-v2\.6-(?:flash|pro(?:-ultraspeed)?)$/i.test(model)) {
    return false
  }
  try {
    return isMiMoHost(new URL(address).hostname)
  } catch {
    return false
  }
}

const zhipuOrigin = 'https://open.bigmodel.cn'
const glmApiPath = '/api/paas/v4'
const glmCodingPath = '/api/coding/paas/v4'
export const GLM_53_CONTEXT_WINDOW = 1_000_000
export const GLM_53_OUTPUT_LIMIT = 131_072

export const isOfficialGlm53 = (address: string, model: string, protocol: ProviderProtocol): boolean => {
  if (model !== 'glm-5.3' && model !== 'glm-5.3-flash' && model !== 'glm-5.3-flashx') {
    return false
  }
  try {
    const url = new URL(address)
    if ((url.origin !== zhipuOrigin && url.origin !== 'https://api.z.ai') ||
      url.username || url.password || url.hash) {
      return false
    }
    const path = url.pathname.replace(/\/+$/, '')
    if (protocol === 'openai') {
      const base = path.replace(/\/chat\/completions$/, '')
      // The FlashX model page lists the direct API. Coding Plan lists GLM-5.3 and Flash.
      return base === glmApiPath || (base === glmCodingPath && model !== 'glm-5.3-flashx')
    }
    if (protocol === 'responses') {
      return model === 'glm-5.3' && (path === '/api/v1' || path === '/api/v1/responses')
    }
    return protocol === 'anthropic' && model !== 'glm-5.3-flashx' &&
      (path === '/api/anthropic/v1' || path === '/api/anthropic/v1/messages')
  } catch {
    return false
  }
}

export const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    region: 'domestic',
    access: [
      {
        ...api('https://api.deepseek.com', 'https://platform.deepseek.com/api_keys'),
        fixedEndpoint: true,
        models: DEEPSEEK_MODELS,
        streamUsage: true,
      },
    ],
  },
  {
    id: 'xiaomimimo',
    name: '小米 MiMo',
    nameEn: 'Xiaomi MiMo',
    region: 'domestic',
    access: [
      api(MIMO_API_BASE_URL, mimoDocs),
      plan(MIMO_TOKEN_PLAN_BASE_URL, mimoDocs),
    ],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    nameEn: 'Zhipu GLM',
    region: 'domestic',
    access: [
      api(
        zhipuOrigin + glmApiPath,
        'https://docs.bigmodel.cn/cn/guide/models/text/glm-5'
      ),
      {
        ...api(
          zhipuOrigin + glmCodingPath,
          'https://docs.bigmodel.cn/cn/coding-plan/tool/others'
        ),
        id: 'codingPlan',
        connectionName: '智谱 GLM · Coding Plan',
        connectionNameEn: 'Zhipu GLM · Coding Plan',
      },
    ],
  },
  {
    id: 'kimi',
    name: 'Kimi',
    region: 'domestic',
    access: [api('https://api.moonshot.cn/v1', 'https://platform.kimi.com/docs/api/list-models')],
  },
  {
    id: 'volcengine',
    name: '火山方舟',
    nameEn: 'Volcengine Ark',
    region: 'domestic',
    access: [
      api(
        'https://ark.cn-beijing.volces.com/api/v3',
        'https://docs.volcengine.com/docs/ark/base-url-and-authentication?lang=zh'
      ),
    ],
  },
  {
    id: 'qwen',
    name: '阿里云百炼',
    nameEn: 'Alibaba Cloud Model Studio',
    region: 'domestic',
    access: [
      api(
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
        'https://help.aliyun.com/zh/model-studio/base-url'
      ),
    ],
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    region: 'domestic',
    access: [
      {
        ...api(miniMaxApi, 'https://platform.minimax.cn/docs/api-reference/text-openai-api'),
        streamUsage: true,
        completionTokens: true,
      },
      {
        ...plan(miniMaxApi, 'https://platform.minimaxi.com/subscribe/token-plan'),
        streamUsage: true,
        completionTokens: true,
      },
    ],
  },
  {
    id: 'siliconcloud',
    name: '硅基流动',
    nameEn: 'SiliconFlow',
    region: 'domestic',
    access: [
      api(
        'https://api.siliconflow.cn/v1',
        'https://docs.siliconflow.cn/docs/api/chat-completions-post'
      ),
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    region: 'international',
    access: [
      api(
        'https://generativelanguage.googleapis.com/v1beta',
        'https://ai.google.dev/gemini-api/docs/api-key',
        'gemini'
      ),
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    region: 'international',
    access: [
      {
        ...api('https://api.openai.com/v1', 'https://platform.openai.com/docs/api-reference/chat'),
        streamUsage: true,
        completionTokens: true,
      },
    ],
  },
  {
    id: 'claude',
    name: 'Anthropic',
    region: 'international',
    access: [
      api(
        'https://api.anthropic.com/v1',
        'https://platform.claude.com/docs/en/api/overview',
        'anthropic'
      ),
    ],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    region: 'international',
    access: [
      {
        ...api(
          openCodeOrigin + '/inference/openai/v1',
          openCodeOrigin + '/docs/console/api/inference'
        ),
        connectionName: 'OpenCode Zen',
        modelListUrl: openCodeOrigin + '/inference/v1/models',
        streamUsage: true,
      },
      {
        ...api(
          openCodeOrigin + OPEN_CODE_GO_PATH + '/openai/v1',
          openCodeOrigin + '/docs/console/go/'
        ),
        id: 'go',
        connectionName: 'OpenCode Go',
        streamUsage: true,
      },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    region: 'international',
    access: [
      {
        ...api('https://openrouter.ai/api/v1', 'https://openrouter.ai/docs/quickstart'),
        streamUsage: true,
      },
    ],
  },
]

export const presetName = (preset: ProviderPreset, locale: Locale): string =>
  !isChinese(locale) ? (preset.nameEn ?? preset.name) : preset.name

export const presetConnectionName = (
  preset: ProviderPreset,
  access: ProviderAccess,
  locale: Locale
): string =>
  (!isChinese(locale) ? access.connectionNameEn : undefined) ??
  access.connectionName ??
  presetName(preset, locale) +
    (preset.access.length > 1 && access.id === 'tokenPlan' ? ' · Token Plan' : '')

export const providerPreset = (id?: string) =>
  PROVIDER_PRESETS.find((preset) => preset.id === (id === 'opencode-go' ? 'opencode' : id))
export const providerAccess = (id?: string, access?: string) =>
  providerPreset(id)?.access.find(
    (item) => item.id === (id === 'opencode-go' && access === 'tokenPlan' ? 'go' : access)
  )
