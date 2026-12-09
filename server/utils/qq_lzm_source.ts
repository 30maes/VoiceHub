const upgradeTxAudioUrl = (url: string) =>
  url.startsWith('http://') ? url.replace('http://', 'https://') : url

/**
 * QQ 音乐聚合音源：复用 music.lzmhhh.com（明明音乐）的取链能力。
 *
 * 背景：VoiceHub 现有的 vkeys / 玉宁熙等第三方源对需要付费或绿钻的歌曲只返回
 * RS02 试听片段（约 1MB），下载链路按「必须完整版」判定后直接跳过，导致 QQ
 * 音乐下载全部失败。明明音乐的 `/api/music/url` 对同一首歌可返回 M800 完整
 * 320k 直链，因此这里把它接成 VoiceHub 内置聚合源之一。
 *
 * 接口说明（实测）：
 *   GET  /api/music-pass        -> { success, ticket, expiresAt }，并下发 mm_pass Cookie
 *   POST /api/music/url         -> { code: 1, data: "https://...M800....mp3?vkey=..." }
 *        表单：id=<songmid>&type=qq[&sign=<sign>]
 *
 * 可通过环境变量覆盖 / 关闭：
 *   VOICEHUB_QQ_LZM_BASE      默认 https://music.lzmhhh.com/api/music
 *   VOICEHUB_QQ_LZM_DISABLED  置为 1 时不启用该音源
 */

const DEFAULT_LZM_BASE = 'https://music.lzmhhh.com/api/music'
const LZM_REQUEST_TIMEOUT_MS = 12000
// 票据到期前提前刷新，避免边界时刻偶发 401
const PASS_REFRESH_MARGIN_MS = 5 * 60 * 1000
const PASS_FALLBACK_TTL_MS = 60 * 60 * 1000

type LzmPass = {
  cookie: string
  ticket: string
  expiresAt: number
}

let cachedPass: LzmPass | null = null
let passPromise: Promise<LzmPass> | null = null

const getBase = () => (process.env.VOICEHUB_QQ_LZM_BASE || DEFAULT_LZM_BASE).replace(/\/+$/, '')

// 默认域名对境外（Vercel 机房）不可达：未配置国内中转时直接跳过，
// 否则每次取链都会空耗 12s 超时后才回退。配置 VOICEHUB_QQ_LZM_BASE 后才启用。
export const isLzmQqSourceEnabled = () => {
  if (process.env.VOICEHUB_QQ_LZM_DISABLED === '1') return false
  return Boolean(process.env.VOICEHUB_QQ_LZM_BASE) || process.env.VOICEHUB_QQ_LZM_FORCE === '1'
}

/** 从响应头中取出 mm_pass Cookie（undici 与部分运行时对 set-cookie 的暴露方式不同） */
const extractPassCookie = (headers: Headers): string => {
  const raw =
    typeof (headers as any).getSetCookie === 'function'
      ? (headers as any).getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : []
  for (const line of raw as string[]) {
    const match = /(?:^|,\s*)mm_pass=([^;]+)/.exec(String(line))
    if (match) return `mm_pass=${match[1]}`
  }
  return ''
}

const requestPass = async (): Promise<LzmPass> => {
  const response = await fetch(`${getBase()}-pass`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(LZM_REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`QQ 聚合源通行票据接口返回 ${response.status}`)
  const body: any = await response.json().catch(() => null)
  const cookie = extractPassCookie(response.headers)
  if (!body?.success || !cookie) throw new Error('QQ 聚合源通行票据获取失败')
  return {
    cookie,
    ticket: String(body.ticket || ''),
    expiresAt: Number(body.expiresAt) || Date.now() + PASS_FALLBACK_TTL_MS
  }
}

const getPass = async (force = false): Promise<LzmPass> => {
  const now = Date.now()
  if (!force && cachedPass && cachedPass.expiresAt - PASS_REFRESH_MARGIN_MS > now) {
    return cachedPass
  }
  if (!passPromise) {
    passPromise = requestPass()
      .then((pass) => {
        cachedPass = pass
        return pass
      })
      .finally(() => {
        passPromise = null
      })
  }
  return passPromise
}

/** 防御式提取 QQ 音频直链，兼容 string / { url } / 嵌套结构 */
const extractAudioUrl = (payload: unknown): string => {
  if (!payload) return ''
  if (typeof payload === 'string') return payload.trim()
  if (typeof payload === 'object') {
    const data: any = (payload as any).data ?? payload
    if (typeof data === 'string') return data.trim()
    if (data && typeof data.url === 'string') return data.url.trim()
  }
  return ''
}

const isValidAudioUrl = (url: string) =>
  /^https?:\/\//i.test(url) && /(\.mp3|\.flac|\.m4a|\.aac|\.ogg|\.wav)(\?|$)/i.test(url.split('?')[0] + '?')

/**
 * 用 songmid 向明明音乐取完整版播放直链。
 * @throws 取链失败时抛出带原因的 Error，交由调用方继续降级其它音源
 */
export const resolveQqPlayUrlFromLzm = async ({
  songmid,
  sign,
  quality
}: {
  songmid: string
  sign?: string
  quality?: unknown
}): Promise<string> => {
  const id = String(songmid || '').trim()
  if (!id) throw new Error('QQ 聚合源缺少 songmid')

  const request = async (forcePass: boolean) => {
    const pass = await getPass(forcePass)
    const form = new URLSearchParams()
    form.set('id', id)
    form.set('type', 'qq')
    if (sign) form.set('sign', String(sign))
    // 明明音乐接口不识别音质参数，固定取服务端默认的最高可用音质
    void quality
    const response = await fetch(`${getBase()}/url`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: pass.cookie
      },
      body: form.toString(),
      signal: AbortSignal.timeout(LZM_REQUEST_TIMEOUT_MS)
    })
    const body: any = await response.json().catch(() => null)
    return { status: response.status, body }
  }

  let result = await request(false)
  // 票据过期 / 未放行时刷新票据重试一次
  if (result.status === 401 || result.body?.error === 'NEED_PASS') {
    result = await request(true)
  }
  if (result.status !== 200) throw new Error(`QQ 聚合源取链接口返回 ${result.status}`)
  if (result.body?.error === 'NEED_PASS') throw new Error('QQ 聚合源通行票据无效')
  if (Number(result.body?.code) !== 1) {
    throw new Error(`QQ 聚合源未返回播放链接: ${result.body?.msg || result.body?.error || '未知原因'}`)
  }

  const url = extractAudioUrl(result.body)
  if (!isValidAudioUrl(url)) throw new Error('QQ 聚合源返回的播放链接无效')
  return upgradeTxAudioUrl(url)
}
