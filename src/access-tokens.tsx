import { HelpTip } from "./help-tip";
import { parse, isLosslessNumber } from "lossless-json";
import { JsonEditor } from "./json-editor";
import { useSwitchRead } from "./workspace-switch";
import { useEffect, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ErrorNotice, type WorkspaceProps } from "./desktop";
import * as db from "./database";
import { useMutationConfirmation } from "./mutation-confirmation";

/** 令牌签发页。签名密钥由 Rust 读取，生成结果只在本次页面会话中显示。 */
export function AccessTokens({
  profile,
  collections,
  t,
}: WorkspaceProps & {
  /** 当前连接可见的集合名称。 */ collections: string[];
}) {
  const read = () => db.request(profile.id, "GET", "/telemetry?details_level=0")
    .then((response) => db.result<{ app: { jwt_rbac?: boolean } }>(response).app.jwt_rbac === true);
  const { initial, skipFirstRead } = useSwitchRead("token-permissions", read);
  const [enabled, setEnabled] = useState<boolean | null>(initial?.data ?? null);
  const [revision, setRevision] = useState(0);
  const [scope, setScope] = useState("collections");
  const [grants, setGrants] = useState(new Map<string, string>());
  const [hours, setHours] = useState(24);
  const [validate, setValidate] = useState(false), [validationCollection, setValidationCollection] = useState("");
  const [matches, setMatches] = useState('[{ "key": "user_id", "value": "alice" }]');
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(!initial);
  const [error, setError] = useState<db.DatabaseError | null>(initial?.error ?? null);
  const { confirmMutation, confirmation } = useMutationConfirmation(t, profile.id);
  useEffect(() => {
    if (skipFirstRead.current) { skipFirstRead.current = false; return; }
    let active = true;
    setChecking(true);
    setError(null);
    read()
      .then((result) => {
        if (active) setEnabled(result);
      })
      .catch((e) => {
        if (active) { setEnabled(null); setError(db.databaseError(e)); }
      }).finally(() => { if (active) setChecking(false); });
    return () => {
      active = false;
    };
  }, [profile.id, revision]);
  const entries = collections
    .filter((name) => grants.has(name))
    .map((collection) => ({ collection, access: grants.get(collection)! }));
  /** 在确认框内展示授权范围与有效期，再请求后端签发并验证。 */
  async function issue(e: FormEvent) {
    e.preventDefault();
    if (!enabled || profile.readOnly || busy || checking) return;
    let validation: unknown = null;
    if (validate) {
      try {
        const pairs = parse(matches);
        if (!validationCollection || !Array.isArray(pairs) || !pairs.length || pairs.length > 32 ||
          pairs.some((pair) => !pair || typeof pair !== "object" || typeof pair.key !== "string" || !pair.key.trim() ||
            !(typeof pair.value === "string" || typeof pair.value === "boolean" || Number.isInteger(pair.value) || isLosslessNumber(pair.value)))) throw new Error(t("schemaInvalid"));
        validation = { collection: validationCollection, matches: pairs };
      } catch (e) { setError(db.databaseError(e)); return; }
    }
    const access = scope === "collections" ? entries : scope === "read" ? "r" : "m";
    if (
      !(await confirmMutation({
        action: t("issueToken"),
        details: { endpoint: profile.restUrl, tokenLifetime: String(hours) },
        body: db.pretty({ access, value_exists: validation ?? undefined }),
      }))
    )
      return;
    setBusy(true);
    setToken("");
    setCopied(false);
    setError(null);
    try {
      setToken(
        await invoke<string>("issue_token", {
          id: profile.id,
          hours,
          validation: validation ? db.pretty(validation) : null,
          scope: scope === "collections" ? { collections: entries } : scope,
        }),
      );
    } catch (err) {
      setError(db.databaseError(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel analysis-page">
      <article className="analysis-card">
        <header>
          <h2 className="field-title">{t("tokenPermissions")}<HelpTip t={t} title={t("tokenPermissions")}>{t("tokenHelp")}</HelpTip></h2>
          <button
            disabled={busy || checking}
            onClick={() => {
              setToken("");
              setRevision((n) => n + 1);
            }}
          >
            {t("refresh")}
          </button>
        </header>
        {enabled === false && (
          <p className="notice" role="status">
            {t("rbacDisabled")}
          </p>
        )}
        {enabled === null && !error && <p role="status">{t("loading")}</p>}
        {profile.readOnly && <p className="notice">{t("readOnly")}</p>}
        <form
          className="token-form"
          onSubmit={issue}
          onChange={() => {
            setToken("");
            setCopied(false);
          }}
        >
          <fieldset disabled={busy || checking || !enabled || profile.readOnly}>
            <div className="analysis-controls">
              <label>
                {t("tokenScope")}
                <select value={scope} onChange={(e) => setScope(e.target.value)}>
                  <option value="collections">{t("scopedCollections")}</option>
                  <option value="read">{t("globalRead")}</option>
                  <option value="manage">{t("globalManage")}</option>
                </select>
              </label>
              <label>
                {t("tokenLifetime")}
                <input
                  required
                  type="number"
                  min={1}
                  max={8760}
                  value={hours || ""}
                  onChange={(e) => setHours(Number(e.target.value))}
                />
              </label>
            </div>
            {scope === "collections" && (
              <div className="analysis-table token-grants">
                {collections.length ? (
                  collections.map((name) => (
                    <label key={name}>
                      <span title={name}>{name}</span>
                      <select
                        value={grants.get(name) ?? ""}
                        onChange={(e) => {
                          const next = new Map(grants);
                          if (e.target.value) next.set(name, e.target.value);
                          else next.delete(name);
                          setGrants(next);
                        }}
                      >
                        <option value="">{t("noAccess")}</option>
                        <option value="r">{t("grantRead")}</option>
                        <option value="rw">{t("grantWrite")}</option>
                      </select>
                    </label>
                  ))
                ) : (
                  <p>{t("noCollections")}</p>
                )}
              </div>
            )}
            <label className="check"><input type="checkbox" checked={validate} onChange={(e) => { setValidate(e.target.checked); if (!validationCollection) setValidationCollection(collections[0] ?? ""); }} />{t("validationRule")}<HelpTip t={t} title={t("validationRule")}>{t("validationHelp")}</HelpTip></label>
            {validate && <div className="validation-fields">
              <label>{t("validationCollection")}<select required value={validationCollection} onChange={(e) => setValidationCollection(e.target.value)}>
                <option value="" disabled>{t("selectCollection")}</option>{collections.map((name) => <option key={name}>{name}</option>)}</select></label>
              <label>{t("validationMatches")}</label><JsonEditor value={matches} onChange={setMatches} t={t} />
            </div>}
            <div className="action-row">
              <span className="spacer" />
              <button className="primary" disabled={scope === "collections" && !entries.length}>
                {t("issueToken")}
              </button>
            </div>
          </fieldset>
        </form>
      </article>
      <ErrorNotice t={t} error={error} />
      {token && (
        <article className="analysis-card">
          <header>
            <h2>{t("issuedToken")}</h2>
            <div className="action-row">
              <button onClick={() => setToken("")}>{t("dismissToken")}</button>
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(token);
                    setCopied(true);
                  } catch (e) {
                    setError(db.databaseError(e));
                  }
                }}
              >
                {t(copied ? "copied" : "copyToken")}
              </button>
            </div>
          </header>
          <textarea readOnly aria-label={t("issuedToken")} value={token} spellCheck={false} />
        </article>
      )}
      {confirmation}
    </section>
  );
}
