import { useRef, useState } from "react";
import { Cloud, Database, FlaskConical, ImagePlus, Plug, Server } from "lucide-react";
import type { ConnectionIcon } from "./database";
import type { Message, Translate } from "./i18n";

/** 内置图形的稳定名称也用于保存连接时标识用户选择。 */
const presets = [
  { name: "default", label: "iconDefault", Icon: Plug },
  { name: "database", label: "iconDatabase", Icon: Database },
  { name: "server", label: "iconServer", Icon: Server },
  { name: "cloud", label: "iconCloud", Icon: Cloud },
  { name: "lab", label: "iconLab", Icon: FlaskConical },
] as const;

/** 统一绘制连接标记；文字名称由相邻标签或所在按钮提供。 */
export function ProfileIcon({ icon, size = 18 }: {
  /** 已保存的连接图标，为空时显示插头。 */ icon?: ConnectionIcon;
  /** 内置图形的像素尺寸；Emoji 和图片通过所在容器调整大小。 */ size?: number;
}) {
  if (icon?.kind === "emoji") return <span className="profile-emoji" aria-hidden="true">{icon.value}</span>;
  if (icon?.kind === "image" && icon.value.startsWith("data:image/png;base64,")) {
    return <img className="profile-image" width={size} height={size} src={icon.value} alt="" />;
  }
  const Shape = presets.find((item) => icon?.kind === "preset" && item.name === icon.value)?.Icon ?? Plug;
  return <Shape size={size} aria-hidden="true" />;
}

/** 缩放到 64 像素的透明方形画布，保留图片比例，保存后可以移动原文件。 */
async function thumbnail(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    const scale = 64 / Math.max(bitmap.width, bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, (64 - width) / 2, (64 - height) / 2, width, height);
    return canvas.toDataURL("image/png");
  } finally { bitmap.close(); }
}

/** 编辑对话框中的图标选择器。修改只写入草稿，取消对话框会放弃更改。 */
export function IconPicker({ value, onChange, t, disabled, onReading }: {
  /** 草稿中的图标，可恢复为默认插头。 */ value?: ConnectionIcon;
  /** 更新连接草稿中的图标。 */ onChange: (icon?: ConnectionIcon) => void;
  /** 当前语言的翻译函数。 */ t: Translate;
  /** 测试或保存连接期间锁定选择器。 */ disabled: boolean;
  /** 读取图片期间，表单暂缓提交。 */ onReading: (pending: boolean) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [emoji, setEmoji] = useState(value?.kind === "emoji" ? value.value : "");
  const [issue, setIssue] = useState<Message | null>(null);
  const [reading, setReading] = useState(false);
  const emojiInput = useRef<HTMLInputElement>(null);

  /** 接受一个完整字素，保留旗帜、肤色和零宽连接符组成的表情。 */
  function chooseEmoji(text: string) {
    const symbol = text.trim();
    const valid = !symbol || (Array.from(new Intl.Segmenter().segment(symbol)).length === 1
      && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(symbol));
    setEmoji(text);
    setIssue(valid ? null : "iconEmojiError");
    emojiInput.current?.setCustomValidity(valid ? "" : t("iconEmojiError"));
    if (valid) onChange(symbol ? { kind: "emoji", value: symbol } : undefined);
  }

  /** 选择预设或本地缩略图后清理尚未提交的表情输入。 */
  function choose(icon?: ConnectionIcon) {
    setEmoji("");
    setIssue(null);
    emojiInput.current?.setCustomValidity("");
    onChange(icon);
  }

  /** 导入可解码的位图；读图失败时仍保留原来的连接图标。 */
  async function importImage(file: File) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setIssue("iconImageError");
      return;
    }
    setReading(true);
    onReading(true);
    try { choose({ kind: "image", value: await thumbnail(file) }); }
    catch { setIssue("iconImageError"); }
    finally { setReading(false); onReading(false); }
  }

  return <fieldset className="wide icon-picker" disabled={disabled || reading}>
    <legend>{t("profileIcon")}</legend>
    <div className="icon-picker-row">
      <span className="icon-preview"><ProfileIcon icon={value} size={25} /></span>
      <div className="icon-presets">{presets.map(({ name, label, Icon }) =>
        <button key={name} type="button" className="icon-choice" title={t(label)} aria-label={t(label)}
          aria-pressed={name === "default" ? !value : value?.kind === "preset" && value.value === name}
          onClick={() => choose(name === "default" ? undefined : { kind: "preset", value: name })}><Icon size={17} /></button>)}</div>
      <input className="emoji-input" ref={emojiInput} aria-label={t("iconEmoji")} placeholder="Emoji" value={emoji}
        aria-invalid={issue === "iconEmojiError"} onChange={(event) => chooseEmoji(event.target.value)} />
      <button type="button" onClick={() => fileInput.current?.click()}><ImagePlus size={15} />{t(reading ? "loading" : "iconImage")}</button>
      <input hidden ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void importImage(file);
      }} />
    </div>
    {issue && <p className="icon-error" role="alert">{t(issue)}</p>}
  </fieldset>;
}
