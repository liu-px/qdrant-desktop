import { preferences } from "./client-storage.ts";
import { HelpTip } from "./help-tip";
import { Suspense, useTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, ArrowLeft, BookMarked, Braces, ChevronRight, ChevronsUpDown, Cloud, Database, DatabaseSearch, HardDrive, LayoutDashboard, ListTodo, Network, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Settings, Settings2, Timer, X } from "lucide-react";
import * as db from "./database";
import { initialLanguage, translator, type Language, type Translate } from "./i18n";
import { PointBrowser } from "./points";
import { SwitchContext, SwitchReads } from "./workspace-switch";
import { WorkspaceOverview } from "./workspace-overview";
import { QueryView, type QuerySession } from "./query";
import { TemplateManager, useTemplateLibrary } from "./query-templates";
import { ClusterWorkspace } from "./cluster-workspace";
import { CollectionManagement } from "./collection-management";
import { OperationView, type OperationArea } from "./operations";
import { ApiWorkspace } from "./api-workspace";
import { TransferView } from "./transfers";
import { CloudWorkspace } from "./cloud-workspace";
import { SnapshotWorkspace } from "./snapshot-files";
import { useMutationConfirmation } from "./mutation-confirmation";
import { SettingsView } from "./settings";
import { applyTheme, initialTheme, syncWindowTheme, type ThemePreference } from "./theme";
import { WindowControls } from "./window-controls";
import { IconPicker, ProfileIcon } from "./connection-icon";
import appIcon from "../src-tauri/icons/icon.ico";
import { ChartNoAxesColumn, Crosshair, Gauge, ScanSearch, ScatterChart, Table2, Waypoints } from "lucide-react";
import { CollectionAnalysis, type AnalysisMode, type GraphSeed } from "./collection-analysis";
import { AccessTokens } from "./access-tokens";
import { KeyRound } from "lucide-react";
import { ResourceMonitor, type MonitorMode } from "./resource-monitor";

/** 各工作区共用的连接上下文。切换连接或集合会重置对应请求状态。 */
export interface WorkspaceProps {
  /** 当前使用的连接配置。 */
  profile: db.Profile;
  /** 当前选中的集合名，实例级页面可为空。 */
  collection: string;
  /** 随界面语言变化的翻译函数。 */
  t: Translate;
  /** 连接探测得到的服务端版本。探测未完成时为空。 */
  serverVersion?: string;
}

/** 「集合查询」工作区中的标签页。 */
type CollectionTab = "points" | "query" | AnalysisMode;
/** 由侧栏菜单打开的工作区。 */
type WorkspaceTool = "workspaceDetails" | "collectionQuery" | "cloud" | OperationArea | MonitorMode | "accessTokens";

/** 按数据库工作区、实例系统和独立 Cloud 账户分组，数组顺序也决定键盘导航顺序。 */
const toolGroups = [
  { title: "workspace", items: [["workspaceDetails", LayoutDashboard], ["collectionQuery", DatabaseSearch], ["manage", Settings2], ["cluster", Activity], ["tasks", ListTodo], ["api", Braces]] },
  { title: "system", items: [["snapshots", HardDrive], ["optimizationView", ChartNoAxesColumn], ["quotaView", Gauge], ["accessTokens", KeyRound]] },
  { title: "cloudArea", items: [["cloud", Cloud]] },
] as const;

/** 集合查询的页签和图标；图标装饰文字标签，窄窗口仅显示标签。 */
const collectionTabs = [
  ["points", Table2], ["query", ScanSearch], ["distribution", ScatterChart], ["neighbors", Waypoints], ["recall", Crosshair],
] as const;

/** 集合查询页的资源路径和标签栏。 */
function CollectionHeader({ profile, collection, t, children }: WorkspaceProps & {
  /** 页内导航及该页操作。 */ children: ReactNode;
}) {
  return <header className="workhead collection-heading">
    <div className="breadcrumb collection-path">
      <ProfileIcon icon={profile.icon} size={14} />
      <span className="path-connection" title={profile.name}>{profile.name}</span>
      {collection && <><ChevronRight size={13} aria-hidden="true" /><span>{t("collectionQuery")}</span></>}
    </div>
    <div className="collection-title">
      <h1 title={collection || undefined}>{collection || t("collectionQuery")}</h1>
      {profile.readOnly && <span className="tag">{t("readOnlyBadge")}</span>}
    </div>
    {collection && <div className="collection-toolbar">{children}</div>}
  </header>;
}

/** 连接和集合共用的侧栏选择器。展开侧栏时，入口同时显示当前资源名称。 */
function SidebarGroup({ group, compact, label, shortLabel, placeholder, icon, current, children }: {
  /** 资源种类，用于关联按钮和浮层。 */ group: "connections" | "collections";
  /** 是否使用带短标签的窄栏入口。 */ compact: boolean;
  /** 当前语言的分组名称。 */ label: string;
  /** 窄栏按钮上始终可见的名称。 */ shortLabel: string;
  /** 尚未选定资源时，宽栏选择框中的提示。 */ placeholder: string;
  /** 入口图标，连接可使用已保存的自定义图标。 */ icon: ReactNode;
  /** 当前选中的资源名称，也用于按钮的悬停提示和读屏名称。 */ current?: string;
  /** 完整的分组标题、操作和列表。 */ children: ReactNode;
}) {
  const id = `sidebar-${group}`;
  const description = current ? `${label} · ${current}` : label;
  const trigger = useRef<HTMLButtonElement>(null);
  return <div className="sidebar-group">
    {!compact && <label className="resource-label" htmlFor={`${id}-trigger`}>{label}</label>}
    <button id={`${id}-trigger`} className="resource-trigger" type="button" ref={trigger} popoverTarget={id}
      aria-haspopup="dialog" aria-label={description} title={description}>
      <span className="resource-icon" aria-hidden="true">{icon}</span>
      {compact ? <span>{shortLabel}</span> : <>
        <span className={current ? "resource-value" : "resource-value muted"}>{current || placeholder}</span>
        <ChevronsUpDown size={14} aria-hidden="true" />
      </>}
    </button>
    <section id={id} popover="auto" role="dialog" aria-label={label} tabIndex={-1}
      onBeforeToggle={(event) => { event.currentTarget.inert = event.newState === "closed"; }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.currentTarget.hidePopover();
        trigger.current?.focus({ preventScroll: true });
      }}
      onToggle={(event) => {
        if (event.newState !== "open" || !event.currentTarget.matches(":popover-open")) return;
        const panel = event.currentTarget;
        const first = panel.querySelector<HTMLElement>("input") ?? panel.querySelector<HTMLElement>('[aria-current="true"]')
          ?? panel.querySelector<HTMLElement>("button:enabled");
        (first ?? panel).focus({ preventScroll: true });
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && next !== trigger.current && !event.currentTarget.contains(next) && event.currentTarget.matches(":popover-open")) {
          event.currentTarget.hidePopover();
        }
      }}>
      {children}
    </section>
  </div>;
}

/** 选定资源或打开连接编辑器时，收起当前浮层。 */
function dismissResourcePanel(button: HTMLButtonElement) {
  button.closest<HTMLElement>("[popover]:popover-open")?.hidePopover();
}

/** 显示一个可翻译的错误，技术原文放在折叠详情里。 */
export function ErrorNotice({ error, t }: { /** 需要显示的错误。 */ error: db.DatabaseError | null; /** 当前语言。 */ t: Translate }) {
  if (!error) return null;
  return (
    <div className="notice error" role="alert">
      <strong>{t(error.code)}</strong>
      {error.outcomeUnknown && <div>{t("unknownOutcome")}</div>}
      {error.detail && <details><summary>{t("technicalDetails")}</summary><pre>{error.detail}</pre></details>}
    </div>
  );
}

/** 桌面根组件。设置覆盖当前视图，返回后继续使用原来的查询、分页和任务界面。 */
export function Desktop() {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [theme, setTheme] = useState<ThemePreference>(initialTheme);
  const [toolView, setToolView] = useState<WorkspaceTool>("workspaceDetails");
  const [overviewRevision, setOverviewRevision] = useState(0);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => preferences.getItem("qdrant.sidebarCollapsed") === "true");
  const t = useMemo(() => translator(language), [language]);
  const library = useTemplateLibrary(t);
  const templatesButton = useRef<HTMLButtonElement>(null);
  const [profiles, setProfiles] = useState<db.Profile[]>([]);
  const [activeId, setActiveId] = useState("");
  const [collections, setCollections] = useState<string[]>([]);
  const [collection, setCollection] = useState("");
  const [collectionFilter, setCollectionFilter] = useState("");
  const [page, setPage] = useState<CollectionTab>("points");
  const [graphSeed,setGraphSeed]=useState<(GraphSeed & {/** 发起图导航的连接与集合。 */scope:string}) | null>(null);
  const [cachedQuery, setCachedQuery] = useState<string | null>(null);
  const querySession = useRef<QuerySession | null>(null);
  const [health, setHealth] = useState<db.Health | null>(null);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const [listError, setListError] = useState<db.DatabaseError | null>(null);
  const [listing, setListing] = useState(false);
  // 已读取的空目录在后台刷新时仍然是有效结果。
  const [catalogRead, setCatalogRead] = useState(false);
  // 编辑同一连接后重新挂载其页面，即使新地址返回同名集合也不会沿用旧数据。
  const [profileRevision, setProfileRevision] = useState(0);
  const [switchReads, setSwitchReads] = useState<SwitchReads | null>(null);
  const [transitioning, startSwitch] = useTransition();
  const [opening, setOpening] = useState(false);
  useLayoutEffect(() => {
    if (switchReads) { switchReads.committed = true; switchReads.requests.clear(); }
  }, [switchReads]);
  const [connecting, setConnecting] = useState(false);
  const [editing, setEditing] = useState<db.Profile | null>(null);
  const requestId = useRef(0);
  const listRequestId = useRef(0);
  const connectedId = useRef("");
  const settingsButton = useRef<HTMLButtonElement>(null);
  const workspaceFrame = useRef<HTMLDivElement>(null);
  const profile = profiles.find((item) => item.id === activeId);
  const queryVisible = toolView === "collectionQuery" && !templatesOpen && !settingsOpen;
  const queryKey = activeId && collection ? JSON.stringify([activeId, collection]) : null;
  const visiblePage = settingsOpen ? "settings" : templatesOpen ? "templates" : toolView === "collectionQuery" ? page : toolView;
  const lastVisiblePage = useRef(visiblePage);
  // 仅导航时淡入已提交的页面。刷新或更换同页的数据保留滚动位置和编辑器实例。
  useLayoutEffect(() => {
    const previous = lastVisiblePage.current;
    lastVisiblePage.current = visiblePage;
    if (previous === visiblePage || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const main = workspaceFrame.current?.querySelector<HTMLElement>(":scope > main:not([hidden])");
    const switchingTabs = collectionTabs.some(([tab]) => tab === previous) && collectionTabs.some(([tab]) => tab === visiblePage);
    const target = switchingTabs ? main?.querySelector<HTMLElement>(":scope > .panel") : main;
    if (!target) return;
    target.classList.add("workspace-entering");
    const clear = (event: AnimationEvent) => {
      if (event.target === target && event.animationName === "workspace-enter") target.classList.remove("workspace-entering");
    };
    target.addEventListener("animationend", clear);
    target.addEventListener("animationcancel", clear);
    return () => {
      target.classList.remove("workspace-entering");
      target.removeEventListener("animationend", clear);
      target.removeEventListener("animationcancel", clear);
    };
  }, [visiblePage]);
  // 离开详情时只保留当前资源的面板；在其他页面换集合不会启动后台详情请求。
  const detailsScope = JSON.stringify([activeId, collection]);
  const lastDetailsScope = useRef("");
  useLayoutEffect(() => {
    if (toolView === "workspaceDetails") lastDetailsScope.current = detailsScope;
    else if (lastDetailsScope.current !== detailsScope) lastDetailsScope.current = "";
  }, [toolView, detailsScope]);
  // 同一集合的查询草稿可在返回时继续编辑。其他页面切换集合时不预读 Points。
  useLayoutEffect(() => {
    setCachedQuery((current) => queryVisible || current === queryKey ? queryKey : null);
  }, [queryKey, queryVisible]);

  useLayoutEffect(() => {
    preferences.setItem("qdrant.language", language);
    document.documentElement.lang = language;
  }, [language]);

  useLayoutEffect(() => { applyTheme(theme); }, [theme]);
  useEffect(() => { void syncWindowTheme(theme); }, [theme]);

  useEffect(() => {
    let alive = true;
    db.profiles().then((entries) => {
      if (!alive) return;
      setProfiles(entries);
      const saved = entries.find(({ id }) => id === preferences.getItem("qdrant.connection"));
      if (saved) void connect(saved);
    }).catch((reason: unknown) => { if (alive) setError(db.databaseError(reason)); });
    return () => { alive = false; };
  }, []);

  /** 更新侧栏和表单共用的集合列表。服务器已确认创建的集合可立即选择，即使重读列表失败。 */
  async function refreshCollections(id: string, created?: string) {
    if (id !== connectedId.current) return;
    const ticket = ++listRequestId.current;
    setListing(true);
    if (created) {
      setCollections((names) => names.includes(created) ? names : [...names, created].sort((a, b) => a.localeCompare(b)));
      setCollection((current) => current || created);
    }
    try {
      const names = (await db.collections(id)).sort((a, b) => a.localeCompare(b));
      if (ticket !== listRequestId.current) return;
      setListError(null);
      setCollections(names);
      setCollection((current) => names.includes(current) ? current : names[0] ?? "");
    } catch (reason) {
      if (ticket === listRequestId.current) setListError(db.databaseError(reason));
    } finally {
      if (ticket === listRequestId.current) { setListing(false); setCatalogRead(true); }
    }
  }

  /** 打开一个连接或刷新当前实例。过时的请求结果不会覆盖新选择。 */
  async function connect(target: db.Profile, refresh = false) {
    const ticket = ++requestId.current;
    connectedId.current = target.id;
    if (transitioning) startSwitch(() => { restoreDisplayedConnection(); setOpening(true); });
    if (refresh) {
      setConnecting(true);
      setOverviewRevision((value) => value + 1);
      const [probe] = await Promise.allSettled([db.health(target.id), refreshCollections(target.id)]);
      if (requestId.current !== ticket) return;
      setConnecting(false);
      setHealth(probe.status === "fulfilled" ? probe.value : null);
      setError(probe.status === "rejected" ? db.databaseError(probe.reason) : null);
      return;
    }

    // 保留当前连接及其目录，直到目标连接的首个集合、探测和当前面板一起就绪。
    ++listRequestId.current;
    setOpening(true);
    const [probe, catalog] = await Promise.allSettled([db.health(target.id), db.collections(target.id)]);
    if (requestId.current !== ticket) return;
    const names = catalog.status === "fulfilled" ? catalog.value.sort((a, b) => a.localeCompare(b)) : [];
    startSwitch(() => {
      setSwitchReads(new SwitchReads());
      setActiveId(target.id);
      if (target.id === activeId) setProfileRevision(profileRevision + 1);
      setHealth(probe.status === "fulfilled" ? probe.value : null);
      setError(probe.status === "rejected" ? db.databaseError(probe.reason) : null);
      setCollections(names);
      setCollection(names[0] ?? "");
      setListError(catalog.status === "rejected" ? db.databaseError(catalog.reason) : null);
      setCollectionFilter("");
      setCatalogRead(true);
      setListing(false);
      setConnecting(false);
      setOpening(false);
    });

  }

  useEffect(() => { if (activeId) preferences.setItem("qdrant.connection", activeId); }, [activeId]);

  /** 更新已保存的连接，并用新配置刷新当前会话。 */
  function saved(item: db.Profile) {
    setProfiles((entries) => entries.some(({ id }) => id === item.id)
      ? entries.map((entry) => entry.id === item.id ? item : entry)
      : [...entries, item]);
    setEditing(null);
    void connect(item);
  }

  /** 删除本地连接后清理对应界面状态，并隔离可能仍在运行的探测。 */
  function removed(id: string) {
    setProfiles((entries) => entries.filter((item) => item.id !== id));
    setEditing(null);
    if (activeId !== id) return;
    ++requestId.current;
    ++listRequestId.current;
    connectedId.current = "";
    setListing(false);
    setOpening(false);
    setListError(null);
    preferences.removeItem("qdrant.connection");
    setActiveId("");
    setCollections([]);
    setCollection("");
    setHealth(null);
    setConnecting(false);
    setError(null);
    setPage("points");
    querySession.current = null;
    setTemplatesOpen(false);
    if (toolView !== "cloud") setToolView("workspaceDetails");
  }

  const workspace = profile && { profile, collection, t, serverVersion: health?.version };
  /** 从当前集合的 Point 详情或分布图继续查看近邻。 */
  function openGraph(id:string,field?:string) {
    if (!queryKey) return;
    setGraphSeed({id,field,scope:queryKey});querySession.current=null;setPage("neighbors");
  }
  const matching = collections.filter((name) => name.toLocaleLowerCase().includes(collectionFilter.toLocaleLowerCase()));

  /** 覆盖前一个尚未提交的切换。调用方在同一次过渡中设置最新目标。 */
  function restoreDisplayedConnection() {
    setActiveId(activeId); setCollection(collection); setCollections(collections);
    setHealth(health); setError(error); setListError(listError); setCatalogRead(catalogRead);
    setCollectionFilter(collectionFilter); setProfileRevision(profileRevision); setSwitchReads(null);
  }

  /** 仍显示当前连接时，重新选择它或它的集合可以取消进行中的连接切换。 */
  function chooseCollection(name: string) {
    if (opening) {
      ++requestId.current;
      connectedId.current = activeId;
    }
    startSwitch(() => {
      if (opening || transitioning) { restoreDisplayedConnection(); setOpening(false); }
      if (opening) { setListing(false); setConnecting(false); }
      setSwitchReads(new SwitchReads());
      setCollection(name);
    });
  }

  /** 切换当前连接。连接失败时再次选择同一项会重试。 */
  function selectProfile(item: db.Profile) {
    if (item.id === activeId && (opening || transitioning)) chooseCollection(collection);
    else if (item.id !== activeId || (!connecting && (!health || error || listError))) void connect(item, item.id === activeId);
  }

  /** 记住侧栏宽窄，下次启动时恢复；工作区继续保留当前页面。 */
  function toggleSidebar() {
    preferences.setItem("qdrant.sidebarCollapsed", String(!sidebarCollapsed));
    setSidebarCollapsed(!sidebarCollapsed);
  }

  const sidebarAction = t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar");
  const SidebarIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  // 健康探测决定连接状态；集合列表读取失败时，错误仍在工作区提示。
  const connectionStatus = health ? "statusReady" : connecting ? "statusLoading" : error ? "statusError" : "statusIdle";

  /** 关闭设置并将焦点还给入口，方便键盘继续操作。 */
  function closeSettings() {
    setSettingsOpen(false);
    settingsButton.current?.focus({ preventScroll: true });
  }

  /** 仅由导航入口切换页面，连接和集合由侧栏选择器独立管理。 */
  function openWorkspace(tool: WorkspaceTool) {
    setSettingsOpen(false);
    setTemplatesOpen(false);
    if (tool === "workspaceDetails" && toolView !== tool && lastDetailsScope.current === detailsScope)
      setOverviewRevision((value) => value + 1);
    setToolView(tool);
  }

  /** 返回当前集合的查询编辑器，等页面重新可见后再将焦点还给模板按钮。 */
  function closeTemplates() {
    setTemplatesOpen(false);
    requestAnimationFrame(() => templatesButton.current?.focus({ preventScroll: true }));
  }

  /** 目录加载中或没有可用集合时，两个集合工作区使用同一个提示。 */
  function emptyCollection() {
    return (
      <div className="empty">
        <Database aria-hidden="true" />
        <h2>{t(!catalogRead && (connecting || listing) ? "loading" : listError ? "selectCollection" : "noCollections")}</h2>
        {(catalogRead || (!connecting && !listing)) && <button onClick={() => openWorkspace("manage")}>{t("openManagement")}</button>}
      </div>
    );
  }

  /** 渲染集合标签页。以连接及集合为 key 隔离各自的异步结果。 */
  function content(): ReactNode {
    if (!workspace) return (
      <div className="empty connect-empty">
        <div className="connect-mark" aria-hidden="true"><img src={appIcon} alt="" draggable={false} /></div>
        <h1>{t("connectDatabase")}</h1>
        {profiles.length ? <button className="primary" type="button" popoverTarget="sidebar-connections">
          <Database size={15} aria-hidden="true" />{t("selectConnection")}</button> : <>
          <p>{t("noConnections")}</p>
          <button className="primary" onClick={() => setEditing(db.newProfile())}><Plus aria-hidden="true" />{t("addConnection")}</button>
        </>}
      </div>
    );
    if (!collection) return emptyCollection();
    if (!queryVisible && cachedQuery !== queryKey) return null;
    if (page === "query") return <QueryView key={queryKey} {...workspace} library={library} session={querySession} visible={queryVisible} openGraph={openGraph}/>;
    if (page==="distribution" || page==="neighbors" || page==="recall") return toolView === "collectionQuery" && <CollectionAnalysis key={queryKey+":"+page}
      {...workspace} mode={page} seed={page==="neighbors" && graphSeed?.scope===queryKey ? graphSeed ?? undefined : undefined} openGraph={openGraph}/>;
    return <PointBrowser key={queryKey} {...workspace} openGraph={openGraph}/>;
  }

  /** 渲染选中的一级工作区。Cloud 使用独立账户，可在未连接数据库时打开。 */
  function toolContent(tool: Exclude<WorkspaceTool, "workspaceDetails" | "collectionQuery">) {
    if (tool === "cloud") return <CloudWorkspace t={t} connectionCreated={async (created) => { setProfiles(await db.profiles()); await connect(created); setToolView("workspaceDetails"); }} />;
    if (!workspace) return null;
    if (tool === "accessTokens") return <AccessTokens key={workspace.profile.id} {...workspace} collections={collections}/>;
    if (tool==="optimizationView" || tool==="quotaView") return <ResourceMonitor
      key={tool==="quotaView" ? workspace.profile.id : queryKey} {...workspace} mode={tool}/>;
    if (tool === "manage") return <CollectionManagement {...workspace} collections={collections} listing={listing}
      refresh={(created) => refreshCollections(workspace.profile.id, created)} open={(name) => { chooseCollection(name); setPage("points"); openWorkspace("collectionQuery"); }} />;
    if (tool === "cluster") return <ClusterWorkspace {...workspace} collections={collections} listing={listing} refresh={() => refreshCollections(workspace.profile.id)} />;
    if (tool === "tasks") return <TransferView {...workspace} profiles={profiles} collections={collections} listing={listing} refresh={() => refreshCollections(workspace.profile.id)} />;
    if (tool === "snapshots") return <SnapshotWorkspace {...workspace} collections={collections}
      refresh={() => refreshCollections(workspace.profile.id)} />;
    if (tool === "api") return <ApiWorkspace {...workspace} area="api" collections={collections} listing={listing} refresh={(created) => refreshCollections(workspace.profile.id, created)} />;
    return <OperationView {...workspace} area={tool}
      collections={collections} listing={listing} refresh={(created) => refreshCollections(workspace.profile.id, created)} />;
  }

  return (
    <SwitchContext.Provider value={switchReads}><Suspense fallback={null}><div className="desktop">
      <div className={sidebarCollapsed ? "shell sidebar-collapsed" : "shell"}>
        <aside className="sidebar" id="sidebar">
          <div className="product" data-tauri-drag-region>
            <img className="brand" src={appIcon} alt="" draggable={false} />
            {!sidebarCollapsed && <span className="product-name">{t("app")}</span>}
          </div>
          <div className="sidebar-resources">
            <SidebarGroup group="connections" compact={sidebarCollapsed} label={t("connections")} shortLabel={t("railConnections")}
              placeholder={t("pickerPlaceholder")} icon={<ProfileIcon icon={profile?.icon} />} current={profile?.name}>
              <div className="sidebar-heading"><h2>{t("connections")}</h2>
                <button className="icon-button" aria-label={t("addConnection")} title={t("addConnection")} onClick={(event) => {
                  dismissResourcePanel(event.currentTarget);
                  setEditing(db.newProfile());
                }}><Plus size={17} /></button>
              </div>
              <div className="side-list">
                {profiles.map((item) => (
                  <div className="connection-row" key={item.id}>
                    <button className="side-item" aria-current={item.id === activeId} onClick={(event) => {
                      dismissResourcePanel(event.currentTarget);
                      selectProfile(item);
                    }} title={item.name}><ProfileIcon icon={item.icon} size={16} /><span>{item.name}</span></button>
                    <button className="icon-button" aria-label={`${t("edit")} ${item.name}`} onClick={(event) => {
                      dismissResourcePanel(event.currentTarget);
                      setEditing(item);
                    }}><Settings2 size={15} /></button>
                  </div>
                ))}
                {!profiles.length && <p className="muted sidebar-note">{t("noConnections")}</p>}
              </div>
            </SidebarGroup>
            <SidebarGroup group="collections" compact={sidebarCollapsed} label={t("collections")} shortLabel={t("railCollections")}
              placeholder={t("pickerPlaceholder")} icon={<Database size={18} aria-hidden="true" />} current={collection}>
              <div className="sidebar-heading"><h2>{t("collections")}</h2>
                {profile && <button className="icon-button" aria-label={t("refresh")} title={t("refresh")} aria-busy={connecting || listing} aria-disabled={opening || transitioning || connecting || listing}
                  onClick={() => { if (!opening && !transitioning && !connecting && !listing) void connect(profile, true); }}><RefreshCw size={15} /></button>}
              </div>
              {profile ? <>
                <label className="sidebar-search"><Search size={15} aria-hidden="true" />
                  <input value={collectionFilter} onChange={(event) => setCollectionFilter(event.target.value)} placeholder={t("filterCollections")} aria-label={t("filterCollections")} />
                </label>
                <div className="side-list collections-list">
                  {matching.map((name) => (
                    <button key={name} className="side-item" aria-current={name === collection} title={name} onClick={(event) => {
                      dismissResourcePanel(event.currentTarget);
                      chooseCollection(name);
                    }}>
                      <Database size={14} aria-hidden="true" /><span>{name}</span>
                    </button>
                  ))}
                  {!matching.length && (catalogRead || !connecting) && <p className="muted sidebar-note">{t(collections.length ? "emptyTree" : "noCollections")}</p>}
                </div>
              </> : <p className="muted sidebar-note">{t("selectConnection")}</p>}
            </SidebarGroup>
          </div>
          <div className="tools">
            {toolGroups.map(({ title, items }) => (
              <nav key={title} aria-label={t(title)}>
                {!sidebarCollapsed && <h2>{t(title)}</h2>}
                {items.map(([area, Icon]) => (
                  <button key={area} className="side-item" disabled={area !== "cloud" && area !== "workspaceDetails" && !profile} aria-current={!settingsOpen && area === toolView}
                    title={t(area)} aria-label={t(area)} onClick={() => openWorkspace(area)}>
                    <Icon size={16} aria-hidden="true" />{!sidebarCollapsed && <span>{t(area)}</span>}
                  </button>
                ))}
              </nav>
            ))}
          </div>
          <div className="sidebar-settings">
            <button ref={settingsButton} type="button" className="side-item app-settings" aria-pressed={settingsOpen}
              title={t("settings")} aria-label={t("settings")}
              aria-controls={settingsOpen ? "app-settings" : undefined}
              onClick={() => settingsOpen ? closeSettings() : setSettingsOpen(true)}>
              <Settings size={16} aria-hidden="true" />{!sidebarCollapsed && t("settings")}
            </button>
          </div>
        </aside>
        <div className="workspace-frame" ref={workspaceFrame} key={profileRevision}>
          <div className="window-strip">
            {(opening || transitioning) && <span className="switch-pending" role="status">{t("loading")}</span>}
            <button type="button" className="icon-button sidebar-toggle" onClick={toggleSidebar} aria-label={sidebarAction}
              title={sidebarAction} aria-expanded={!sidebarCollapsed} aria-controls="sidebar"><SidebarIcon size={17} aria-hidden="true" /></button>
            <div className="window-drag" data-tauri-drag-region aria-hidden="true" />
            <WindowControls t={t} />
          </div>
          {(toolView === "workspaceDetails" || lastDetailsScope.current === detailsScope) && workspace && <main inert={opening || transitioning} hidden={settingsOpen || toolView !== "workspaceDetails"} className="workspace" aria-label={t("workspaceDetails")}>
            <ErrorNotice error={listError ?? error} t={t} />
            <header className="workhead details-heading">
              <h1>{t("workspaceDetails")}</h1>
              <button className="details-refresh" aria-busy={connecting || listing} disabled={connecting || listing}
                onClick={() => void connect(workspace.profile, true)}><RefreshCw size={15} />{t("refresh")}</button>
            </header>
            <WorkspaceOverview {...workspace} language={language} health={health} status={connectionStatus}
              busy={!catalogRead && (connecting || listing)} listFailed={!!listError} revision={overviewRevision}
              openManagement={() => openWorkspace("manage")} />
          </main>}
          <main inert={opening || transitioning} className="workspace" aria-label={t(profile ? "collectionQuery" : "workspaceDetails")}
            hidden={!queryVisible && !(toolView === "workspaceDetails" && !profile && !settingsOpen)}>
            <ErrorNotice error={listError ?? error} t={t} />
            {workspace && toolView === "collectionQuery" && (
              <CollectionHeader {...workspace}>
                  <nav className="tabs" aria-label={t("collectionQuery")}>
                    {collectionTabs.map(([view, Icon]) => <button key={view} aria-current={view === page} onClick={() => {
                      if (view !== "query") querySession.current = null;
                      if (view !== page) setGraphSeed(null);
                      setPage(view);
                    }}><Icon size={15} aria-hidden="true" />{t(view)}</button>)}
                    <span className="collection-tab-indicator" aria-hidden="true" />
                  </nav>
                  <button type="button" data-inactive={page !== "query" || undefined} ref={templatesButton} className="templates-entry" aria-label={t("templates")} title={t("templates")} onClick={() => setTemplatesOpen(true)}>
                    <BookMarked size={16} aria-hidden="true" /><span>{t("templates")}</span>
                  </button>
              </CollectionHeader>
            )}
            {content()}
          </main>
          {toolView !== "workspaceDetails" && toolView !== "collectionQuery" && <main inert={opening || transitioning} key={toolView} className="workspace tool-workspace" hidden={settingsOpen} aria-label={t(toolView)}>
            <header className="tool-heading">
              <div className="title-row"><h1>{t(toolView)}</h1>
                {toolView !== "cloud" && profile?.readOnly && <span className="tag">{t("readOnlyBadge")}</span>}</div>
              {toolView !== "cloud" && profile && <div className="breadcrumb"><ProfileIcon icon={profile.icon} size={14} /><span>{profile.name}</span></div>}
            </header>
            {toolView !== "cloud" && <ErrorNotice error={listError ?? error} t={t} />}
            {toolContent(toolView)}
          </main>}
          {templatesOpen && <main className="workspace tool-workspace" hidden={settingsOpen} aria-label={t("templates")}>
            <header className="tool-heading">
              <button type="button" className="settings-back" onClick={closeTemplates}><ArrowLeft size={16} aria-hidden="true" />{t("backToQuery")}</button>
            </header>
            <TemplateManager library={library} t={t} />
          </main>}
          {settingsOpen && <SettingsView language={language} theme={theme} t={t}
            onLanguageChange={setLanguage} onThemeChange={setTheme} onBack={closeSettings} />}
        </div>
      </div>
      <footer className="statusbar" aria-label={t("connectionStatus")}>
        <div className="status-connection" role="status" aria-atomic="true">
          {profile && <strong className="status-profile" title={profile.name}>{profile.name}</strong>}
          <span className="connection-state" data-state={connectionStatus}>
            <span className="dot" aria-hidden="true" />{t(connectionStatus)}
          </span>
        </div>
        {health && <div className="status-metrics">
          <span title={t("serverLabel")}><Database size={13} aria-hidden="true" />Qdrant {health.version}</span>
          <span className={health.grpc === false ? "grpc-unavailable" : undefined}><Network size={13} aria-hidden="true" />
            {t(health.grpc === null ? "grpcDisabled" : health.grpc ? "grpcReady" : "grpcUnavailable")}</span>
          <span title={t("restProbeTime")}><Timer size={13} aria-hidden="true" />{t("latency")} {t("duration", { ms: health.elapsedMs })}</span>
        </div>}
      </footer>
      {editing && <ConnectionDialog profile={editing} t={t} dismiss={() => setEditing(null)} saved={saved} removed={removed} />}
    </div></Suspense></SwitchContext.Provider>
  );
}

/** 连接编辑器对外暴露保存、删除和关闭事件。 */
interface ConnectionDialogProps {
  /** 原连接配置，或 ID 为空的新连接。 */
  profile: db.Profile;
  /** 当前语言。 */
  t: Translate;
  /** 关闭窗口。 */
  dismiss: () => void;
  /** 连接写入成功后更新侧栏。 */
  saved: (profile: db.Profile) => void;
  /** 本地连接删除后移除侧栏条目。 */
  removed: (id: string) => void;
}

/** 编辑、测试或移除连接。现有密钥始终由 Rust 从系统凭据读取。 */
function ConnectionDialog({ profile, t, dismiss, saved, removed }: ConnectionDialogProps) {
  const [draft, setDraft] = useState(profile);
  const [readingIcon, setReadingIcon] = useState(false);
  const [key, setKey] = useState("");
  const [replace, setReplace] = useState(!profile.id);
  const [error, setError] = useState<db.DatabaseError | null>(null);
  const [health, setHealth] = useState<db.Health | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const { confirmMutation, confirmation } = useMutationConfirmation(t);
  useEffect(() => { dialog.current?.showModal(); }, []);

  /** 修改一个表单字段，并清除对旧配置的探测结果。 */
  function change<K extends keyof db.Profile>(field: K, value: db.Profile[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
    setHealth(null);
  }

  /** 串行运行表单操作，避免测试和保存提示互相覆盖。 */
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await action(); } catch (reason) { setError(db.databaseError(reason)); }
    finally { setBusy(false); }
  }

  /** 原生表单验证通过后提交连接配置。 */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || readingIcon) return;
    void run(async () => saved(await db.saveProfile(draft, replace ? key : null)));
  }

  return (
    <dialog ref={dialog} onCancel={(event) => { event.preventDefault(); if (!busy) dismiss(); }} className="connection-dialog">
      <div className="dialog-heading"><h2>{t(profile.id ? "editConnection" : "addConnection")}</h2>
        <button className="icon-button" aria-label={t("close")} disabled={busy} onClick={dismiss}><X size={18} /></button>
      </div>
      <form className="form-grid" onSubmit={submit}>
        <label className="wide">{t("name")}<input required autoFocus value={draft.name} onChange={(event) => change("name", event.target.value)} /></label>
        <IconPicker value={draft.icon} onChange={(icon) => setDraft((current) => ({ ...current, icon }))} t={t} disabled={busy} onReading={setReadingIcon} />
        <label>{t("restUrl")}<input type="url" required value={draft.restUrl} onChange={(event) => change("restUrl", event.target.value)} /></label>
        <label>{t("grpcUrl")}<input type="url" value={draft.grpcUrl} onChange={(event) => change("grpcUrl", event.target.value)} /></label>
        <label>{t("timeoutMs")}<input type="number" required min={100} max={300000} value={draft.timeoutMs} onChange={(event) => change("timeoutMs", event.target.valueAsNumber || 0)} /></label>
        <label className="check"><input type="checkbox" checked={draft.readOnly} onChange={(event) => change("readOnly", event.target.checked)} />{t("readOnly")}</label>
        {profile.id && <label className="wide check"><input type="checkbox" checked={replace} onChange={(event) => { setReplace(event.target.checked); setHealth(null); }} />{t("replaceKey")}</label>}
        {replace && <label className="wide"><span className="field-title">{t("apiKey")}{profile.id && <HelpTip t={t} title={t("apiKey")}>{t("clearKey")}</HelpTip>}</span>
          <input type="password" autoComplete="off" value={key} onChange={(event) => { setKey(event.target.value); setHealth(null); }} />
        </label>}
        <details className="wide advanced"><summary>{t("security")}</summary><label>{t("ca")}<textarea className="code" rows={4} value={draft.caPem} onChange={(event) => change("caPem", event.target.value)} /></label></details>
        <div className="wide"><ErrorNotice error={error} t={t} />
          {health && <div className="notice success" role="status">Qdrant {health.version} · {t(health.grpc === null ? "grpcDisabled" : health.grpc ? "grpcReady" : "grpcUnavailable")} · {t("duration", { ms: health.elapsedMs })}</div>}
        </div>
        <div className="wide action-row">
          <button type="button" disabled={busy} onClick={() => void run(async () => setHealth(await db.testProfile(draft, replace ? key : null)))}>{t("test")}</button>
          {profile.id && <button type="button" className="danger" disabled={busy} onClick={async () => {
            if (await confirmMutation({ action: t("remove"), details: { name: profile.name }, consequence: "confirmRemove" })) {
              void run(async () => { await db.deleteProfile(profile.id); removed(profile.id); });
            }
          }}>{t("remove")}</button>}
          <span className="spacer" /><button type="button" disabled={busy} onClick={dismiss}>{t("cancel")}</button>
          <button type="submit" className="primary" disabled={busy || readingIcon}>{t(busy ? "loading" : "save")}</button>
        </div>
      </form>
      {confirmation}
    </dialog>
  );
}
