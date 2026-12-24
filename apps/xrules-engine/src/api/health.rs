use crate::api::HealthResponse;
use axum::Json;

/// The program that runs: the tag of its image (XRULES_VERSION), else the version of the package.
pub fn program_version() -> String {
    named(std::env::var("XRULES_VERSION").ok())
}

fn named(tag: Option<String>) -> String {
    match tag.as_deref().map(str::trim) {
        Some(tag) if !tag.is_empty() => tag.to_string(),
        _ => format!("{}-dev", env!("CARGO_PKG_VERSION")),
    }
}

/// Health check endpoint
///
/// Returns the current health status of the XRules Engine Hub
/// and lists all available engines.
#[utoipa::path(
    get,
    path = "/health",
    tag = "Health",
    responses(
        (status = 200, description = "Service is healthy", body = HealthResponse),
        (status = 503, description = "Service is unavailable", body = ErrorResponse)
    )
)]
pub async fn health_check() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "healthy".to_string(),
        service: "xrules-engine-hub".to_string(),
        version: program_version(),
        engines: vec![
            "rules".to_string(),
            "pmml".to_string(),
            "ml".to_string(),
            "llm".to_string(),
            "ai".to_string(),
        ],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tag_of_the_image_is_the_version() {
        assert_eq!(named(Some(" v1.4.0 ".to_string())), "v1.4.0");
    }

    #[test]
    fn a_program_without_a_tag_says_that_it_is_a_development_build() {
        let package = format!("{}-dev", env!("CARGO_PKG_VERSION"));
        assert_eq!(named(None), package);
        assert_eq!(named(Some("  ".to_string())), package);
    }
}
