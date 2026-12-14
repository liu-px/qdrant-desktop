//! CSV 与 Parquet 的字段映射。向量及 Payload 的 JSON 文本可完整往返。

use std::{
    fs::File,
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use arrow_array::{RecordBatch, StringArray};
use arrow_json::LineDelimitedWriter;
use arrow_schema::{DataType, Field, Schema};
use parquet::arrow::{ArrowWriter, arrow_reader::ParquetRecordBatchReaderBuilder};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{AppError, ErrorCode};

/// 文件选项，决定使用哪种数据编码。
#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    /// 每行一个 JSON 对象。
    #[default]
    Jsonl,
    /// 带表头的 UTF-8 CSV。
    Csv,
    /// Apache Parquet 列式文件。
    Parquet,
}

/// 文件列映射到 Qdrant 点字段。
#[derive(Deserialize)]
pub struct FieldMapping {
    /// 点 ID 的列名。接受整数或 UUID。
    pub id: String,
    /// 存放向量数组、命名向量对象或其 JSON 表示的列名。
    pub vector: String,
    /// 存放 Payload 对象或其 JSON 表示的列名，留空表示跳过。
    pub payload: String,
}

/// 使用工作台导出文件的列名作为默认映射。
impl Default for FieldMapping {
    fn default() -> Self {
        Self {
            id: "id".into(),
            vector: "vector".into(),
            payload: "payload".into(),
        }
    }
}

/// 以固定大小的块读取映射列，写入临时 JSONL。无效记录以原顺序写入便于定位。
pub fn normalize(
    format: Format,
    path: &Path,
    mapping: &FieldMapping,
    output: File,
    cancelled: &AtomicBool,
) -> Result<(), AppError> {
    let input = File::open(path).map_err(local)?;
    let mut writer = BufWriter::new(output);
    visit_records(format, input, mapping, cancelled, |value| {
        serde_json::to_writer(&mut writer, &value).map_err(local)?;
        writer.write_all(b"\n").map_err(local)?;
        Ok(true)
    })?;
    writer.flush().map_err(local)
}

/// 从导入文件读取有限样本，并返回映射得到的 Point JSON 供用户验证。
pub fn preview(
    format: Format,
    path: &Path,
    mapping: &FieldMapping,
) -> Result<Vec<Value>, AppError> {
    let input = File::open(path).map_err(local)?;
    let mut sample = Vec::with_capacity(5);
    visit_records(format, input, mapping, &AtomicBool::new(false), |point| {
        sample.push(point);
        Ok(sample.len() < 5)
    })?;
    Ok(sample)
}

/// 从已导出的 JSONL 流式生成 CSV 或 Parquet。已有文件保留。
pub fn encode(
    format: Format,
    input: File,
    path: &Path,
    cancelled: &AtomicBool,
) -> Result<(), AppError> {
    let parent = path
        .parent()
        .filter(|_| path.is_absolute())
        .ok_or_else(|| invalid("choose an absolute path"))?;
    let output = tempfile::NamedTempFile::new_in(parent).map_err(local)?;
    match format {
        Format::Jsonl => return Err(invalid("JSONL uses the direct export path")),
        Format::Csv => {
            let mut writer = csv::Writer::from_writer(output.reopen().map_err(local)?);
            writer
                .write_record(["id", "vector", "payload"])
                .map_err(local)?;
            visit_records(
                Format::Jsonl,
                input,
                &FieldMapping::default(),
                cancelled,
                |value| {
                    let strings = columns(&value);
                    writer.write_record(strings).map_err(local)?;
                    Ok(true)
                },
            )?;
            writer.flush().map_err(local)?;
        }
        Format::Parquet => {
            let schema = Arc::new(Schema::new(vec![
                Field::new("id", DataType::Utf8, false),
                Field::new("vector", DataType::Utf8, false),
                Field::new("payload", DataType::Utf8, false),
            ]));
            let mut writer =
                ArrowWriter::try_new(output.reopen().map_err(local)?, schema.clone(), None)
                    .map_err(local)?;
            let mut rows = Vec::with_capacity(128);
            visit_records(
                Format::Jsonl,
                input,
                &FieldMapping::default(),
                cancelled,
                |value| {
                    rows.push(columns(&value));
                    if rows.len() == 128 {
                        write_parquet_batch(&mut writer, &schema, &mut rows)?;
                    }
                    Ok(true)
                },
            )?;
            write_parquet_batch(&mut writer, &schema, &mut rows)?;
            writer.close().map_err(local)?;
        }
    }
    if !cancelled.load(Ordering::Relaxed) {
        output.as_file().sync_all().map_err(local)?;
        output.persist_noclobber(path).map_err(local)?;
    }
    Ok(())
}

/// 读取一种文件格式，逐条交给后续步骤。返回 false 表示样本已经足够。
fn visit_records(
    format: Format,
    input: File,
    mapping: &FieldMapping,
    cancelled: &AtomicBool,
    mut visit: impl FnMut(Value) -> Result<bool, AppError>,
) -> Result<(), AppError> {
    match format {
        Format::Jsonl => {
            for line in BufReader::new(input).lines() {
                if cancelled.load(Ordering::Relaxed) {
                    break;
                }
                let line = line.map_err(local)?;
                if line.trim().is_empty() {
                    continue;
                }
                let row: Value = serde_json::from_str(&line).map_err(invalid)?;
                if !visit(row)? {
                    break;
                }
            }
        }
        Format::Csv => {
            let mut reader = csv::ReaderBuilder::new().from_reader(input);
            let headers = reader.headers().map_err(invalid)?.clone();
            let names = headers.iter().map(str::to_owned).collect::<Vec<_>>();
            check_mapping(&names, mapping)?;
            for record in reader.records() {
                if cancelled.load(Ordering::Relaxed) {
                    break;
                }
                let row = match record {
                    Ok(record) => names
                        .iter()
                        .zip(record.iter())
                        .map(|(name, field)| (name.clone(), Value::String(field.to_owned())))
                        .collect(),
                    Err(error) => {
                        Map::from_iter([("error".into(), Value::String(error.to_string()))])
                    }
                };
                if !visit(mapped(row, mapping))? {
                    break;
                }
            }
        }
        Format::Parquet => {
            let builder = ParquetRecordBatchReaderBuilder::try_new(input).map_err(invalid)?;
            let names = builder
                .schema()
                .fields()
                .iter()
                .map(|field| field.name().clone())
                .collect::<Vec<_>>();
            check_mapping(&names, mapping)?;
            let reader = builder.with_batch_size(64).build().map_err(invalid)?;
            'batches: for batch in reader {
                if cancelled.load(Ordering::Relaxed) {
                    break;
                }
                let batch = batch.map_err(invalid)?;
                let mut jsonl = LineDelimitedWriter::new(Vec::new());
                jsonl.write(&batch).map_err(invalid)?;
                jsonl.finish().map_err(invalid)?;
                let bytes = jsonl.into_inner();
                for line in bytes
                    .split(|byte| *byte == b'\n')
                    .filter(|line| !line.is_empty())
                {
                    let row = serde_json::from_slice(line).map_err(invalid)?;
                    if cancelled.load(Ordering::Relaxed) || !visit(mapped(row, mapping))? {
                        break 'batches;
                    }
                }
            }
        }
    }
    Ok(())
}

/// 确保用户选择的列确实存在，避免把列名拼写错误误判成整批坏数据。
fn check_mapping(names: &[String], mapping: &FieldMapping) -> Result<(), AppError> {
    for name in [&mapping.id, &mapping.vector, &mapping.payload] {
        if name.is_empty() && name == &mapping.payload {
            continue;
        }
        if !names.contains(name) {
            return Err(invalid(format!("missing file column: {name}")));
        }
    }
    if mapping.id.is_empty() || mapping.vector.is_empty() {
        return Err(invalid("id and vector mappings are required"));
    }
    Ok(())
}

/// 将指定列移到 Qdrant 的字段名，并将文本列中的 JSON 还原成原始类型。
fn mapped(mut row: Map<String, Value>, mapping: &FieldMapping) -> Value {
    let id = match row.remove(&mapping.id).unwrap_or_default() {
        Value::String(text) => text
            .parse::<u64>()
            .map_or(Value::String(text), |number| json!(number)),
        value => value,
    };
    let vector = decode_column(row.remove(&mapping.vector));
    let payload = decode_column(row.remove(&mapping.payload));
    if id.is_null() || vector.is_null() {
        return json!({"error": row.remove("error").unwrap_or_else(|| json!("missing id or vector"))});
    }
    let mut result = json!({"id": id, "vector": vector});
    if !payload.is_null() {
        result["payload"] = payload;
    }
    result
}

/// 转换 CSV 和文本 Parquet 列，原生 Parquet 结构直接使用。
fn decode_column(value: Option<Value>) -> Value {
    match value {
        Some(Value::String(text)) => {
            serde_json::from_str(text.trim()).unwrap_or(Value::String(text))
        }
        Some(value) => value,
        None => Value::Null,
    }
}

/// 用 JSON 文本列保留数值精度及稀疏、多向量和 Payload 的原有结构。
fn columns(value: &Value) -> [String; 3] {
    [
        value["id"]
            .as_str()
            .map_or_else(|| value["id"].to_string(), str::to_owned),
        value["vector"].to_string(),
        value["payload"].to_string(),
    ]
}

/// 写入一批 Arrow 记录，然后释放行缓存。
fn write_parquet_batch(
    writer: &mut ArrowWriter<File>,
    schema: &Arc<Schema>,
    rows: &mut Vec<[String; 3]>,
) -> Result<(), AppError> {
    if rows.is_empty() {
        return Ok(());
    }
    let arrays = (0..3)
        .map(|column| {
            Arc::new(StringArray::from_iter_values(
                rows.iter().map(|row| row[column].as_str()),
            )) as arrow_array::ArrayRef
        })
        .collect();
    let batch = RecordBatch::try_new(schema.clone(), arrays).map_err(local)?;
    writer.write(&batch).map_err(local)?;
    writer.flush().map_err(local)?;
    rows.clear();
    Ok(())
}

/// 报告不合法的输入文件或列映射。
fn invalid(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::InvalidInput, error.to_string())
}

/// 报告文件创建、写入或读取失败。
fn local(error: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::Local, error.to_string())
}
