use serde::{Deserialize, Serialize};

/// A web research request: finds internet sources about a character, person or topic.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(deny_unknown_fields)]
pub struct WebResearchRequest {
    /// The character, person, place or topic to look up.
    pub query: String,
    /// Extra context that narrows the search, such as a franchise or a work.
    pub context: Option<String>,
    /// Preferred Wikipedia language code; English is used when absent or invalid.
    pub language: Option<String>,
}

/// One internet source collected for a research request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(deny_unknown_fields)]
pub struct WebResearchSource {
    pub title: String,
    pub url: String,
    /// Short description of the page from the search result.
    pub snippet: String,
    /// Readable page text trimmed for the model; empty when the page could not be read.
    pub excerpt: String,
}

/// The research dossier: a ready-to-read Markdown digest with its sources.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(deny_unknown_fields)]
pub struct WebResearchResult {
    pub query: String,
    /// Markdown text listing every source with its facts and link.
    pub dossier: String,
    pub sources: Vec<WebResearchSource>,
}
