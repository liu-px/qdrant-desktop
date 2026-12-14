import { useEffect, useId, useRef, useState } from "react";
import type * as Monaco from "monaco-editor";
import type { Translate } from "./i18n";
import { loadEditor } from "./json-editor";
import { documentRequests } from "./http-document";
import { editorTheme } from "./theme";

/** 支持逐请求 CodeLens 和 Ctrl+Enter 的离线 HTTP 文档编辑器。 */
export function HttpEditor({ value, change, execute, t }: {
  /** 原始多请求文档。 */ value: string;
  /** 每次编辑回传完整文档，供自动保存。 */ change: (text: string) => void;
  /** 执行光标所属请求或 CodeLens 指定的下标。 */ execute: (index: number) => void;
  /** 当前语言。 */ t: Translate;
}) {
  const host = useRef<HTMLDivElement>(null), editor = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ value, change, execute }); latest.current = { value, change, execute };
  const [ready, setReady] = useState(false), id = useId().replace(/\W/g, "");
  const updating = useRef(false);
  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];
    loadEditor().then((monaco) => {
      if (disposed || !host.current) return;
      if (!monaco.languages.getLanguages().some((language) => language.id === "qdrant-http")) {
        monaco.languages.register({ id: "qdrant-http" });
        monaco.languages.setMonarchTokensProvider("qdrant-http", { tokenizer: { root: [
          [/^\s*(GET|POST|PUT|PATCH|DELETE|HEAD)\b/, "keyword"], [/\{collection_name\}/, "variable"],
          [/^\s*(?:#|\/\/).*$/, "comment"], [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "key"], [/"(?:[^"\\]|\\.)*"/, "string"], [/\b(?:true|false|null)\b/, "keyword"], [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
        ] } });
      }
      const model = monaco.editor.createModel(latest.current.value, "qdrant-http", monaco.Uri.parse(`inmemory://qdrant/http-${id}.http`));
      const instance = monaco.editor.create(host.current, { model, ariaLabel: t("apiDocument"), fontSize: 13, minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: "on", tabSize: 2, automaticLayout: false, fixedOverflowWidgets: true, padding: { top: 8, bottom: 8 } });
      editor.current = instance; setReady(true);
      const run = (index?: number) => {
        try {
          const requests = documentRequests(instance.getValue()), line = instance.getPosition()?.lineNumber ?? 1;
          const selected = index === undefined ? requests.find((request) => request.line <= line && request.endLine >= line) ?? requests[0] : requests[index];
          if (selected) latest.current.execute(selected.index);
        } catch { latest.current.execute(0); }
      };
      const command = `qdrant.run-request.${id}`;
      const registration = monaco.editor.registerCommand(command, (_accessor, index: number) => run(index));
      const lenses = monaco.languages.registerCodeLensProvider("qdrant-http", { provideCodeLenses(currentModel) {
        if (currentModel !== model) return { lenses: [], dispose() {} };
        let requests: ReturnType<typeof documentRequests>;
        try { requests = documentRequests(currentModel.getValue()); } catch { requests = []; }
        return { lenses: requests.map((request) => ({ range: { startLineNumber: request.line, endLineNumber: request.line, startColumn: 1, endColumn: 1 }, command: { id: command, title: t("apiRunRequest"), arguments: [request.index] } })), dispose() {} };
      } });
      instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => run());
      const subscription = instance.onDidChangeModelContent(() => { if (!updating.current) latest.current.change(instance.getValue()); });
      const theme = () => monaco.editor.setTheme(editorTheme());
      theme(); const observer = new MutationObserver(theme); observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
      const media = matchMedia("(prefers-color-scheme: dark)"); media.addEventListener("change", theme);
      const resize = new ResizeObserver(() => instance.layout()); resize.observe(host.current); instance.layout();
      cleanups.push(() => { registration.dispose(); lenses.dispose(); subscription.dispose(); observer.disconnect(); media.removeEventListener("change", theme); resize.disconnect(); instance.dispose(); model.dispose(); editor.current = null; });
    }).catch(() => { /* 保留可编辑的 textarea，不依赖在线编辑器资源。 */ });
    return () => { disposed = true; cleanups.forEach((cleanup) => cleanup()); };
  }, [id, t]);
  useEffect(() => {
    const instance = editor.current;
    if (instance && instance.getValue() !== value) { updating.current = true; try { instance.setValue(value); } finally { updating.current = false; } }
  }, [value]);
  return <div className="http-editor-host"><div className="http-editor" ref={host} />{!ready && <textarea className="code" aria-label={t("apiDocument")} value={value} onChange={(event) => change(event.target.value)} />}</div>;
}
