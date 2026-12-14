import { LoaderCircle, Play } from "lucide-react";
import type { Translate } from "./i18n";

/** 执行按钮使用的界面语言和表单状态。 */
interface ExecuteButtonProps {
  /** 当前界面的翻译函数。 */
  t: Translate;
  /** 请求进行中时禁用提交，保留按钮宽度。 */
  busy: boolean;
  /** 当前表单或连接是否禁止提交。 */
  disabled?: boolean;
  /** 按钮位于表单外时，要提交的表单 ID。 */
  form?: string;
}

/** 提交当前请求。参数校验和写操作确认由所属表单处理。 */
export function ExecuteButton({ t, busy, disabled, form }: ExecuteButtonProps) {
  const Icon = busy ? LoaderCircle : Play;
  return <button className="primary execute-button" type="submit" form={form} aria-busy={busy} disabled={busy || disabled}>
    <Icon size={15} aria-hidden="true" />{t("send")}
  </button>;
}
