use lettuce_app::api::{self, ApiContextSlot};
use lettuce_contracts::{self as dto, ApiError};
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn web_research(
    context: State<'_, ApiContextSlot>,
    request: dto::WebResearchRequest,
) -> Result<dto::WebResearchResult, ApiError> {
    let context = context.snapshot()?;
    api::web_research(&context, request).await
}
