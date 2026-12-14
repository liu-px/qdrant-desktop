import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Database, ListTree, MemoryStick } from "lucide-react";
import * as db from "./database";
import { ProfileIcon } from "./connection-icon";
import { CollectionConfiguration, collectionStatusLabel, useCollectionInfo } from "./collection-overview";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import { PayloadIndexes } from "./payload-indexes";
import { CollectionMemory } from "./resource-monitor";
import type { Language } from "./i18n";

/** 首页直接使用侧栏已经取得的连接状态，只单独读取当前集合详情。 */
interface OverviewProps extends WorkspaceProps {
  /** 指标的分组符号与当前界面语言一致。 */ language: Language;
  /** 最近一次实例探测的结果。 */ health: db.Health | null;
  /** 与底部状态栏一致的连接状态。 */ status: "statusLoading" | "statusReady" | "statusError" | "statusIdle";
  /** 正在读取集合目录或探测当前连接。 */ busy: boolean;
  /** 读取集合目录失败。 */ listFailed: boolean;
  /** 主动刷新连接时同步重读集合详情的序号。 */ revision: number;
  /** 在空实例上打开集合管理。 */ openManagement: () => void;
}

/** 展示主机和反向代理路径；查询串可能包含临时访问凭据。 */
function displayAddress(address: string) {
  try {
    const url = new URL(address);
    return url.origin + (url.pathname === "/" ? "" : url.pathname);
  } catch { return "—"; }
}

/** 连接摘要与当前集合共用一页，展开内存后切换集合会继续显示新集合的报告。 */
export function WorkspaceOverview(props: OverviewProps) {
  const { profile, t, health, status } = props;
  const [memoryOpen, setMemoryOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const scroll = useRef({ config: 0, memory: 0 });
  useLayoutEffect(() => {
    panel.current?.querySelector(".overview-scroll, .overview-json")?.scrollTo(0, scroll.current.config);
    panel.current?.querySelector("#home-memory-report .analysis-table")?.scrollTo(0, scroll.current.memory);
  }, [profile.id, props.collection]);
  return <div className="home-overview" ref={panel} onScrollCapture={(event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches(".overview-scroll, .overview-json")) scroll.current.config = target.scrollTop;
    if (target.matches("#home-memory-report .analysis-table")) scroll.current.memory = target.scrollTop;
  }}>
      <CollectionDetails key={JSON.stringify([profile.id, props.collection])} {...props}
        memoryOpen={memoryOpen} toggleMemory={() => setMemoryOpen((open) => !open)} />
      <section className="home-card home-connection" aria-labelledby="home-connection">
        <header className="home-identity">
          <span className="home-profile-icon"><ProfileIcon icon={profile.icon} size={20} /></span>
          <div><h2 id="home-connection">{t("connectionInfo")}</h2><h3 title={profile.name}>{profile.name}</h3></div>
        </header>
        <dl className="home-addresses">
          <div><dt>{t("connectionStatus")}</dt><dd><span className="connection-state" data-state={status} role="status"><span className="dot" aria-hidden="true" />{t(status)}</span></dd></div>
          <div><dt>{t("restUrl")}</dt><dd className="mono" title={displayAddress(profile.restUrl)}>{displayAddress(profile.restUrl)}</dd></div>
          <div><dt>{t("grpcUrl")}</dt><dd title={profile.grpcUrl ? displayAddress(profile.grpcUrl) : undefined}>{profile.grpcUrl ? <><span className="mono">{displayAddress(profile.grpcUrl)}</span>
            {health && <small>{t(health.grpc === null ? "grpcDisabled" : health.grpc ? "grpcReady" : "grpcUnavailable")}</small>}</> : t("grpcDisabled")}</dd></div>

          <div><dt>{t("serverLabel")}</dt><dd>{health ? `Qdrant ${health.version}` : "—"}</dd></div>
          <div><dt>{t("latency")}</dt><dd>{health ? t("duration", { ms: health.elapsedMs }) : "—"}</dd></div>
          <div><dt>{t("accessMode")}</dt><dd>{t(profile.readOnly ? "readOnlyBadge" : "readWrite")}</dd></div>
        </dl>
      </section>
    </div>;
}

/** 同一个集合响应提供摘要指标和配置，内存报告在用户展开后独立加载。 */
function CollectionDetails({ profile, collection, t, language, busy, listFailed, revision, openManagement, memoryOpen,
  toggleMemory }: OverviewProps & {
  /** 用户是否已展开内存明细。 */ memoryOpen: boolean;
  /** 切换内存区域的展开状态。 */ toggleMemory: () => void;
}) {
  const [localRevision, setLocalRevision] = useState(0);
  const { info, loading, error } = useCollectionInfo(profile.id, collection, revision + localRevision);
  const numberFormat = useMemo(() => new Intl.NumberFormat(language), [language]);
  /** 服务端计数可能超过 JS 的安全整数范围，分组显示时保留全部数字。 */
  function count(value: unknown) {
    const raw = db.pointId(value);
    return /^\d+$/.test(raw) ? numberFormat.format(BigInt(raw)) : raw || "—";
  }
  return <section className="home-card home-collection" aria-labelledby="home-collection">
        <header className="home-identity">
          <span className="home-profile-icon"><Database size={20} aria-hidden="true" /></span>
          <div><h2 id="home-collection">{t("overview")}</h2>{(collection || busy) && <h3 title={collection}>{collection || "—"}</h3>}</div>
          {info?.status && !error && <span className="home-status" data-collection-state={info.status}>{collectionStatusLabel(info.status, t)}</span>}
        </header>
        {collection || busy ? <>
          <ErrorNotice error={error} t={t} />
          {(!error || info) && <>
            <dl className="home-metrics" aria-busy={busy || loading}>
              <div><dt>{t("approxPoints")}</dt><dd>{count(info?.points_count)}</dd></div>
              <div><dt>{t("approxIndexed")}</dt><dd>{count(info?.indexed_vectors_count)}</dd></div>
              <div><dt>{t("segments")}</dt><dd>{count(info?.segments_count)}</dd></div>
            </dl>
            <CollectionConfiguration info={info} t={t} />
          </>}
          {info && <details className="home-indexes"><summary><ListTree size={17} aria-hidden="true" />{t("indexManager")}<span className="index-count">{Object.keys(info.payload_schema ?? {}).length}</span><ChevronDown size={16} aria-hidden="true" /></summary>
            <PayloadIndexes profile={profile} collection={collection} t={t} schema={info.payload_schema ?? {}} refresh={() => setLocalRevision((n) => n + 1)} />
          </details>}
          <div className="home-memory">
            <button type="button" className="memory-toggle" disabled={!collection} aria-expanded={memoryOpen} aria-controls="home-memory-report" onClick={toggleMemory}>
              <MemoryStick size={17} aria-hidden="true" />{t("memoryView")}<ChevronDown size={16} aria-hidden="true" />
            </button>
            <div id="home-memory-report" hidden={!memoryOpen}>
              {memoryOpen && collection && <CollectionMemory revision={revision} profile={profile} collection={collection} t={t} />}
            </div>
          </div>
        </> : <div className="home-empty"><p role="status">{t(busy ? "loading" : listFailed ? "listUnavailable" : "noCollections")}</p>
          {!busy && !listFailed && !profile.readOnly && <button onClick={openManagement}>{t("openManagement")}</button>}
        </div>}
      </section>;
}
