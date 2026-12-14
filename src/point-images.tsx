import { useMemo, useState } from "react";
import { ImageOff } from "lucide-react";
import { Dialog } from "./dialog";
import { payloadImages, type PayloadImage } from "./payload-images";
import type { Translate } from "./i18n";

/** 显示真实 Payload 图片，固定预览尺寸，加载失败时保留字段和重试入口。 */
export function PointImages({ payload, t }: {
  /** 当前 Point 的业务字段。 */ payload: Record<string, unknown>;
  /** 当前语言。 */ t: Translate;
}) {
  const images = useMemo(() => payloadImages(payload), [payload]);
  const [selected, setSelected] = useState<PayloadImage | null>(null);
  const [failed, setFailed] = useState(new Set<string>());
  const [attempt, setAttempt] = useState(0);
  if (!images.length) return null;
  return <>
    <div className="point-images" aria-label={t("payloadImages")}>
      {images.map((item) => <figure key={item.url}>
        <button type="button" className="point-image-preview" title={item.path} aria-label={t("openPayloadImage", { field: item.path })} onClick={() => setSelected(item)}>
          {failed.has(item.url) ? <ImageOff size={24} aria-hidden="true" /> :
            <img key={attempt} src={item.url} alt={item.path} width={120} height={120} loading="lazy" decoding="async" referrerPolicy="no-referrer"
              onError={() => setFailed((items) => new Set(items).add(item.url))} />}
        </button><figcaption title={item.path}>{item.path}</figcaption>
      </figure>)}
    </div>
    {selected && <Dialog title={selected.path} t={t} close={() => setSelected(null)}>
      <div className="point-image-expanded">
        {failed.has(selected.url) ? <p role="status">{t("payloadImageFailed")}</p> :
          <img key={attempt} src={selected.url} alt={selected.path} referrerPolicy="no-referrer" onError={() => setFailed((items) => new Set(items).add(selected.url))} />}
      </div>
      <div className="action-row"><code className="point-image-url" title={selected.url}>{selected.url}</code><span className="spacer" />
        {failed.has(selected.url) && <button type="button" onClick={() => { setFailed((items) => { const next = new Set(items); next.delete(selected.url); return next; }); setAttempt((value) => value + 1); }}>{t("retry")}</button>}
        <button type="button" onClick={() => setSelected(null)}>{t("close")}</button>
      </div>
    </Dialog>}
  </>;
}
