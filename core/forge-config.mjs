export function isPackId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_\u4e00-\u9fa5-]{1,64}$/.test(value);
}

// Never reuse a provider-specific secret at a different endpoint.
export function providerKey(base, env = process.env) {
  const keys = {
    'https://api.siliconflow.cn': env.SILICONFLOW_API_KEY,
    'https://ark.cn-beijing.volces.com': env.ARK_API_KEY || env.DOUBAO_API_KEY,
    'https://api.openai.com': env.OPENAI_API_KEY,
    'https://api.deepseek.com': env.DEEPSEEK_API_KEY,
  };
  return keys[new URL(base).origin] || '';
}

export function forgeEndpoint(kind, env = process.env) {
  const prefix = 'FORGE_' + kind;
  const main = env.STUDY_LLM_BASE || env.STUDY_API_BASE || 'https://api.siliconflow.cn/v1';
  const base = env[prefix + '_BASE'] || main;
  const url = new URL(base);
  const local = ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'].includes(url.hostname);
  // The Web server passes an explicit empty string to prevent fallback.
  const key = local ? 'local' : env[prefix + '_KEY'] ??
    ((url.origin === new URL(main).origin && (env.STUDY_LLM_KEY || env.STUDY_API_KEY)) || providerKey(base, env));
  return { base, key };
}
