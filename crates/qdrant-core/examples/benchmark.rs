//! 在专用实例运行的吞吐与延迟对比。输出 JSON 用于保存实际测量结果。

use std::{
    io::{BufWriter, Write},
    path::Path,
    sync::{Arc, atomic::AtomicBool},
    time::Instant,
};

use qdrant_client::{Qdrant, qdrant::QueryPointsBuilder};
use qdrant_core::{Profile, Request, Session, transfer::import_jsonl};
use serde_json::{Value, json};

/// 两条测量路径共享的向量和结果数量。
const VECTOR: [f32; 8] = [0.1, 0.3, 0.4, 0.5, 0.6, 0.2, 0.1, 0.9];
/// 每次测量使用的检索并发数。
const WORKERS: usize = 8;
/// 每条路径统计的请求数。
const CALLS: usize = 512;

/// 将两种路径持有到测量结束，使连接池预热后持续复用。
struct Benchmark {
    /// 桌面实际调用的 Qdrant 会话。
    session: Arc<Session>,
    /// 官方 SDK 直连的对照会话。
    direct: Arc<Qdrant>,
    /// 已装载测试数据的集合名称。
    collection: String,
}

/// 创建测试集合，导入生成的数据并测量查询与导入并发时的延迟。
#[tokio::main]
async fn main() {
    let arguments: Vec<_> = std::env::args().collect();
    assert_eq!(arguments.get(1).map(String::as_str), Some("--disposable-instance"), "Use a disposable Qdrant instance");
    let count = arguments.get(2).map_or(1_000_000, |value| value.parse::<u64>().expect("point count"));
    let profile = Profile {
        id: String::new(), name: "benchmark".into(),
        icon: None,
        rest_url: std::env::var("QDRANT_TEST_REST").expect("QDRANT_TEST_REST"),
        grpc_url: std::env::var("QDRANT_TEST_GRPC").expect("QDRANT_TEST_GRPC"),
        timeout_ms: 60_000, ca_pem: String::new(), read_only: false,
    };
    let session = Arc::new(Session::new(&profile, "").unwrap());
    let direct = Arc::new(Qdrant::from_url(&profile.grpc_url).skip_compatibility_check().keep_alive_while_idle().build().unwrap());
    let server = session.health().await.unwrap();
    assert_eq!(server["grpc"], true);
    let collection = format!("bench_read_{}", std::process::id());
    let write_collection = format!("bench_write_{}", std::process::id());
    for name in [&collection, &write_collection] {
        // 禁用 HNSW 构建，便于明确比较两条路径的同一数据和同一精确扫描条件。
        session.execute(Request { method: "PUT".into(), path: format!("/collections/{name}"),
            body: Some(json!({"vectors":{"size":8,"distance":"Dot"}, "hnsw_config":{"m":0}, "optimizers_config":{"indexing_threshold":0}}).to_string())
        }).await.unwrap();
    }
    let files = tempfile::tempdir().unwrap();
    let sample = files.path().join("points.jsonl");
    let additional = files.path().join("additional.jsonl");
    generate(&sample, count);
    generate(&additional, (count / 10).max(1));
    let cancel = AtomicBool::new(false);
    let start = Instant::now();
    let imported = import_jsonl(&session, &collection, &sample, &cancel, |_| {}).await.unwrap();
    assert_eq!(imported.written, count);
    let import_seconds = start.elapsed().as_secs_f64();

    let first_page_start = Instant::now();
    session.interactive_read(&collection, "scroll", r#"{"limit":50,"with_payload":true,"with_vector":false}"#.into()).await.unwrap();
    let first_page_ms = first_page_start.elapsed().as_secs_f64() * 1000.0;
    let bench = Arc::new(Benchmark { session: Arc::clone(&session), direct, collection });
    for direct in [true, false] {
        for _ in 0..32 { bench.query(direct).await.unwrap(); }
    }
    let sdk = measure(Arc::clone(&bench), true).await;
    let desktop = measure(Arc::clone(&bench), false).await;
    let (overlap, written) = tokio::join!(
        measure(bench, false),
        import_jsonl(&session, &write_collection, &additional, &cancel, |_| {}),
    );
    let written = written.unwrap();
    assert_eq!(written.written, (count / 10).max(1));
    let report = json!({
        "server": server["version"], "points": count, "dimensions": VECTOR.len(),
        "searchMode": "HNSW disabled / exact scan", "concurrency": WORKERS, "callsPerRun": CALLS,
        "firstDataPageMs": first_page_ms, "importSeconds": import_seconds,
        "importPointsPerSecond": count as f64 / import_seconds, "overlapImported": written.written,
        "sdk": sdk, "desktopCore": desktop, "desktopCoreDuringImport": overlap, "peakProcessKiB": peak_memory()
    });
    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}

/// 确定性生成数据，避免随机种子导致对照报告无法复现。
fn generate(path: &Path, count: u64) {
    let mut output = BufWriter::new(std::fs::File::create(path).unwrap());
    for id in 0..count {
        let values: Vec<f32> = (0..8).map(|column| ((id.wrapping_mul(97 + column) + column * 17) % 1009) as f32 / 1009.0).collect();
        serde_json::to_writer(&mut output, &json!({"id":id,"vector":values,"payload":{"category":id % 37}})).unwrap();
        output.write_all(b"\n").unwrap();
    }
    output.flush().unwrap();
}

impl Benchmark {
    /// 执行同样的 Top-10 查询，使用两种待比较的入口。
    async fn query(&self, direct: bool) -> Result<(), String> {
        if direct {
            self.direct.query(QueryPointsBuilder::new(&self.collection).query(VECTOR.to_vec())
                .limit(10).with_payload(true).with_vectors(false)).await.map_err(|err| err.to_string())?;
        } else {
            let body = json!({"query":VECTOR,"limit":10,"with_payload":true,"with_vector":false}).to_string();
            self.session.interactive_read(&self.collection, "query", body).await.map_err(|err| err.detail)?;
        }
        Ok(())
    }
}

/// 并发执行固定数量查询，计算客户端观察到的延迟分位数和失败计数。
async fn measure(bench: Arc<Benchmark>, direct: bool) -> Value {
    let start = Instant::now();
    let mut workers = tokio::task::JoinSet::new();
    for _ in 0..WORKERS {
        let target = Arc::clone(&bench);
        workers.spawn(async move {
            let mut durations = Vec::with_capacity(CALLS / WORKERS);
            let mut failures = 0;
            for _ in 0..CALLS / WORKERS {
                let begin = Instant::now();
                match target.query(direct).await {
                    Ok(()) => durations.push(begin.elapsed().as_secs_f64() * 1000.0),
                    Err(_) => failures += 1,
                }
            }
            (durations, failures)
        });
    }
    let mut durations = Vec::with_capacity(CALLS);
    let mut failures = 0;
    while let Some(joined) = workers.join_next().await {
        let (samples, count) = joined.unwrap();
        durations.extend(samples);
        failures += count;
    }
    durations.sort_by(f64::total_cmp);
    let percentile = |q: f64| durations.get((durations.len() as f64 * q).ceil() as usize - 1).copied();
    json!({
        "qps": durations.len() as f64 / start.elapsed().as_secs_f64(), "failures": failures,
        "p50Ms": if durations.is_empty() { None } else { percentile(0.50) },
        "p95Ms": if durations.is_empty() { None } else { percentile(0.95) },
        "p99Ms": if durations.is_empty() { None } else { percentile(0.99) }
    })
}

/// 读取 Linux 进程峰值驻留内存，没有这个系统数据时返回空值。
fn peak_memory() -> Option<u64> {
    std::fs::read_to_string("/proc/self/status").ok()?.lines().find_map(|line| {
        line.strip_prefix("VmHWM:")?.split_whitespace().next()?.parse().ok()
    })
}
