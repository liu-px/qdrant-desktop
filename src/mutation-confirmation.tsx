import { useId, useLayoutEffect, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { Message, Translate } from "./i18n";

/** 用户点击执行时需要核对的操作和目标。 */
interface MutationPrompt {
  /** 已翻译的操作名称，或 API 目录中的接口名。 */
  action: string;
  /** 标签与实际目标值，未使用的字段不显示。 */
  details: Partial<Record<Message, string | undefined>>;
  /** 删除或覆盖数据的具体影响。 */
  consequence?: Message;
  /** 本次提交的原始 JSON，可在确认前展开核对。 */
  body?: string | null;
}

/** 在当前工作区内等待一次明确选择。关闭工作区等同于取消。 */
export function useMutationConfirmation(t: Translate, scope?: string) {
  const [prompt, setPrompt] = useState<MutationPrompt | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const resolve = useRef<((approved: boolean) => void) | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!prompt || !element) return;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, [prompt]);

  // 侧栏切换操作对象时，旧目标的确认不能继续用于新表单。
  useLayoutEffect(() => {
    setPrompt(null);
    return () => {
      resolve.current?.(false);
      resolve.current = null;
    };
  }, [scope]);

  /** 保留本次提示；同一工作区不能叠加第二次确认。 */
  function confirmMutation(value: MutationPrompt): Promise<boolean> {
    if (!dialog.current || resolve.current) return Promise.resolve(false);
    return new Promise((done) => {
      resolve.current = done;
      setPrompt(value);
    });
  }

  /** 只消费一次决定，避免连点确认时重复发送请求。 */
  function finish(approved: boolean) {
    const done = resolve.current;
    if (!done) return;
    resolve.current = null;
    dialog.current?.close();
    setPrompt(null);
    done(approved);
  }

  const confirmation = <dialog className="connection-dialog mutation-dialog" ref={dialog} role="alertdialog"
    aria-labelledby={titleId} aria-describedby={prompt?.consequence ? descriptionId : undefined}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || (event.target as Element).closest("dialog") !== event.currentTarget) return;
      // 只取消本次确认，阻止同一个 Escape 继续关闭放大的详情或丢失草稿。
      event.preventDefault(); event.stopPropagation(); finish(false);
    }}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); finish(false); }}>
    {prompt && <>
      <header><TriangleAlert size={19} aria-hidden="true" /><h2 id={titleId}>{t("confirmOperation", { operation: prompt.action })}</h2></header>
      {prompt.consequence && <p id={descriptionId}>{t(prompt.consequence)}</p>}
      <dl>{(Object.keys(prompt.details) as Message[]).filter((label) => prompt.details[label]).map((label) =>
        <div key={label}><dt>{t(label)}</dt><dd dir="auto" className={label === "endpoint" ? "mono" : undefined}>{prompt.details[label]}</dd></div>
      )}</dl>
      {prompt.body && <details><summary>{t("jsonBody")}</summary><pre className="output">{prompt.body}</pre></details>}
      <footer><button type="button" ref={cancel} onClick={() => finish(false)}>{t("cancel")}</button>
        <button type="button" className="primary danger confirm-run" onClick={() => finish(true)}>{t("confirmRun")}</button></footer>
    </>}
  </dialog>;
  return { confirmMutation, confirmation };
}
