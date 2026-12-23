import type { UiLanguage } from '../src/settings';

const language: UiLanguage = /^ja/iu.test(navigator.language) ? 'ja' : /^zh/iu.test(navigator.language) ? 'zh-CN' : 'en';
/** Same shape as the app's tr(), without its translation tables, because this also runs inside other people's pages. */
export const tr = (messages: Record<UiLanguage, string>, values: Record<string, string | number> = {}) => messages[language].replace(/\{(\w+)\}/gu, (token, key: string) => key in values ? String(values[key]) : token);
export const uiLanguage = language;
