/// <reference types="vite/client" />

/** Monaco 的 JSON 模式模块未随发行包提供声明，沿用公开注册入口的参数与返回类型。 */
declare module "monaco-editor/languages/features/json/jsonMode.js" {
  /** 使用公开 JSON 默认配置注册语言能力。 */
  export function setupMode(defaults: typeof import("monaco-editor/languages/features/json/register.js").jsonDefaults): void;
  /** 返回 JSON 语言工作线程的访问函数。 */
  export const getWorker: typeof import("monaco-editor/languages/features/json/register.js").getWorker;
}
