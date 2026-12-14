import { useState, type ComponentProps } from "react";
import { DatasetExamples } from "./sample-datasets";
import { OfficialDatasets } from "./official-datasets";
import { InteractiveTutorial } from "./tutorials";

/** 示例入口保留合成数据，并提供真实数据集与可执行教程。 */
export function ExamplesWorkspace(props: ComponentProps<typeof DatasetExamples>) {
  const [tab, setTab] = useState<"synthetic" | "official" | "tutorials">("official");
  return <section className="examples-workspace"><nav className="tabs" aria-label={props.t("examples")}>
    <button type="button" aria-current={tab === "official"} onClick={() => setTab("official")}>{props.t("officialDatasets")}</button>
    <button type="button" aria-current={tab === "synthetic"} onClick={() => setTab("synthetic")}>{props.t("syntheticDatasets")}</button>
    <button type="button" aria-current={tab === "tutorials"} onClick={() => setTab("tutorials")}>{props.t("interactiveTutorials")}</button>
  </nav>{tab === "official" ? <OfficialDatasets {...props} /> : tab === "synthetic" ? <DatasetExamples {...props} /> : <InteractiveTutorial {...props} official={() => setTab("official")} />}</section>;
}
