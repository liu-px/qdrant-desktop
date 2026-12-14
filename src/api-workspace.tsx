import { useState, type ComponentProps } from "react";
import { OperationView } from "./operations";
import { ApiScript } from "./api-script";

/** 操作目录与多请求文档并列，切换方式时保留各自编辑状态。 */
export function ApiWorkspace(props: ComponentProps<typeof OperationView>) {
  const [document, setDocument] = useState(false);
  return <section><nav className="tabs management-tabs">
    <button type="button" aria-current={!document} onClick={() => setDocument(false)}>{props.t("apiOperationForm")}</button>
    <button type="button" aria-current={document} onClick={() => setDocument(true)}>{props.t("apiDocument")}</button>
  </nav><div hidden={document}><OperationView {...props} /></div><div hidden={!document}><ApiScript key={props.profile.id} {...props} /></div></section>;
}
