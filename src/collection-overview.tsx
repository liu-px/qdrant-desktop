import { preferences } from "./client-storage.ts";
import { useSwitchRead } from "./workspace-switch";
import { useEffect, useState } from "react";
import { Braces, TextAlignStart } from "lucide-react";
import * as db from "./database";
import type { Message, Translate } from "./i18n";
import { collectionVectors } from "./query-vectors";

/** 集合详情中用来生成解说的字段。其余字段随原始对象保留在 JSON 视图中。 */
interface CollectionInfo {
  /** 服务端估算的 Point 总数。 */ points_count?: unknown;
  /** 服务端估算的已索引向量总数。 */ indexed_vectors_count?: unknown;
  /** 当前存储段数。 */ segments_count?: unknown;
  /** 集合运行状态，如 green、yellow、grey 或 red。 */ status?: string;
  /** 优化器返回 ok 或包含错误原因的对象。 */ optimizer_status?: string | { error?: string } | null;
  /** 集合级配置。 */ config?: {
    /** 数据分布、向量与 Payload 的存储参数。 */ params?: {
      /** 默认向量或命名稠密向量配置。 */ vectors?: unknown;
      /** 按名称区分的稀疏向量配置。 */ sparse_vectors?: unknown;
      /** 配置的分片数，自定义分片时按分片键生效。 */ shard_number?: unknown;
      /** 每个分片的目标副本数。 */ replication_factor?: unknown;
      /** 一次写入需要确认的副本数。 */ write_consistency_factor?: unknown;
      /** Payload 是否使用磁盘存储。 */ on_disk_payload?: boolean;
      /** 新版服务端报告的 Payload 存储策略。 */ payload?: {
        /** 数据在内存中的驻留策略。 */ memory?: string;
      };
      /** auto 或 custom，决定分片数量的适用范围。 */ sharding_method?: string;
    };
    /** 集合级 HNSW 默认参数，命名向量可另设参数。 */ hnsw_config?: {
      /** 图节点的连接数参数。 */ m?: unknown;
      /** 建图时的候选集大小。 */ ef_construct?: unknown;
    };
  };
  /** 已建立 Payload 索引的字段及其配置。 */ payload_schema?: Record<string, unknown>;
}

/** 将服务端枚举译成说明；未识别的值按服务端原文展示。 */
function describeEnum(value: string, entries: Record<string, Message>, t: Translate) {
  const key = Object.hasOwn(entries, value) ? entries[value] : undefined;
  return key ? t(key) : value;
}

/** 根据本次响应生成解说。缺失的参数标为未报告，数值零按实际值显示。 */
function OverviewExplanation({ info, t }: {
  /** 与 JSON 视图共用的集合详情。 */ info: CollectionInfo;
  /** 当前界面语言。 */ t: Translate;
}) {
  const params = info.config?.params;
  const hnsw = info.config?.hnsw_config;
  const fields = params && typeof params === "object" && !Array.isArray(params) ? collectionVectors(params) : [];
  const number = (value: unknown) => db.pointId(value) || t("notReported");
  const schema = info.payload_schema;
  const indexedFields = schema && Object.keys(schema);
  const optimizer = info.optimizer_status;
  const tier = params?.payload?.memory;
  return <div className="overview-explanation">
    <section><h3>{t("overviewVectors")}</h3>
      {fields.length ? <dl className="overview-fields">{fields.map((field) => <div key={field.name}>
        <dt>{field.name || t("defaultVector")}</dt>
        <dd>{field.size === null ? t("sparseDimensions") : t(field.multi ? "rowDimensions" : "vectorDimensions", { count: field.size })}
          {field.distance && <> · {describeEnum(field.distance, { Cosine: "metricCosine", Dot: "metricDot", Euclid: "metricEuclid", Manhattan: "metricManhattan" }, t)}</>}
        </dd>
      </div>)}</dl> : <p>{t(params && (params.vectors != null || params.sparse_vectors != null) ? "noVectorFields" : "unknownDimensions")}</p>}
    </section>
    <section><h3>{t("overviewIndex")}</h3>
      {db.pointId(info.indexed_vectors_count) === "0" && fields.some((field) => field.size !== null) && <p>{t("overviewZeroIndex")}</p>}
      {hnsw && <p>{t("overviewHnsw", { m: number(hnsw.m), ef: number(hnsw.ef_construct) })}</p>}
      {optimizer && <p>{t("overviewOptimizer", { state: optimizer === "ok" ? t("optimizerOk")
        : typeof optimizer === "string" ? optimizer : optimizer.error ?? t("notReported") })}</p>}
      {!hnsw && !optimizer && <p>{t("notReported")}</p>}
    </section>
    <section><h3>{t("shards")}</h3>
      {params?.shard_number != null && <p>{t(params.sharding_method === "custom" ? "overviewShardsPerKey" : "overviewShards", { count: number(params.shard_number) })}</p>}
      {params?.replication_factor != null && <p>{t("overviewReplicas", { count: number(params.replication_factor) })}</p>}
      {params?.write_consistency_factor != null && <p>{t("overviewWrites", { count: number(params.write_consistency_factor) })}</p>}
      {params?.shard_number == null && params?.replication_factor == null && params?.write_consistency_factor == null && <p>{t("notReported")}</p>}
    </section>
    <section><h3>{t("overviewPayload")}</h3>
      {tier ? <p>{t("overviewMemoryTier", { tier })}</p> : typeof params?.on_disk_payload === "boolean" && <p>{t(params.on_disk_payload ? "overviewDisk" : "overviewRam")}</p>}
      {indexedFields ? <p>{indexedFields.length ? t("overviewPayloadFields", { fields: indexedFields.join(", ") }) : t("overviewNoPayloadIndex")}</p>
        : !tier && params?.on_disk_payload == null && <p>{t("notReported")}</p>}
    </section>
  </div>;
}

/** 工作区首页与集合详情共用的状态名称，未知值按服务端原文显示。 */
export function collectionStatusLabel(status: string, t: Translate) {
  return describeEnum(status, { green: "collectionReady", yellow: "collectionOptimizing", grey: "collectionPending", red: "collectionFailed" }, t);
}

/** 读取选中集合的元数据。调用方按连接和集合挂载，空集合跳过请求。 */
export function useCollectionInfo(profileId: string, collection: string, revision: number) {
  const read = () => db.request(profileId, "GET", db.collectionPath(collection)).then(db.result<CollectionInfo>);
  const { initial, skipFirstRead } = useSwitchRead("collection-info", read, !!collection);
  const [info, setInfo] = useState(initial?.data ?? null);
  const [error, setError] = useState<db.DatabaseError | null>(initial?.error ?? null);
  const [loading, setLoading] = useState(!initial && Boolean(collection));
  useEffect(() => {
    if (skipFirstRead.current) { skipFirstRead.current = false; return; }
    if (!collection) return;
    let alive = true;
    setLoading(true);
    read()
      .then((result) => { if (alive) { setInfo(result); setError(null); } })
      .catch((reason: unknown) => { if (alive) setError(db.databaseError(reason)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [profileId, collection, revision]);
  return { info, loading, error };
}

/** 使用摘要已读取的元数据，切换解说与原始响应时保留阅读偏好。 */
export function CollectionConfiguration({ info, t }: {
  /** 选中集合的元数据，首次读取期间为空。 */ info: CollectionInfo | null;
  /** 当前界面语言。 */ t: Translate;
}) {
  const [view, setView] = useState(() => preferences.getItem("qdrant.overviewView") === "json" ? "json" : "explanation");

  return <div className="collection-configuration">
      <div className="config-heading">
        <h3>{t("configurationHeading")}</h3>
        <div className="view-switch" role="group" aria-label={t("overviewView")}>
        {(["explanation", "json"] as const).map((option) => <button key={option} type="button" aria-pressed={view === option}
          onClick={() => { setView(option); preferences.setItem("qdrant.overviewView", option); }}>
          {option === "json" ? <Braces size={14} aria-hidden="true" /> : <TextAlignStart size={14} aria-hidden="true" />}{t(option)}
        </button>)}
        </div>
      </div>
      {!info ? <p className="overview-scroll muted" role="status">{t("loading")}</p> : view === "explanation" ? <div className="overview-scroll" role="region" aria-label={t("explanation")} tabIndex={0}>
        <OverviewExplanation info={info} t={t} />
      </div> : <pre className="output overview-json" role="region" aria-label={t("json")} tabIndex={0}>{db.pretty(info)}</pre>}
  </div>;
}
