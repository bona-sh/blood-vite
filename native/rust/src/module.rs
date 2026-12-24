//! Reading a module: its imports, its exports and its uses of `import.meta`, with positions. It
//! does for Blood what es-module-lexer does for Vite, on oxc's syntax tree.
//!
//! All positions are bytes into the UTF-8 source, not UTF-16 units as in JavaScript.

use std::path::Path;

use arcstr::ArcStr;
use oxc::{
  allocator::Allocator,
  ast::ast::{
    ExportDefaultDeclarationKind, Expression, ImportDeclarationSpecifier, ImportExpression, ImportMeta, ImportPhase,
    Program, Statement, StaticMemberExpression,
  },
  ast_visit::{Visit, walk},
  parser::{ParseOptions, Parser, ParserReturn},
  span::{GetSpan, SourceType, Span},
  str::JSStr,
  syntax::module_record::{ExportExportName, ImportImportName, ModuleRecord},
};
use rolldown_error::{BuildDiagnostic, EventKind, Severity};

use crate::{
  diagnostics, guard,
  reply::{Reply, Status, part, words},
  text, transform,
};

const NONE: u32 = u32::MAX;

/// An import, 16 numbers:
///
/// 0 type, as es-module-lexer numbers them: 1 static, 2 dynamic, 3 `import.meta`,
///   8 `export * from`
/// 1 phase: 0 none, 1 source, 2 defer
/// 2-3 the specifier, without its quotes. In a dynamic import, the whole argument.
///   In `import.meta`, the expression itself
/// 4-5 the statement or expression
/// 6 start of the attributes (static) or the options (dynamic)
/// 7 start of the argument of a dynamic import
/// 8-9 offset and length in STRINGS of the specifier, unescaped
/// 10 flags: 1 type only, 2 the specifier is a template with `*` for each expression,
///   4 `export ... from`
/// 11-12 its first name in NAMES, and how many
/// 13-14 the property read from `import.meta`: `env` in `import.meta.env`
/// 15 unused, 0
///
/// What an import does not have is `NONE`.
const IMPORT: usize = 16;

/// A name in an import or in `export ... from`, 6 numbers: kind (1 named, 2 default,
/// 3 namespace), offset and length in STRINGS of the name in the other module, the same for the
/// name here (or for others, in an export), and 1 when it is a type.
const NAME: usize = 6;

/// An export, 12 numbers: kind (1 of this module, 2 of another, 3 `export *`), offset and length
/// in STRINGS of its name, its position, offset and length in STRINGS of the local name (or of
/// the name in the other module), its position, where the statement starts, its import (an index),
/// and 1 when it is a type. `export *` has no name, and the position of its star.
#[expect(dead_code, reason = "says what `Records::export` writes")]
const EXPORT: usize = 12;

/// A name in STRINGS.
type Str = [u32; 2];

#[derive(Default)]
struct Records {
  imports: Vec<[u32; IMPORT]>,
  names: Vec<u32>,
  exports: Vec<u32>,
  strings: Vec<u8>,
}

fn len32(len: usize) -> u32 {
  // oxc refuses sources of 4 GiB and more.
  u32::try_from(len).unwrap_or(NONE)
}

impl Records {
  fn string(&mut self, s: &str) -> Str {
    let at = len32(self.strings.len());
    self.strings.extend_from_slice(s.as_bytes());
    [at, len32(s.len())]
  }

  /// Half of a surrogate pair cannot be written as UTF-8, and is written as U+FFFD.
  fn js_string(&mut self, s: JSStr) -> Str {
    if let Some(s) = s.as_str() { self.string(s) } else { self.string(&s.display().to_string()) }
  }

  fn name(&mut self, kind: u32, there: Option<&str>, here: &str, is_type: bool) {
    let there = there.map_or([NONE, 0], |s| self.string(s));
    let here = self.string(here);
    self.names.extend([kind, there[0], there[1], here[0], here[1], u32::from(is_type)]);
  }

  fn first_name(&self) -> u32 {
    len32(self.names.len() / NAME)
  }

  fn import(&mut self, record: [u32; IMPORT]) {
    self.imports.push(record);
  }

  /// `import ... from` and `export ... from`, in the order of the source.
  fn statements(&mut self, program: &Program) {
    for statement in &program.body {
      let first = self.first_name();
      let (kind, span, source, with, phase, flags) = match statement {
        Statement::ImportDeclaration(import) => {
          for specifier in import.specifiers.iter().flatten() {
            match specifier {
              ImportDeclarationSpecifier::ImportSpecifier(s) => {
                self.name(1, Some(&s.imported.name()), &s.local.name, s.import_kind.is_type());
              }
              ImportDeclarationSpecifier::ImportDefaultSpecifier(s) => {
                self.name(2, Some("default"), &s.local.name, false);
              }
              ImportDeclarationSpecifier::ImportNamespaceSpecifier(s) => {
                self.name(3, None, &s.local.name, false);
              }
            }
          }
          let is_type = u32::from(import.import_kind.is_type());
          (1, import.span, &import.source, &import.with_clause, import.phase, is_type)
        }
        Statement::ExportFromDeclaration(export) => {
          for s in &export.specifiers {
            self.name(1, Some(&s.local.name()), &s.exported.name(), s.export_kind.is_type());
          }
          let is_type = u32::from(export.export_kind.is_type());
          (1, export.span, &export.source, &export.with_clause, None, is_type | 4)
        }
        Statement::ExportAllDeclaration(export) => {
          let is_type = u32::from(export.export_kind.is_type());
          let kind = if let Some(name) = &export.exported {
            self.name(3, None, &name.name(), false);
            1
          } else {
            8
          };
          (kind, export.span, &export.source, &export.with_clause, None, is_type | 4)
        }
        _ => continue,
      };
      let specifier = self.js_string(source.value);
      // The statement ends where its text does: es-module-lexer leaves the semicolon out.
      let end = with.as_ref().map_or(source.span.end, |w| w.span.end);
      self.import([
        kind,
        phase_number(phase),
        source.span.start + 1,
        source.span.end - 1,
        span.start,
        end,
        with.as_ref().map_or(NONE, |w| w.span.start),
        NONE,
        specifier[0],
        specifier[1],
        flags,
        first,
        self.first_name() - first,
        NONE,
        NONE,
        0,
      ]);
    }
  }

  fn meta(&mut self, meta: &ImportMeta, property: Option<(u32, u32)>) {
    let (start, end) = (meta.span.start, meta.span.end);
    let property = property.unwrap_or((NONE, NONE));
    self.import([
      3, 0, start, end, start, end, NONE, NONE, NONE, 0, 0, 0, 0, property.0, property.1, 0,
    ]);
  }

  /// Exports, in the order of the source.
  fn exports(&mut self, program: &Program, record: &ModuleRecord) {
    let source = program.source_text;
    for statement in &program.body {
      match statement {
        // `export const { a, b: [c] } = x`: oxc has listed the names.
        Statement::ExportDeclaration(export) => {
          let start = export.span.start;
          let entries = &record.local_export_entries;
          let first = entries.partition_point(|e| e.statement_span.start < start);
          for entry in entries[first..].iter().take_while(|e| e.statement_span.start == start) {
            if let ExportExportName::Name(name) = &entry.export_name {
              let name = self.placed(&name.name, name.span);
              self.export(1, name, Some(name), start, NONE, entry.is_type);
            }
          }
        }
        Statement::ExportDefaultDeclaration(export) => {
          let start = after_trivia(source, export.span.start + len32("export".len()));
          let span = Span::new(start, start + len32("default".len()));
          let name = self.placed("default", span);
          let id = match &export.declaration {
            ExportDefaultDeclarationKind::FunctionDeclaration(f) => f.id.as_ref(),
            ExportDefaultDeclarationKind::ClassDeclaration(c) => c.id.as_ref(),
            _ => None,
          };
          let local = id.map(|id| self.placed(&id.name, id.span));
          self.export(1, name, local, export.span.start, NONE, false);
        }
        // `export { a, b as c }`: of this module, or of the one that `a` was imported from.
        Statement::ExportNamedDeclaration(export) => {
          for s in &export.specifiers {
            let local = s.local.name();
            let is_type = export.export_kind.is_type() || s.export_kind.is_type();
            let name = self.placed(&s.exported.name(), s.exported.span());
            let entry = record.import_entries.iter().find(|e| e.local_name.name == local);
            let (kind, there, from) = match entry {
              None => (1, Some(self.placed(&local, s.local.span())), NONE),
              Some(entry) => {
                let there = match &entry.import_name {
                  ImportImportName::Name(n) => Some(self.placed(&n.name, n.span)),
                  ImportImportName::Default(_) => {
                    let [at, len] = self.string("default");
                    Some([at, len, NONE, NONE])
                  }
                  _ => None,
                };
                (2, there, self.import_of(entry.module_request.span))
              }
            };
            self.export(kind, name, there, export.span.start, from, is_type);
          }
        }
        Statement::ExportFromDeclaration(export) => {
          let from = self.import_of(export.source.span);
          for s in &export.specifiers {
            let is_type = export.export_kind.is_type() || s.export_kind.is_type();
            let name = self.placed(&s.exported.name(), s.exported.span());
            let there = self.placed(&s.local.name(), s.local.span());
            self.export(2, name, Some(there), export.span.start, from, is_type);
          }
        }
        Statement::ExportAllDeclaration(export) => {
          let from = self.import_of(export.source.span);
          let is_type = export.export_kind.is_type();
          let (kind, name) = if let Some(name) = &export.exported {
            (2, self.placed(&name.name(), name.span()))
          } else {
            let mut star = after_trivia(source, export.span.start + len32("export".len()));
            if is_type {
              star = after_trivia(source, star + len32("type".len()));
            }
            (3, [NONE, 0, star, star + 1])
          };
          self.export(kind, name, None, export.span.start, from, is_type);
        }
        _ => {}
      }
    }
  }

  /// A name and its position.
  fn placed(&mut self, name: &str, span: Span) -> [u32; 4] {
    let [at, len] = self.string(name);
    [at, len, span.start, span.end]
  }

  fn export(
    &mut self,
    kind: u32,
    name: [u32; 4],
    local: Option<[u32; 4]>,
    statement: u32,
    from: u32,
    is_type: bool,
  ) {
    let [at, len, start, end] = name;
    let [local_at, local_len, local_start, local_end] = local.unwrap_or([NONE, 0, NONE, NONE]);
    self.exports.extend([
      kind, at, len, start, end, local_at, local_len, local_start, local_end, statement, from,
      u32::from(is_type),
    ]);
  }

  /// The index of the static import with this specifier.
  fn import_of(&self, specifier: Span) -> u32 {
    let start = specifier.start + 1;
    self.imports.iter().position(|i| i[2] == start && i[0] != 2 && i[0] != 3).map_or(NONE, len32)
  }
}

/// The first byte from `at` on that is not white space or a comment.
fn after_trivia(source: &str, at: u32) -> u32 {
  let mut rest = &source[at as usize..];
  loop {
    rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let end = if rest.starts_with("//") {
      rest.find(['\n', '\r', '\u{2028}', '\u{2029}'])
    } else if rest.starts_with("/*") {
      rest.find("*/").map(|end| end + 2)
    } else {
      return len32(source.len() - rest.len());
    };
    rest = &rest[end.unwrap_or(rest.len())..];
  }
}

fn phase_number(phase: Option<ImportPhase>) -> u32 {
  match phase {
    None => 0,
    Some(ImportPhase::Source) => 1,
    Some(ImportPhase::Defer) => 2,
  }
}

/// Dynamic imports and `import.meta`, which can be anywhere.
impl<'a> Visit<'a> for Records {
  fn visit_import_expression(&mut self, it: &ImportExpression<'a>) {
    let mut flags = 0;
    let specifier = match &it.source {
      Expression::StringLiteral(s) => Some(self.js_string(s.value)),
      Expression::TemplateLiteral(template) => {
        flags = if template.expressions.is_empty() { 0 } else { 2 };
        let quasis = template.quasis.iter();
        let texts: Vec<_> = quasis
          .map(|q| q.value.cooked.map_or_else(|| q.value.raw.to_string(), |c| c.display().to_string()))
          .collect();
        Some(self.string(&texts.join("*")))
      }
      _ => None,
    };
    let argument = it.source.span();
    self.import([
      2,
      phase_number(it.phase),
      argument.start,
      argument.end,
      it.span.start,
      it.span.end,
      it.options.as_ref().map_or(NONE, |o| o.span().start),
      argument.start,
      specifier.map_or(NONE, |s| s[0]),
      specifier.map_or(0, |s| s[1]),
      flags,
      0,
      0,
      NONE,
      NONE,
      0,
    ]);
    walk::walk_import_expression(self, it);
  }

  fn visit_static_member_expression(&mut self, it: &StaticMemberExpression<'a>) {
    if let Expression::ImportMeta(meta) = &it.object {
      self.meta(meta, Some((it.property.span.start, it.property.span.end)));
    } else {
      walk::walk_static_member_expression(self, it);
    }
  }

  fn visit_import_meta(&mut self, it: &ImportMeta) {
    self.meta(it, None);
  }
}

fn parse<'a>(
  arena: &'a Allocator,
  source: &'a str,
  source_type: SourceType,
) -> ParserReturn<'a> {
  // The options rolldown's transform parses with.
  let options = ParseOptions {
    allow_return_outside_function: true,
    preserve_parens: false,
    ..Default::default()
  };
  Parser::new(arena, source, source_type).with_options(options).parse()
}

fn problems(name: &str, source: &str, parsed: &mut ParserReturn, cwd: &Path) -> Vec<u8> {
  if parsed.diagnostics.is_empty() {
    return Vec::new();
  }
  let all = BuildDiagnostic::from_oxc_diagnostics(
    std::mem::take(&mut parsed.diagnostics),
    &ArcStr::from(source),
    name,
    Severity::Error,
    EventKind::ParseError,
  );
  diagnostics::rolldown_to_json(&all, cwd)
}

/// The arrays of `source`, and FACTS: 1 when it has module syntax. The reply is `Refused` when
/// the parser gave up. Errors it recovered from are reported with the status `Ok`.
pub fn read(name: &str, source: &str, source_type: SourceType, cwd: &Path) -> Reply {
  let arena = Allocator::default();
  let mut parsed = parse(&arena, source, source_type);
  if parsed.fatal_error {
    let mut reply = Reply::new(Status::Refused);
    reply.texts[part::DIAGNOSTICS] = problems(name, source, &mut parsed, cwd);
    return reply;
  }
  let record = &parsed.module_record;
  let mut records = Records::default();
  records.statements(&parsed.program);
  if !record.dynamic_imports.is_empty() || !record.import_metas.is_empty() {
    records.visit_program(&parsed.program);
    records.imports.sort_by_key(|i| i[4]);
  }
  records.exports(&parsed.program, record);

  let mut reply = Reply::new(Status::Ok);
  reply.words[words::FACTS] = vec![u32::from(record.has_module_syntax)];
  reply.words[words::IMPORTS] = records.imports.into_iter().flatten().collect();
  reply.words[words::NAMES] = records.names;
  reply.words[words::EXPORTS] = records.exports;
  reply.texts[part::STRINGS] = records.strings;
  reply.texts[part::DIAGNOSTICS] = problems(name, source, &mut parsed, cwd);
  reply
}

/// The syntax tree of a source as JSON, for reading a config file without running it. It is the
/// ESTree form that `parseSync` of `rolldown/utils` returns, with type nodes when the source is
/// TypeScript, and with positions in bytes. A regular expression or a bigint is `null` in its
/// `value`, and has its text in `regex` and `bigint`.
///
/// # Safety
/// See the rules in `lib.rs`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bv_syntax_tree(
  name: *const u8,
  name_len: usize,
  source: *const u8,
  source_len: usize,
  lang: u32,
) -> u64 {
  guard(|| {
    let (name, source) = unsafe { (text(name, name_len)?, text(source, source_len)?) };
    let source_type = transform::source_type(name, lang)?;
    let arena = Allocator::default();
    let mut parsed = parse(&arena, source, source_type);
    let cwd = std::env::current_dir().unwrap_or_default();
    // Not a word of a config that does not parse can be trusted, so any error refuses it.
    if parsed.fatal_error || !parsed.diagnostics.is_empty() {
      let mut reply = Reply::new(Status::Refused);
      reply.texts[part::DIAGNOSTICS] = problems(name, source, &mut parsed, &cwd);
      return Ok(reply);
    }
    let mut reply = Reply::new(Status::Ok);
    reply.texts[part::JSON] =
      parsed.program.to_estree_json(source_type.is_typescript(), false).into_bytes();
    Ok(reply)
  })
}
