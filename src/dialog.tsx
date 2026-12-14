import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import type { Translate } from "./i18n";

/** 原生模态对话框负责焦点隔离与返回，内容自行管理提交。 */
export function Dialog({ title, t, close, children, busy = false, help }: {
  /** 对话框标题。 */ title: string;
  /** 界面语言。 */ t: Translate;
  /** 关闭后恢复原入口。 */ close: () => void;
  /** 标题旁的按需说明入口。 */ help?: ReactNode;
  /** 表单或列表内容。 */ children: ReactNode;
  /** 请求中禁止关闭。 */ busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { const d = dialog.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog className="connection-dialog feature-dialog" ref={dialog} aria-label={title}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || (event.target as Element).closest("dialog") !== event.currentTarget) return;
      // 原生选项列表先处理 Escape；其余情况拦截默认关闭，避免 WebView2 连带取消父级 dialog。
      if (event.currentTarget.querySelector("select:open")) return;
      event.preventDefault(); event.stopPropagation();
      if (!busy) close();
    }}
    onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault(); event.stopPropagation();
      if (!busy) close();
    }}>
    <header><h2 className="field-title">{title}{help}</h2><button type="button" className="icon-button" disabled={busy} onClick={close} aria-label={t("close")}><X size={18} /></button></header>
    {children}
  </dialog>;
}
