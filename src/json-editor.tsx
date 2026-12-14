import { HelpTip } from "./help-tip";
import { editorTheme } from "./theme";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type * as Monaco from "monaco-editor";
import { parse } from "lossless-json";
import * as db from "./database";
import type { Translate } from "./i18n";
import apiCatalog from "./qdrant-api-1.20.2.json";

/** 编辑器资源只在首次打开时加载，工作线程和 schema 随安装包离线提供。 */
let runtime: Promise<typeof import("monaco-editor/editor/editor.api.js")> | undefined;
/** 初始化一次 Monaco 的本地 JSON 语言服务。 */
export function loadEditor() {
  return runtime ??= Promise.all([
    import("monaco-editor/editor/editor.api.js"),
    import("monaco-editor/languages/features/json/register.js"),
    import("monaco-editor/editor/editor.worker.js?worker"),
    import("monaco-editor/languages/features/json/json.worker.js?worker"),
    // JSON 模式依赖的编辑服务必须先注册，再创建首个模型和编辑器。
    import("monaco-editor/languages/features/json/jsonMode.js"),
  ]).then(([monaco, json, EditorWorker, JsonWorker]) => {
    (globalThis as unknown as { MonacoEnvironment: Monaco.Environment }).MonacoEnvironment = {
      getWorker: (_id, label) => label === "json" ? new JsonWorker.default() : new EditorWorker.default(),
    };
    (json as unknown as { jsonDefaults: typeof Monaco.json.jsonDefaults }).jsonDefaults.setDiagnosticsOptions({
      validate: true, enableSchemaRequest: false, allowComments: false, schemaValidation: "error", schemaRequest: "error",
      schemas: [{ uri: "qdrant://api/request-schemas", schema: { $defs: apiCatalog.schemas } },
        ...apiCatalog.operations.filter((o) => o.schema).map((o) => ({
          uri: "qdrant://operation/" + o.id, fileMatch: ["*-" + o.id + ".json"], schema: o.schema!,
        }))],
    });
    return monaco;
  });
}

/** JSON 编辑器。未指定 API 时保留语法诊断，指定时增加 schema 补全与字段校验。 */
export function JsonEditor({ value, onChange, t, operation = "", onExecute, readOnly = false, label, actions, help }: {
  /** 完整正文，保留大整数的文本。 */ value: string;
  /** 用户编辑后的原始正文。 */ onChange: (value: string) => void;
  /** 当前界面语言。 */ t: Translate;
  /** API 目录的操作 ID。 */ operation?: string;
  /** Ctrl+Enter 提交当前表单。 */ onExecute?: () => void;
  /** 仅预览时禁止修改。 */ readOnly?: boolean;
  /** 需要在工具栏左侧显示的标题，未提供时沿用原有独立工具栏。 */ label?: string;
  /** 与格式化按钮同排的正文操作。 */ actions?: ReactNode;
  /** 标题旁的合并说明，缺省显示编辑器快捷键。 */ help?: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null), editor = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ value, onChange, onExecute, readOnly });
  const synchronizing = useRef(false);
  latest.current = { value, onChange, onExecute, readOnly };
  const [ready, setReady] = useState(false);
  const id = useId().replaceAll(":", "");
  useEffect(() => {
    let disposed = false;
    let model: Monaco.editor.ITextModel | undefined, observer: MutationObserver | undefined;
    let resize: ResizeObserver | undefined;
    let media: MediaQueryList | undefined, mediaTheme: (() => void) | undefined;
    loadEditor().then((monaco) => {
      if (disposed || !container.current) return;
      model = monaco.editor.createModel(latest.current.value, "json", monaco.Uri.parse("inmemory://qdrant/" + id + "-" + operation + ".json"));
      const instance = monaco.editor.create(container.current, { model, ariaLabel: t("jsonBody"), readOnly: latest.current.readOnly,
        minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 13, wordWrap: "on",
        automaticLayout: false, fixedOverflowWidgets: true, tabSize: 2, renderLineHighlight: "line",
        padding: { top: 8, bottom: 8 }, lineNumbersMinChars: 3 });
      editor.current = instance; setReady(true);
      instance.onDidChangeModelContent(() => { if (!synchronizing.current) latest.current.onChange(instance.getValue()); });
      instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => latest.current.onExecute?.());
      const theme = () => monaco.editor.setTheme(editorTheme());
      media = matchMedia("(prefers-color-scheme: dark)"); mediaTheme = theme; media.addEventListener("change", theme);
      theme(); observer = new MutationObserver(theme); observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
      resize = new ResizeObserver(() => instance.layout()); resize.observe(container.current); instance.layout();
    }).catch(() => { /* 原生 textarea 作为运行环境不支持工作线程时的回退。 */ });
    return () => { disposed = true; if (mediaTheme) media?.removeEventListener("change", mediaTheme); observer?.disconnect(); resize?.disconnect(); editor.current?.dispose(); editor.current = null; model?.dispose(); };
  }, [operation, id, t]);
  // 请求中切换只读属性只更新选项，保留光标、撤销记录和滚动位置。
  useEffect(() => { editor.current?.updateOptions({ readOnly }); }, [readOnly]);
  useEffect(() => {
    const e = editor.current;
    if (e && e.getValue() !== value) {
      const state = e.saveViewState();
      synchronizing.current = true;
      try { e.setValue(value); } finally { synchronizing.current = false; }
      if (state) e.restoreViewState(state);
    }
  }, [value]);
  return <div className="json-editor-wrap">
    <div className="json-editor-toolbar">
      {label && <span className="field-title">{label}<HelpTip t={t} title={label}>{help ?? t("editorHint")}</HelpTip></span>}
      <div className="json-editor-actions">{!label && <HelpTip t={t} title={t("jsonBody")}>{help ?? t("editorHint")}</HelpTip>}{actions}<button type="button" disabled={readOnly} onClick={() => {
      try { onChange(db.pretty(parse(value))); } catch { editor.current?.getAction("editor.action.marker.next")?.run(); }
    }}>{t("formatJson")}</button></div></div>
    <div className="json-editor-host"><div className="json-editor" ref={container} />
      {!ready && <textarea aria-label={t("jsonBody")} className="code" value={value} readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)} />}
    </div>
  </div>;
}
