//! The school's online records in a private GitHub repository.
//!
//! The app reaches the repository with one access token:
//! * built into the installer at build time (FMS_GITHUB_REPO / FMS_GITHUB_TOKEN), or
//! * entered in Settings, saved in Windows Credential Manager on this computer. A saved token
//!   wins over the built-in one and stays until it is changed again or the app is uninstalled
//!   (the uninstaller runs the app with `--forget-connection`).
//!
//! What is kept where (see sync.rs):
//! * `school-records.json` (a small file in the repository): which full copy is current;
//! * release "school-records": the full copies (current and previous) and the small change files;
//! * release "daily-copies": one copy per day, the newest 30;
//! * releases "payment-proofs-YYYY-MM": payment screenshots.
//!
//! Release files can be replaced and deleted, so the repository itself stays tiny.

use crate::error::{bail, AppError, AppResult};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const API: &str = "https://api.github.com";
const UPLOADS: &str = "https://uploads.github.com";
const KEYRING_SERVICE: &str = "FeeManagementSystem";
/// Credential Manager entry for a token entered in Settings.
pub const LINK_USER: &str = "github-connection";

/// Which repository to use and the token that opens it.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
pub struct CloudLink {
    /// "owner/name"
    pub repo: String,
    pub token: String,
}

impl CloudLink {
    pub fn token_hint(&self) -> String {
        let t = self.token.trim();
        if t.len() <= 8 {
            return "****".into();
        }
        format!("ends with {}", &t[t.len() - 4..])
    }
}

/// "owner/name", "https://github.com/owner/name", ".../owner/name.git" -> "owner/name".
pub fn normalize_repo(input: &str) -> Option<String> {
    let mut s = input.trim().trim_end_matches('/').to_string();
    for p in ["https://", "http://", "www.", "github.com/", "github.com:", "git@"] {
        if let Some(rest) = s.strip_prefix(p) {
            s = rest.to_string();
        }
    }
    let s = s.trim_end_matches(".git");
    let parts: Vec<&str> = s.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() != 2 {
        return None;
    }
    let ok = |p: &str| p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    (ok(parts[0]) && ok(parts[1])).then(|| format!("{}/{}", parts[0], parts[1]))
}

// ---------------- where the link comes from ----------------

pub fn built_in() -> Option<CloudLink> {
    let repo = option_env!("FMS_GITHUB_REPO").and_then(normalize_repo)?;
    let token = option_env!("FMS_GITHUB_TOKEN")?.trim().to_string();
    (!token.is_empty()).then_some(CloudLink { repo, token })
}

fn entry(user: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, user).map_err(|e| AppError::msg(format!("Windows Credential Manager error: {e}")))
}

pub fn saved_in(user: &str) -> Option<CloudLink> {
    let text = entry(user).ok()?.get_password().ok()?;
    serde_json::from_str::<CloudLink>(&text).ok().filter(|l| !l.token.is_empty() && !l.repo.is_empty())
}

/// Save and read back, so a token is never reported as saved when Windows did not keep it.
pub fn save_in(user: &str, link: &CloudLink) -> AppResult<()> {
    entry(user)?
        .set_password(&serde_json::to_string(link)?)
        .map_err(|e| AppError::msg(format!("Could not save the access token on this computer: {e}")))?;
    if saved_in(user).as_ref() != Some(link) {
        bail!("Windows did not keep the access token. Please try again.");
    }
    Ok(())
}

pub fn forget_in(user: &str) {
    if let Ok(e) = entry(user) {
        let _ = e.delete_credential();
    }
}

/// The link this computer uses: a token saved in Settings, otherwise the built-in one.
pub fn active() -> Option<(CloudLink, &'static str)> {
    saved_in(LINK_USER).map(|l| (l, "saved")).or_else(|| built_in().map(|l| (l, "built-in")))
}

/// Run by the uninstaller: remove everything this app stored in Credential Manager.
pub fn forget_all() {
    forget_in(LINK_USER);
    forget_in("google-refresh-token"); // left by older versions
}

// ---------------- the GitHub client ----------------

#[derive(Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct Asset {
    pub id: u64,
    pub name: String,
    pub size: u64,
    pub state: String,
    pub created_at: String,
}

#[derive(Deserialize)]
struct Release {
    id: u64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ContentFile {
    sha: String,
    content: String,
    encoding: String,
}

pub struct RepoInfo {
    pub full_name: String,
    pub default_branch: String,
    pub private: bool,
    pub can_write: bool,
}

/// Result of saving a file that other computers may also be saving.
pub enum Put {
    Saved,
    /// Someone else changed the file since it was read.
    Conflict,
}

pub struct GitHub {
    http: reqwest::Client,
    token: String,
    owner: String,
    name: String,
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .user_agent("SmartSchoolFees/1.0")
        .build()
        .expect("http client")
}

/// Turn GitHub's answer into an error the office staff can act on.
async fn fail(res: reqwest::Response) -> AppError {
    let status = res.status().as_u16();
    let limited = res.headers().get("x-ratelimit-remaining").and_then(|v| v.to_str().ok()) == Some("0");
    let body = res.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| v["message"].as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| body.chars().take(200).collect());
    match status {
        401 => AppError::msg("CLOUD_AUTH: GitHub refused the access token. It may have been deleted or may have expired. An administrator can enter a new one in Settings, Online copy."),
        403 | 429 if limited || msg.to_lowercase().contains("rate limit") => {
            AppError::msg("GitHub asked the app to slow down. Your work is saved on this computer and will be sent in a few minutes.")
        }
        403 => AppError::msg(format!(
            "CLOUD_AUTH: The access token is not allowed to change the school's repository ({msg}). It needs \"Contents: Read and write\" for this repository."
        )),
        404 => AppError::msg("CLOUD_MISSING: The school's repository was not found, or the access token cannot reach it."),
        500..=599 => AppError::msg(format!("GitHub is not answering right now (error {status}). Your work is saved on this computer and will be sent later.")),
        _ => AppError::msg(format!("GitHub error {status}: {msg}")),
    }
}

impl GitHub {
    pub fn new(link: &CloudLink) -> AppResult<Self> {
        let Some(repo) = normalize_repo(&link.repo) else {
            bail!("'{}' is not a repository name. Use the form owner/name.", link.repo);
        };
        let (owner, name) = repo.split_once('/').unwrap_or_default();
        Ok(GitHub { http: http(), token: link.token.trim().to_string(), owner: owner.into(), name: name.into() })
    }

    pub fn repo(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }

    fn req(&self, method: reqwest::Method, url: String) -> reqwest::RequestBuilder {
        self.req_as(method, url, "application/vnd.github+json")
    }

    /// One Accept header only: GitHub answers with the file itself only when that is all we ask for.
    fn req_as(&self, method: reqwest::Method, url: String, accept: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, url)
            .bearer_auth(&self.token)
            .header("Accept", accept)
            .header("X-GitHub-Api-Version", "2022-11-28")
    }

    fn url(&self, path: &str) -> String {
        format!("{API}/repos/{}/{}{path}", self.owner, self.name)
    }

    async fn ok(&self, req: reqwest::RequestBuilder) -> AppResult<reqwest::Response> {
        let res = req.send().await?;
        if res.status().is_success() {
            Ok(res)
        } else {
            Err(fail(res).await)
        }
    }

    pub async fn repo_info(&self) -> AppResult<RepoInfo> {
        let v: serde_json::Value = self.ok(self.req(reqwest::Method::GET, self.url(""))).await?.json().await?;
        Ok(RepoInfo {
            full_name: v["full_name"].as_str().unwrap_or_default().to_string(),
            default_branch: v["default_branch"].as_str().unwrap_or("main").to_string(),
            private: v["private"].as_bool().unwrap_or(false),
            can_write: v["permissions"]["push"].as_bool().unwrap_or(false),
        })
    }

    /// The repository needs one commit before releases can be made (a new repository is empty).
    pub async fn ensure_started(&self) -> AppResult<()> {
        let info = self.repo_info().await?;
        let res = self.req(reqwest::Method::GET, self.url(&format!("/branches/{}", info.default_branch))).send().await?;
        if res.status().is_success() {
            return Ok(());
        }
        let text = "# The Smart School Fees\n\nThe fee records of The Smart School are kept here by the app \"The Smart School Fees\".\n\
                    Please do not edit, move or delete the files in this repository or its releases by hand.\n";
        match self.put_file("README.md", text.as_bytes(), None, "Start the school's records").await? {
            Put::Saved | Put::Conflict => Ok(()), // Conflict: another computer started it at the same moment
        }
    }

    /// A small file in the repository: (bytes, sha), or None if it does not exist.
    pub async fn get_file(&self, path: &str) -> AppResult<Option<(Vec<u8>, String)>> {
        let res = self.req(reqwest::Method::GET, self.url(&format!("/contents/{path}"))).send().await?;
        if res.status().as_u16() == 404 {
            return Ok(None);
        }
        if !res.status().is_success() {
            return Err(fail(res).await);
        }
        let f: ContentFile = res.json().await?;
        let bytes = if f.encoding == "base64" && !f.content.is_empty() {
            STANDARD.decode(f.content.replace('\n', "")).map_err(|_| AppError::msg("GitHub sent a file the app could not read."))?
        } else {
            self.download_path(path).await? // larger than 1 MB: ask for the raw file
        };
        Ok(Some((bytes, f.sha)))
    }

    /// Only the version marker (sha) of a file, or None.
    pub async fn file_sha(&self, path: &str) -> AppResult<Option<String>> {
        Ok(self.get_file(path).await?.map(|(_, sha)| sha))
    }

    pub async fn download_path(&self, path: &str) -> AppResult<Vec<u8>> {
        let req = self.req_as(reqwest::Method::GET, self.url(&format!("/contents/{path}")), "application/vnd.github.raw+json");
        Ok(self.ok(req).await?.bytes().await?.to_vec())
    }

    /// Create (`sha` = None) or replace a file. Refused with Conflict if it changed since `sha` was read.
    pub async fn put_file(&self, path: &str, bytes: &[u8], sha: Option<&str>, message: &str) -> AppResult<Put> {
        let mut body = serde_json::json!({ "message": message, "content": STANDARD.encode(bytes) });
        if let Some(s) = sha {
            body["sha"] = serde_json::json!(s);
        }
        let res = self.req(reqwest::Method::PUT, self.url(&format!("/contents/{path}"))).json(&body).send().await?;
        match res.status().as_u16() {
            200 | 201 => Ok(Put::Saved),
            409 | 422 => Ok(Put::Conflict),
            _ => Err(fail(res).await),
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn delete_file(&self, path: &str, sha: &str, message: &str) -> AppResult<()> {
        let body = serde_json::json!({ "message": message, "sha": sha });
        self.ok(self.req(reqwest::Method::DELETE, self.url(&format!("/contents/{path}"))).json(&body)).await?;
        Ok(())
    }

    /// Find a file anywhere in the repository by its exact name: (path, size).
    pub async fn find_file(&self, file_name: &str) -> AppResult<Option<(String, u64)>> {
        let info = self.repo_info().await?;
        let res = self
            .req(reqwest::Method::GET, self.url(&format!("/git/trees/{}", info.default_branch)))
            .query(&[("recursive", "1")])
            .send()
            .await?;
        if matches!(res.status().as_u16(), 404 | 409) {
            return Ok(None); // empty repository
        }
        if !res.status().is_success() {
            return Err(fail(res).await);
        }
        let v: serde_json::Value = res.json().await?;
        let wanted = file_name.to_lowercase();
        let found = v["tree"].as_array().into_iter().flatten().find(|e| {
            e["type"] == "blob" && e["path"].as_str().map(|p| p.rsplit('/').next().unwrap_or(p).to_lowercase() == wanted).unwrap_or(false)
        });
        Ok(found.map(|e| (e["path"].as_str().unwrap_or_default().to_string(), e["size"].as_u64().unwrap_or(0))))
    }

    pub async fn find_release(&self, tag: &str) -> AppResult<Option<u64>> {
        let res = self.req(reqwest::Method::GET, self.url(&format!("/releases/tags/{tag}"))).send().await?;
        if res.status().as_u16() == 404 {
            return Ok(None);
        }
        if !res.status().is_success() {
            return Err(fail(res).await);
        }
        Ok(Some(res.json::<Release>().await?.id))
    }

    /// The release with this tag, made if it does not exist yet.
    pub async fn release(&self, tag: &str, title: &str) -> AppResult<u64> {
        if let Some(id) = self.find_release(tag).await? {
            return Ok(id);
        }
        self.ensure_started().await?;
        let info = self.repo_info().await?;
        let body = serde_json::json!({
            "tag_name": tag,
            "target_commitish": info.default_branch,
            "name": title,
            "body": "Kept by the app \"The Smart School Fees\". Please do not delete or change these files by hand.",
            "draft": false,
            "prerelease": false,
        });
        let res = self.req(reqwest::Method::POST, self.url("/releases")).json(&body).send().await?;
        if res.status().as_u16() == 422 {
            // Made by another computer at the same moment.
            if let Some(id) = self.find_release(tag).await? {
                return Ok(id);
            }
        }
        if !res.status().is_success() {
            return Err(fail(res).await);
        }
        Ok(res.json::<Release>().await?.id)
    }

    /// Every finished file of a release, oldest first.
    pub async fn list_assets(&self, release_id: u64) -> AppResult<Vec<Asset>> {
        let mut out = Vec::new();
        for page in 1..=20 {
            let page_s = page.to_string();
            let req = self
                .req(reqwest::Method::GET, self.url(&format!("/releases/{release_id}/assets")))
                .query(&[("per_page", "100"), ("page", page_s.as_str())]);
            let batch: Vec<Asset> = self.ok(req).await?.json().await?;
            let n = batch.len();
            out.extend(batch.into_iter().filter(|a| a.state == "uploaded"));
            if n < 100 {
                break;
            }
        }
        out.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
        Ok(out)
    }

    pub async fn upload_asset(&self, release_id: u64, name: &str, bytes: Vec<u8>, mime: &str) -> AppResult<Asset> {
        let url = format!("{UPLOADS}/repos/{}/{}/releases/{release_id}/assets", self.owner, self.name);
        let req = self.req(reqwest::Method::POST, url).query(&[("name", name)]).header("Content-Type", mime).body(bytes);
        Ok(self.ok(req).await?.json().await?)
    }

    pub async fn download_asset(&self, id: u64) -> AppResult<Vec<u8>> {
        let req = self.req_as(reqwest::Method::GET, self.url(&format!("/releases/assets/{id}")), "application/octet-stream");
        Ok(self.ok(req).await?.bytes().await?.to_vec())
    }

    pub async fn delete_asset(&self, id: u64) -> AppResult<()> {
        let res = self.req(reqwest::Method::DELETE, self.url(&format!("/releases/assets/{id}"))).send().await?;
        if res.status().is_success() || res.status().as_u16() == 404 {
            return Ok(());
        }
        Err(fail(res).await)
    }

    /// Remove a release and its tag (used to clean up after tests).
    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn delete_release(&self, tag: &str) -> AppResult<()> {
        if let Some(id) = self.find_release(tag).await? {
            self.ok(self.req(reqwest::Method::DELETE, self.url(&format!("/releases/{id}")))).await?;
        }
        let _ = self.req(reqwest::Method::DELETE, self.url(&format!("/git/refs/tags/{tag}"))).send().await;
        Ok(())
    }
}
