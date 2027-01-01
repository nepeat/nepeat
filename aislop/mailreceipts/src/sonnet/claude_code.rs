//! Claude Code with a subscription, for when the API is not wanted. It gets no tools, no MCP servers, no settings and an
//! empty folder.

use super::{Failure, Item, Reply, SYSTEM, question, schema};
use crate::process;
use anyhow::{Context, Result, ensure};
use regex::Regex;
use serde_json::Value;
use std::{process::Command, sync::LazyLock, time::Duration};

pub struct ClaudeCode;

/// Without any variable that could send the request, or its bill, somewhere else.
fn claude() -> Command {
    static OTHER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new("^(ANTHROPIC|CLAUDE|AWS_|GOOGLE_|VERTEX|CLOUD_ML)").unwrap());
    let mut command = Command::new("claude");
    for (name, _) in std::env::vars_os() {
        if OTHER.is_match(&name.to_string_lossy()) {
            command.env_remove(name);
        }
    }
    command
}

/// The kind of subscription, or an error when Claude Code would bill anything else.
pub fn signed_in() -> Result<String> {
    let done = process::run(claude().args(["auth", "status"]), b"", Duration::from_secs(60))?;
    subscription(&serde_json::from_slice(&done.out).context("Claude Code did not say how it is signed in")?)
}

pub fn subscription(status: &Value) -> Result<String> {
    ensure!(status["loggedIn"] == true, "Claude Code is not signed in");
    let other = status
        .get("apiKeySource")
        .is_some_and(|key| !key.is_null() && key != "");
    ensure!(
        status["authMethod"] == "claude.ai" && status["apiProvider"] == "firstParty" && !other,
        "Claude Code is not signed in with a subscription"
    );
    let kind = status["subscriptionType"].as_str().filter(|kind| !kind.is_empty());
    Ok(kind.context("Claude Code names no subscription")?.to_owned())
}

impl super::Route for ClaudeCode {
    fn ask(&self, batch: &[Item]) -> Result<Reply, Failure> {
        static LIMIT: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)limit|resets|overloaded|\b429\b|\b529\b").unwrap());
        let fail = |error: anyhow::Error| Failure::Unavailable(error.to_string());
        let empty = tempfile::Builder::new()
            .prefix("mailreceipts-claude-")
            .tempdir()
            .map_err(|error| fail(error.into()))?;
        let schema = schema().to_string();
        let mut command = claude();
        command.current_dir(empty.path()).args([
            "-p",
            "--model",
            "sonnet",
            "--output-format",
            "json",
            "--tools",
            "",
            "--strict-mcp-config",
            "--mcp-config",
            r#"{"mcpServers":{}}"#,
            "--setting-sources",
            "",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--system-prompt",
            SYSTEM,
            "--json-schema",
            &schema,
        ]);
        let question = question(batch).map_err(fail)?;
        let done = process::run(&mut command, question.as_bytes(), Duration::from_secs(600)).map_err(fail)?;
        let reply: Value = serde_json::from_slice(&done.out).unwrap_or_default();
        if reply.is_null() || reply["is_error"] == true {
            let said = match reply["result"].as_str() {
                Some(said) => said.to_owned(),
                None => String::from_utf8_lossy(&[done.out, done.err].concat()).into_owned(),
            };
            return Err(if LIMIT.is_match(&said) {
                Failure::Limited
            } else {
                Failure::Unavailable("Claude Code gave an error instead of an answer".into())
            });
        }
        let models = reply["modelUsage"]
            .as_object()
            .into_iter()
            .flat_map(|models| models.keys());
        let model = models.into_iter().find(|name| name.contains("sonnet"));
        Ok(Reply::new(
            &reply["structured_output"],
            model.map_or("sonnet".into(), String::clone),
        ))
    }
}
