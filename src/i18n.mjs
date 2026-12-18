let lang = null;

export function setLang(value) {
  if (value === 'pt' || value === 'en') lang = value;
}

export function currentLang() {
  if (lang) return lang;
  const env = process.env.CLAUDE_UNIFY_LANG;
  if (env === 'pt' || env === 'en') return env;
  return Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('pt') ? 'pt' : 'en';
}

export const t = (pt, en) => (currentLang() === 'pt' ? pt : en);
