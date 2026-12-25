//! Web research for character generation. Searches Wikipedia and the open
//! web, extracts readable text from the best pages and returns a Markdown
//! dossier with its sources so the creator agent can fill a character from
//! facts instead of guessing.

use std::sync::OnceLock;

use lettuce_contracts::{self as dto, ApiError, ApiErrorCode};
use lettuce_network::{BulkHttpClient, JsonAuth, JsonQueryParameter, JsonStaticHeader};
use regex::Regex;

use crate::api::ApiContext;
use crate::api::error::{api_error, invalid_field};

const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX_QUERY_CHARS: usize = 200;
const MAX_CONTEXT_CHARS: usize = 300;
const MAX_SOURCES: usize = 5;
const MAX_EXCERPT_CHARS: usize = 2400;
const MAX_DOSSIER_CHARS: usize = 12000;

/// Looks up internet sources about the requested topic and returns them as a
/// dossier. A search that finds nothing returns an empty source list instead
/// of failing, so the caller can say so; only a broken request is an error.
pub async fn web_research(
    context: &ApiContext,
    request: dto::WebResearchRequest,
) -> Result<dto::WebResearchResult, ApiError> {
    let query = request.query.trim().to_owned();
    if query.is_empty() {
        return Err(invalid_field("query", "the research query is blank"));
    }
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err(invalid_field("query", "the research query is too long"));
    }
    let context_note = request
        .context
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| truncate_chars(value, MAX_CONTEXT_CHARS));
    let mut term = query.clone();
    if let Some(extra) = &context_note {
        term.push(' ');
        term.push_str(extra);
    }
    let language = wikipedia_language(request.language.as_deref());
    let tls = context
        .backend()
        .tls_policy()
        .map_err(|error| api_error(ApiErrorCode::Internal, error.to_string()))?;
    let client = BulkHttpClient::with_tls(&tls)
        .map_err(|error| api_error(ApiErrorCode::Unavailable, error.to_string()))?;
    let mut sources: Vec<dto::WebResearchSource> = Vec::new();
    wikipedia_sources(&client, &language, &term, &mut sources).await;
    if language != "en" && sources.is_empty() {
        wikipedia_sources(&client, "en", &term, &mut sources).await;
    }
    web_sources(&client, &term, &mut sources).await;
    sources.truncate(MAX_SOURCES);
    let dossier = build_dossier(&query, context_note.as_deref(), &sources);
    Ok(dto::WebResearchResult {
        query,
        dossier,
        sources,
    })
}

fn wikipedia_language(requested: Option<&str>) -> String {
    let candidate = requested
        .unwrap_or("en")
        .trim()
        .split(['-', '_'])
        .next()
        .unwrap_or("en")
        .to_ascii_lowercase();
    if (2..=12).contains(&candidate.len())
        && candidate.bytes().all(|byte| byte.is_ascii_lowercase())
    {
        candidate
    } else {
        "en".to_owned()
    }
}

fn static_headers(accept: &'static str) -> [JsonStaticHeader; 2] {
    [
        JsonStaticHeader {
            name: "user-agent",
            value: USER_AGENT,
        },
        JsonStaticHeader {
            name: "accept",
            value: accept,
        },
    ]
}

async fn wikipedia_sources(
    client: &BulkHttpClient,
    language: &str,
    term: &str,
    sources: &mut Vec<dto::WebResearchSource>,
) {
    if sources.len() >= MAX_SOURCES {
        return;
    }
    let endpoint = format!("https://{language}.wikipedia.org");
    let headers = static_headers("application/json");
    let query = [
        JsonQueryParameter {
            name: "action",
            value: "query",
        },
        JsonQueryParameter {
            name: "generator",
            value: "search",
        },
        JsonQueryParameter {
            name: "gsrsearch",
            value: term,
        },
        JsonQueryParameter {
            name: "gsrlimit",
            value: "3",
        },
        JsonQueryParameter {
            name: "prop",
            value: "extracts|info",
        },
        JsonQueryParameter {
            name: "inprop",
            value: "url",
        },
        JsonQueryParameter {
            name: "explaintext",
            value: "1",
        },
        JsonQueryParameter {
            name: "exchars",
            value: "2200",
        },
        JsonQueryParameter {
            name: "exlimit",
            value: "3",
        },
        JsonQueryParameter {
            name: "redirects",
            value: "1",
        },
        JsonQueryParameter {
            name: "format",
            value: "json",
        },
    ];
    let response = match client
        .get(
            &endpoint,
            "/w/api.php",
            &query,
            &headers,
            JsonAuth::None,
            Vec::new(),
            false,
        )
        .await
    {
        Ok(response) => response,
        Err(error) => {
            tracing::debug!(%error, "the Wikipedia search could not be sent");
            return;
        }
    };
    if response.status != 200 {
        return;
    }
    let Ok(parsed) = serde_json::from_slice::<serde_json::Value>(&response.body) else {
        return;
    };
    let mut pages = parsed
        .get("query")
        .and_then(|value| value.get("pages"))
        .and_then(serde_json::Value::as_object)
        .map(|pages| pages.values().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    pages.sort_by_key(|page| {
        page.get("index")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(u64::MAX)
    });
    for page in pages {
        if sources.len() >= MAX_SOURCES {
            break;
        }
        let Some(title) = page.get("title").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let Some(extract) = page.get("extract").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let excerpt = truncate_chars(&collapse_whitespace(extract), MAX_EXCERPT_CHARS);
        if excerpt.is_empty() {
            continue;
        }
        let url = page
            .get("fullurl")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                format!(
                    "https://{language}.wikipedia.org/wiki/{}",
                    title.replace(' ', "_")
                )
            });
        push_source(
            sources,
            dto::WebResearchSource {
                title: title.to_owned(),
                url,
                snippet: String::new(),
                excerpt,
            },
        );
    }
}

struct SearchHit {
    title: String,
    url: String,
    snippet: String,
}

async fn web_sources(
    client: &BulkHttpClient,
    term: &str,
    sources: &mut Vec<dto::WebResearchSource>,
) {
    if sources.len() >= MAX_SOURCES {
        return;
    }
    let headers = static_headers("text/html,application/xhtml+xml");
    let query = [JsonQueryParameter {
        name: "q",
        value: term,
    }];
    let response = match client
        .get(
            "https://html.duckduckgo.com",
            "/html/",
            &query,
            &headers,
            JsonAuth::None,
            Vec::new(),
            false,
        )
        .await
    {
        Ok(response) => response,
        Err(error) => {
            tracing::debug!(%error, "the web search could not be sent");
            return;
        }
    };
    if response.status != 200 {
        return;
    }
    let html = String::from_utf8_lossy(&response.body);
    for hit in parse_duckduckgo_results(&html) {
        if sources.len() >= MAX_SOURCES {
            break;
        }
        if sources.iter().any(|existing| existing.url == hit.url) {
            continue;
        }
        let page = match client.fetch_url(&hit.url).await {
            Ok(page) if page.status == 200 => Some(String::from_utf8_lossy(&page.body).into_owned()),
            _ => None,
        };
        let excerpt = page.as_deref().map(extract_page_text).unwrap_or_default();
        push_source(
            sources,
            dto::WebResearchSource {
                title: hit.title,
                url: hit.url,
                snippet: hit.snippet,
                excerpt,
            },
        );
    }
}

fn push_source(sources: &mut Vec<dto::WebResearchSource>, source: dto::WebResearchSource) {
    if source.url.is_empty()
        || sources
            .iter()
            .any(|existing| existing.url == source.url)
    {
        return;
    }
    sources.push(source);
}

fn anchor_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?is)<a\b([^>]*)>(.*?)</a>").expect("anchor regex"))
}

fn href_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r#"(?i)href\s*=\s*"([^"]*)""#).expect("href regex"))
}

fn strip_tags_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?s)<[^>]*>").expect("tag regex"))
}

fn page_noise_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"(?is)<(?:script|style|noscript|svg|template|iframe|head)\b[^>]*>.*?</[a-z]+>")
            .expect("noise regex")
    })
}

fn comment_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?s)<!--.*?-->").expect("comment regex"))
}

/// Reads the result links and snippets out of a DuckDuckGo HTML results page.
fn parse_duckduckgo_results(html: &str) -> Vec<SearchHit> {
    let mut hits: Vec<SearchHit> = Vec::new();
    for captures in anchor_regex().captures_iter(html) {
        let attributes = captures.get(1).map_or("", |value| value.as_str());
        let body = captures.get(2).map_or("", |value| value.as_str());
        if attributes.contains("result__a") {
            let Some(href) = href_regex()
                .captures(attributes)
                .and_then(|captures| captures.get(1))
                .map(|value| value.as_str())
            else {
                continue;
            };
            let Some(url) = result_url(href) else {
                continue;
            };
            let title = html_clean(body);
            if title.is_empty() {
                continue;
            }
            hits.push(SearchHit {
                title,
                url,
                snippet: String::new(),
            });
        } else if attributes.contains("result__snippet") {
            if let Some(last) = hits.last_mut() {
                if last.snippet.is_empty() {
                    last.snippet = html_clean(body);
                }
            }
        }
    }
    hits
}

/// Turns a DuckDuckGo result href into the page address it points at.
fn result_url(href: &str) -> Option<String> {
    let decoded = decode_entities(href);
    let target = if let Some(index) = decoded.find("uddg=") {
        let rest = &decoded[index + 5..];
        let value = rest.split('&').next().unwrap_or(rest);
        percent_decode(value)
    } else if let Some(rest) = decoded.strip_prefix("//") {
        format!("https://{rest}")
    } else if decoded.starts_with("http://") || decoded.starts_with("https://") {
        decoded
    } else {
        return None;
    };
    if !(target.starts_with("http://") || target.starts_with("https://")) {
        return None;
    }
    let lower = target.to_ascii_lowercase();
    if lower.contains("//duckduckgo.com") || lower.contains("//www.duckduckgo.com") {
        return None;
    }
    Some(target)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex_value(bytes[index + 1]), hex_value(bytes[index + 2])) {
                out.push(high * 16 + low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn entity_char(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => {
            let code = if let Some(hex) = entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
            {
                u32::from_str_radix(hex, 16).ok()?
            } else if let Some(decimal) = entity.strip_prefix('#') {
                decimal.parse::<u32>().ok()?
            } else {
                return None;
            };
            char::from_u32(code)
        }
    }
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('&') {
        out.push_str(&rest[..index]);
        let after = &rest[index..];
        let window_end = after
            .char_indices()
            .nth(12)
            .map_or(after.len(), |(offset, _)| offset);
        let window = &after[..window_end];
        if let Some(end) = window.find(';') {
            if let Some(decoded) = entity_char(&after[1..end]) {
                out.push(decoded);
                rest = &after[end + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &after[1..];
    }
    out.push_str(rest);
    out
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    text.chars().take(limit).collect::<String>().trim_end().to_owned()
}

fn html_clean(fragment: &str) -> String {
    let without_tags = strip_tags_regex().replace_all(fragment, " ");
    collapse_whitespace(&decode_entities(&without_tags))
}

/// Extracts the readable text of a full HTML page, without scripts and chrome.
fn extract_page_text(html: &str) -> String {
    let without_noise = page_noise_regex().replace_all(html, " ");
    let without_comments = comment_regex().replace_all(&without_noise, " ");
    let without_tags = strip_tags_regex().replace_all(&without_comments, " ");
    let text = collapse_whitespace(&decode_entities(&without_tags));
    truncate_chars(&text, MAX_EXCERPT_CHARS)
}

fn build_dossier(
    query: &str,
    context_note: Option<&str>,
    sources: &[dto::WebResearchSource],
) -> String {
    let mut dossier = String::from("# Web research dossier\n\n");
    dossier.push_str(&format!("Topic: {query}\n"));
    if let Some(extra) = context_note {
        dossier.push_str(&format!("Extra context: {extra}\n"));
    }
    if sources.is_empty() {
        dossier.push_str("\nNo sources were found.\n");
        return dossier;
    }
    dossier.push_str(
        "\nUse only facts from the sources below. When a fact is not in them, do not invent it: leave it out or mark it unknown. Mention the source numbers you used in parentheses.\n",
    );
    for (index, source) in sources.iter().enumerate() {
        let body = if source.excerpt.is_empty() {
            source.snippet.as_str()
        } else {
            source.excerpt.as_str()
        };
        let block = format!(
            "\n## Source [{}]: {}\nURL: {}\n{}\n",
            index + 1,
            source.title,
            source.url,
            body
        );
        if dossier.chars().count() + block.chars().count() > MAX_DOSSIER_CHARS {
            break;
        }
        dossier.push_str(&block);
    }
    dossier
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_duckduckgo_links_and_snippets() {
        let html = r#"
            <div class="result results_links">
              <h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FGandalf&amp;rut=abc">Gandalf - Wikipedia</a></h2>
              <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FGandalf">Gandalf is a <b>wizard</b> in Middle-earth.</a>
            </div>
            <div class="result results_links">
              <h2><a rel="nofollow" class="result__a" href="https://example.org/gandalf?x=1&amp;y=2">The Grey Pilgrim &amp; friends</a></h2>
              <a class="result__snippet" href="https://example.org/gandalf">A page about Tolkien&#39;s character.</a>
            </div>
        "#;
        let hits = parse_duckduckgo_results(html);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].title, "Gandalf - Wikipedia");
        assert_eq!(hits[0].url, "https://en.wikipedia.org/wiki/Gandalf");
        assert_eq!(hits[0].snippet, "Gandalf is a wizard in Middle-earth.");
        assert_eq!(hits[1].title, "The Grey Pilgrim & friends");
        assert_eq!(hits[1].url, "https://example.org/gandalf?x=1&y=2");
        assert_eq!(hits[1].snippet, "A page about Tolkien's character.");
    }

    #[test]
    fn skips_duckduckgo_internal_links() {
        assert!(result_url("//duckduckgo.com/y.js?ad=1").is_none());
        assert_eq!(
            result_url("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa%20b&rut=1").as_deref(),
            Some("https://example.org/a b")
        );
    }

    #[test]
    fn extracts_readable_text_without_scripts() {
        let html = r#"<html><head><title>T</title><style>body{color:red}</style></head>
            <body><!-- comment --><h1>Gandalf</h1><script>alert("x")</script>
            <p>Gandalf is a <b>wizard</b> &amp; a bearer of Narya&nbsp;II.</p></body></html>"#;
        assert_eq!(
            extract_page_text(html),
            "Gandalf Gandalf is a wizard & a bearer of Narya II."
        );
    }

    #[test]
    fn builds_a_dossier_with_sources_and_limits() {
        let sources = vec![dto::WebResearchSource {
            title: "Gandalf".to_owned(),
            url: "https://en.wikipedia.org/wiki/Gandalf".to_owned(),
            snippet: String::new(),
            excerpt: "Gandalf is a wizard.".to_owned(),
        }];
        let dossier = build_dossier("Gandalf", Some("Tolkien"), &sources);
        assert!(dossier.contains("Topic: Gandalf"));
        assert!(dossier.contains("Extra context: Tolkien"));
        assert!(dossier.contains("## Source [1]: Gandalf"));
        assert!(dossier.contains("URL: https://en.wikipedia.org/wiki/Gandalf"));
        assert!(dossier.contains("Gandalf is a wizard."));
        let empty = build_dossier("Nobody", None, &[]);
        assert!(empty.contains("No sources were found."));
    }

    #[test]
    fn normalizes_wikipedia_languages() {
        assert_eq!(wikipedia_language(None), "en");
        assert_eq!(wikipedia_language(Some("ru")), "ru");
        assert_eq!(wikipedia_language(Some("pt-BR")), "pt");
        assert_eq!(wikipedia_language(Some("../../evil")), "en");
        assert_eq!(wikipedia_language(Some("")), "en");
    }
}
