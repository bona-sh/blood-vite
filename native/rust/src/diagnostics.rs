//! Errors and warnings as JSON: `[{severity, code, message, id, plugin, exporter, loc, pos,
//! frame}]`, the fields rolldown's npm package puts on its errors.
//!
//! The conversion follows `to_binding_error` in rolldown v1.5.1
//! (crates/rolldown_binding/src/types/binding_outputs.rs, MIT, copyright VoidZero Inc.).

use std::path::Path;

use rolldown_error::{BuildDiagnostic, DiagnosticOptions, Severity};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
  severity: &'static str,
  code: String,
  message: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  id: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  plugin: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  exporter: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  loc: Option<Loc>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pos: Option<usize>,
  #[serde(skip_serializing_if = "Option::is_none")]
  frame: Option<String>,
}

#[derive(Serialize)]
pub struct Loc {
  #[serde(skip_serializing_if = "Option::is_none")]
  pub file: Option<String>,
  pub line: usize,
  pub column: usize,
}

impl Problem {
  pub fn new(severity: &'static str, code: &str, message: String, loc: Option<Loc>) -> Self {
    Self {
      severity,
      code: code.to_string(),
      message,
      id: loc.as_ref().and_then(|l| l.file.clone()),
      plugin: None,
      exporter: None,
      loc,
      pos: None,
      frame: None,
    }
  }

  fn from_rolldown(diagnostic: &BuildDiagnostic, cwd: &Path) -> Self {
    let shown = diagnostic.to_diagnostic_with(&DiagnosticOptions { cwd: cwd.to_path_buf() });
    let at = shown.get_primary_location();
    Self {
      severity: if diagnostic.severity() == Severity::Error { "error" } else { "warning" },
      code: diagnostic.kind().to_string(),
      message: shown.to_stderr_string(),
      id: diagnostic.id(),
      plugin: diagnostic.plugin(),
      exporter: diagnostic.exporter(),
      frame: at.as_ref().and_then(|&(_, line, column, _)| shown.frame(line, column)),
      pos: at.as_ref().map(|at| at.3),
      loc: at.map(|(_, line, column, _)| Loc { file: diagnostic.id(), line, column }),
    }
  }
}

/// Empty when there is nothing to report, so that the common case costs nothing.
pub fn to_json(problems: &[Problem]) -> Vec<u8> {
  if problems.is_empty() { Vec::new() } else { serde_json::to_vec(problems).unwrap_or_default() }
}

pub fn rolldown_to_json<'a>(
  diagnostics: impl IntoIterator<Item = &'a BuildDiagnostic>,
  cwd: &Path,
) -> Vec<u8> {
  let all: Vec<_> = diagnostics.into_iter().map(|d| Problem::from_rolldown(d, cwd)).collect();
  to_json(&all)
}
