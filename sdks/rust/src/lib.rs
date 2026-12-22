//! Secrets of one Hirz environment, kept in memory and read again when they get old.
//!
//! ```no_run
//! let hirz = hirz::Hirz::from_env()?;
//! let url = hirz.get("DATABASE_URL")?;
//! # Ok::<(), hirz::Error>(())
//! ```

use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

/// `status` is 0 when the server could not be reached. `code` never changes its meaning.
#[derive(Debug, Clone)]
pub struct Error {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub details: Value,
    pub request_id: Option<String>,
}
impl Error {
    fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self { status, code: code.into(), message: message.into(), details: Value::Null, request_id: None }
    }
    fn may_pass(&self) -> bool {
        self.code == "unreachable" || self.status == 429 || self.status >= 500
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}
type Result<T> = std::result::Result<T, Error>;
/// What went wrong, and how many seconds the server asks to wait.
type Failure = Box<(Error, Option<u64>)>;

/// Gives a token. It gets `true` when the last one was refused.
pub type TokenSource = Box<dyn Fn(bool) -> Result<String> + Send + Sync>;
type Listener = Arc<dyn Fn(&[String]) + Send + Sync>;

/// What is left `None` comes from `HIRZ_URL`, `HIRZ_TOKEN`, `HIRZ_PROJECT`, `HIRZ_ENVIRONMENT` and `HIRZ_PATH`.
pub struct Options {
    pub url: Option<String>,
    pub token: Option<String>,
    /// Used instead of `token` when it is set.
    pub token_source: Option<TokenSource>,
    pub project: Option<String>,
    pub environment: Option<String>,
    pub path: Option<String>,
    /// How old a value may get before it is read again.
    pub refresh: Duration,
    /// How long the last values are used while the server cannot be reached.
    pub stale: Duration,
    pub timeout: Duration,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            url: None,
            token: None,
            token_source: None,
            project: None,
            environment: None,
            path: None,
            refresh: Duration::from_secs(60),
            stale: Duration::from_secs(86_400),
            timeout: Duration::from_secs(10),
        }
    }
}

struct Held {
    values: BTreeMap<String, String>,
    hidden: BTreeSet<String>,
    etag: String,
    read_at: Instant,
}
#[derive(Default)]
struct State {
    held: Option<Arc<Held>>,
    next: Option<Instant>,
}
struct Inner {
    url: String,
    token: TokenSource,
    /// A token given by function may be asked for once more after a 401.
    renews: bool,
    project: String,
    environment: String,
    path: String,
    refresh: Duration,
    stale: Duration,
    agent: ureq::Agent,
    state: Mutex<State>,
    /// One request at a time.
    reading: Mutex<()>,
    listeners: Mutex<Vec<(u64, Listener)>>,
    count: Mutex<u64>,
    watching: Mutex<bool>,
    wake: Condvar,
}

/// Cheap to clone and safe to share between threads. While the server is down the last values
/// are used. When access is taken away they are forgotten at once.
#[derive(Clone)]
pub struct Hirz(Arc<Inner>);

/// Stops the calls of [`Hirz::on_change`] when it is dropped.
pub struct Subscription {
    inner: Weak<Inner>,
    id: u64,
}
impl Drop for Subscription {
    fn drop(&mut self) {
        if let Some(inner) = self.inner.upgrade() {
            lock(&inner.listeners).retain(|(id, _)| *id != self.id);
            inner.wake.notify_all();
        }
    }
}

fn lock<T>(it: &Mutex<T>) -> MutexGuard<'_, T> {
    it.lock().unwrap_or_else(PoisonError::into_inner)
}
fn need(value: Option<String>, what: &str, name: &str) -> Result<String> {
    value
        .or_else(|| std::env::var(name).ok())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| Error::new(0, "wrong_use", format!("Hirz needs {what}: pass it, or set {name}.")))
}
fn random() -> [u8; 16] {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    bytes
}
fn new_key() -> String {
    random().iter().map(|b| format!("{b:02x}")).collect()
}
fn escape(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

impl Hirz {
    /// Everything from the environment.
    pub fn from_env() -> Result<Self> {
        Self::new(Options::default())
    }

    /// Checks the options. It does not talk to the server yet.
    pub fn new(options: Options) -> Result<Self> {
        let url = need(options.url, "the address of the server", "HIRZ_URL")?;
        let wrong = || Error::new(0, "wrong_use", "The address of the server has to start with https://.");
        let (scheme, rest) = url.split_once("://").ok_or_else(wrong)?;
        let host = rest.split(['/', '?', '#']).next().filter(|h| !h.is_empty() && !h.contains('@')).ok_or_else(wrong)?;
        let name = if host.starts_with('[') { host.split_inclusive(']').next() } else { host.split(':').next() };
        let local = matches!(name, Some("localhost" | "127.0.0.1" | "[::1]"));
        match scheme {
            "https" => {}
            "http" if local || std::env::var("HIRZ_ALLOW_HTTP").as_deref() == Ok("1") => {}
            "http" => {
                let text = format!("{host} is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.");
                return Err(Error::new(0, "wrong_use", text));
            }
            _ => return Err(wrong()),
        }
        let renews = options.token_source.is_some();
        let token = match options.token_source {
            Some(source) => source,
            None => {
                let token = need(options.token, "a token", "HIRZ_TOKEN")?;
                Box::new(move |_| Ok(token.clone()))
            }
        };
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(options.timeout))
            // A redirect could carry the token to another server.
            .max_redirects(0)
            .http_status_as_error(false)
            .build()
            .new_agent();
        Ok(Self(Arc::new(Inner {
            url: format!("{scheme}://{host}"),
            token,
            renews,
            project: need(options.project, "a project", "HIRZ_PROJECT")?,
            environment: need(options.environment, "an environment", "HIRZ_ENVIRONMENT")?,
            path: options.path.or_else(|| std::env::var("HIRZ_PATH").ok()).unwrap_or_else(|| "/".into()),
            refresh: options.refresh,
            stale: options.stale,
            agent,
            state: Mutex::default(),
            reading: Mutex::default(),
            listeners: Mutex::default(),
            count: Mutex::default(),
            watching: Mutex::default(),
            wake: Condvar::new(),
        })))
    }

    pub fn get(&self, name: &str) -> Result<String> {
        let held = self.0.fresh()?;
        if let Some(value) = held.values.get(name) {
            return Ok(value.clone());
        }
        if held.hidden.contains(name) {
            return Err(Error::new(403, "not_allowed", format!("You may see that {name} exists, but not its value.")));
        }
        let place = format!("{} {}", self.0.environment, self.0.path);
        Err(Error::new(404, "not_found", format!("There is no secret {name} in {place}.")))
    }

    pub fn all(&self) -> Result<BTreeMap<String, String>> {
        Ok(self.0.fresh()?.values.clone())
    }

    /// Writes in one commit. The new values are read back on the next use.
    pub fn set<'a>(&self, values: impl IntoIterator<Item = (&'a str, &'a str)>, message: &str) -> Result<()> {
        let secrets: Vec<_> = values.into_iter().map(|(name, value)| json!({ "name": name, "value": value })).collect();
        self.0.write("secrets", json!({ "secrets": secrets, "message": message }))
    }

    pub fn delete(&self, names: &[&str], message: &str) -> Result<()> {
        self.0.write("secrets/delete", json!({ "names": names, "message": message }))
    }

    /// Calls you with the changed names, never the values, until the subscription is dropped.
    pub fn on_change(&self, listener: impl Fn(&[String]) + Send + Sync + 'static) -> Subscription {
        let id = {
            let mut count = lock(&self.0.count);
            *count += 1;
            *count
        };
        lock(&self.0.listeners).push((id, Arc::new(listener)));
        let mut watching = lock(&self.0.watching);
        if !*watching {
            *watching = true;
            let inner = Arc::downgrade(&self.0);
            std::thread::spawn(move || watch(&inner));
        }
        Subscription { inner: Arc::downgrade(&self.0), id }
    }

    /// Any other route of the API, like `call("GET", "/v1/projects", None)`.
    pub fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Value> {
        let key = new_key();
        let headers = [("idempotency-key", key.as_str())];
        Ok(self.0.authorized(method, path, if method == "GET" { &[] } else { &headers }, body, 3)?.1)
    }

    /// Forgets the values and stops looking for changes.
    pub fn close(&self) {
        lock(&self.0.listeners).clear();
        self.0.wake.notify_all();
        *lock(&self.0.state) = State::default();
    }
}
/// What a log shows: where, and never a token or a value.
impl fmt::Display for Hirz {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Inner { url, project, environment, path, .. } = &*self.0;
        write!(f, "Hirz({url}, {project}, {environment}, {path})")
    }
}
impl fmt::Debug for Hirz {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

fn watch(inner: &Weak<Inner>) {
    while let Some(inner) = inner.upgrade() {
        // The next look may work, and whoever asks for a value sees the problem.
        let _ = inner.fresh();
        let watching = lock(&inner.watching);
        let pause = inner.refresh.max(Duration::from_millis(250));
        let nobody = || lock(&inner.listeners).is_empty();
        let mut watching = inner.wake.wait_timeout_while(watching, pause, |_| !nobody()).unwrap_or_else(PoisonError::into_inner).0;
        if nobody() {
            *watching = false;
            return;
        }
    }
}

impl Inner {
    fn current(&self) -> Option<Arc<Held>> {
        let state = lock(&self.state);
        state.held.clone().filter(|_| state.next.is_some_and(|next| Instant::now() < next))
    }
    fn keep(&self, held: Option<Arc<Held>>, next: Option<Instant>) {
        *lock(&self.state) = State { held, next };
    }

    fn fresh(&self) -> Result<Arc<Held>> {
        if let Some(held) = self.current() {
            return Ok(held);
        }
        let (held, changed) = {
            // Many callers at once cause one request: the others wait here and find it done.
            let _one = lock(&self.reading);
            match self.current() {
                Some(held) => (held, vec![]),
                None => self.read()?,
            }
        };
        if !changed.is_empty() {
            let listeners: Vec<_> = lock(&self.listeners).iter().map(|(_, l)| l.clone()).collect();
            for listener in listeners {
                listener(&changed);
            }
        }
        Ok(held)
    }

    fn read(&self) -> Result<(Arc<Held>, Vec<String>)> {
        let old = lock(&self.state).held.clone();
        let path = format!(
            "{}/secrets?environment={}&path={}&reveal=true&resolve=true&personal=true",
            self.base(),
            escape(&self.environment),
            escape(&self.path)
        );
        let etag = old.as_ref().map(|held| format!("\"{}\"", held.etag));
        let headers: Vec<_> = etag.iter().map(|etag| ("if-none-match", etag.as_str())).collect();
        // With old values at hand there is no reason to keep the caller waiting.
        let answer = self.authorized("GET", &path, &headers, None, if old.is_some() { 1 } else { 3 });
        let now = Instant::now();
        let (status, answer) = match (answer, &old) {
            (Ok(answer), _) => answer,
            (Err(error), Some(old)) if error.may_pass() && now - old.read_at <= self.stale => {
                self.keep(Some(old.clone()), Some(now + self.refresh.min(Duration::from_secs(5))));
                return Ok((old.clone(), vec![]));
            }
            (Err(error), _) => {
                if !error.may_pass() {
                    self.keep(None, None);
                }
                return Err(error);
            }
        };
        let next = Some(now + self.refresh);
        if let (304, Some(old)) = (status, &old) {
            let Held { values, hidden, etag, .. } = &**old;
            let held = Arc::new(Held { values: values.clone(), hidden: hidden.clone(), etag: etag.clone(), read_at: now });
            self.keep(Some(held.clone()), next);
            return Ok((held, vec![]));
        }
        let mut held = Held {
            values: BTreeMap::new(),
            hidden: BTreeSet::new(),
            etag: answer["etag"].as_str().unwrap_or_default().into(),
            read_at: now,
        };
        for item in answer["items"].as_array().into_iter().flatten() {
            let name = item["name"].as_str().unwrap_or_default().to_string();
            match item["value"].as_str() {
                Some(value) => drop(held.values.insert(name, value.into())),
                None => drop(held.hidden.insert(name)),
            }
        }
        let changed = old.map_or(vec![], |old| {
            let names: BTreeSet<_> = old.values.keys().chain(held.values.keys()).collect();
            names.into_iter().filter(|name| old.values.get(*name) != held.values.get(*name)).cloned().collect()
        });
        let held = Arc::new(held);
        self.keep(Some(held.clone()), next);
        Ok((held, changed))
    }

    fn base(&self) -> String {
        format!("/v1/projects/{}", escape(&self.project))
    }

    fn write(&self, route: &str, mut body: Value) -> Result<()> {
        body["environment"] = json!(self.environment);
        body["path"] = json!(self.path);
        // The same key on every try: a write that arrived twice happens once.
        let key = new_key();
        self.authorized("POST", &format!("{}/{route}", self.base()), &[("idempotency-key", &key)], Some(&body), 3)?;
        lock(&self.state).next = None;
        Ok(())
    }

    fn authorized(&self, method: &str, path: &str, headers: &[(&str, &str)], body: Option<&Value>, tries: u32) -> Result<(u16, Value)> {
        let mut again = false;
        loop {
            let token = (self.token)(again)?;
            match self.send(method, path, headers, &token, body, tries) {
                Err(error) if error.status == 401 && !again && self.renews => again = true,
                answer => return answer,
            }
        }
    }

    /// Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds.
    fn send(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        token: &str,
        body: Option<&Value>,
        tries: u32,
    ) -> Result<(u16, Value)> {
        let mut attempt = 1;
        loop {
            let (error, asked) = match self.once(method, path, headers, token, body) {
                Ok(answer) => return Ok(answer),
                Err(failure) => *failure,
            };
            if attempt == tries || !(error.code == "unreachable" || matches!(error.status, 429 | 502 | 503 | 504)) {
                return Err(error);
            }
            let spread = 0.5 + f64::from(random()[0]) / 255.0;
            let own = Duration::from_millis(200 * 2u64.pow(attempt - 1)).mul_f64(spread);
            std::thread::sleep(asked.map_or(own, |seconds| Duration::from_secs(seconds.min(5))));
            attempt += 1;
        }
    }

    fn once(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        token: &str,
        body: Option<&Value>,
    ) -> std::result::Result<(u16, Value), Failure> {
        let lost = || Box::new((Error::new(0, "unreachable", "The server cannot be reached."), None));
        let mut request = ureq::http::Request::builder()
            .method(method)
            .uri(format!("{}{path}", self.url))
            .header("authorization", format!("Bearer {token}"))
            .header("accept", "application/json")
            .header("content-type", "application/json")
            .header("user-agent", "hirz-sdk-rust");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let text = body.map(Value::to_string).unwrap_or_default();
        let request = request
            .body(text)
            .map_err(|_| Box::new((Error::new(0, "wrong_use", "This path or token has characters that are not allowed."), None)))?;
        let mut response = self.agent.run(request).map_err(|_| lost())?;
        let status = response.status().as_u16();
        if status == 304 {
            return Ok((status, Value::Null));
        }
        let asked = response.headers().get("retry-after").and_then(|v| v.to_str().ok()?.parse().ok());
        let text = response.body_mut().with_config().limit(100_000_000).read_to_string().map_err(|_| lost())?;
        let answer: Value = serde_json::from_str(&text).unwrap_or_default();
        if (200..300).contains(&status) && !answer.is_null() {
            return Ok((status, answer));
        }
        let it = &answer["error"];
        let message = it["message"].as_str().map_or_else(|| format!("The server answered {status}."), String::from);
        let mut error = Error::new(status, it["code"].as_str().unwrap_or("failed"), message);
        error.details = it["details"].clone();
        error.request_id = it["requestId"].as_str().map(String::from);
        Err(Box::new((error, asked.filter(|seconds| *seconds > 0))))
    }
}
