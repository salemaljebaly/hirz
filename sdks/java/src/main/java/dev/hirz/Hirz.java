package dev.hirz;

import com.google.gson.Gson;
import com.google.gson.JsonParseException;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;
import java.util.function.Function;

/**
 * Secrets of one Hirz environment, kept in memory and read again when they get old. Safe to share
 * between threads. While the server is down the last values are used. When access is taken away they
 * are forgotten at once.
 */
public final class Hirz implements AutoCloseable {
  private static final Gson JSON = new Gson();
  private static final Set<String> LOCAL = Set.of("localhost", "127.0.0.1", "[::1]");
  private static final Set<Integer> MAY_PASS = Set.of(429, 502, 503, 504);

  private record Item(String name, String value) {}

  private record Listed(List<Item> items, String etag) {}

  private record Failure(String code, String message, Map<String, Object> details, String requestId) {}

  private record FailureBody(Failure error) {}

  private record Answer(int status, String text) {}

  private record Held(Map<String, String> values, Set<String> hidden, String etag, long readAt) {}

  private record State(Held held, long next) {}

  private final String url;
  private final Function<Boolean, String> token;
  private final boolean renews;
  private final String project;
  private final String environment;
  private final String path;
  private final Duration refresh;
  private final Duration stale;
  private final Duration timeout;
  private final HttpClient http;
  private final ReentrantLock reading = new ReentrantLock();
  private final List<Consumer<List<String>>> listeners = new CopyOnWriteArrayList<>();
  private volatile State state = new State(null, 0);
  private ScheduledExecutorService watcher;

  private Hirz(Builder it) {
    URI address = URI.create(need(it.url, "the address of the server", "HIRZ_URL"));
    String host = address.getHost();
    if (host == null || !Set.of("http", "https").contains(address.getScheme())) {
      throw new IllegalArgumentException("The address of the server has to start with https://.");
    }
    if (!address.getScheme().equals("https") && !LOCAL.contains(host) && !"1".equals(System.getenv("HIRZ_ALLOW_HTTP"))) {
      throw new IllegalArgumentException(
          host + " is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.");
    }
    url = address.getScheme() + "://" + host + (address.getPort() < 0 ? "" : ":" + address.getPort());
    renews = it.tokenSource != null;
    if (renews) {
      token = it.tokenSource;
    } else {
      String fixed = need(it.token, "a token", "HIRZ_TOKEN");
      token = fresh -> fixed;
    }
    project = need(it.project, "a project", "HIRZ_PROJECT");
    environment = need(it.environment, "an environment", "HIRZ_ENVIRONMENT");
    path = it.path != null ? it.path : Objects.requireNonNullElse(System.getenv("HIRZ_PATH"), "/");
    refresh = it.refresh;
    stale = it.stale;
    timeout = it.timeout;
    // A redirect could carry the token to another server.
    http = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).connectTimeout(timeout).build();
  }

  /** Everything from HIRZ_URL, HIRZ_TOKEN, HIRZ_PROJECT, HIRZ_ENVIRONMENT and HIRZ_PATH. */
  public static Hirz fromEnvironment() {
    return builder().build();
  }

  public static Builder builder() {
    return new Builder();
  }

  /** What is not set comes from the environment variables. */
  public static final class Builder {
    private String url;
    private String token;
    private Function<Boolean, String> tokenSource;
    private String project;
    private String environment;
    private String path;
    private Duration refresh = Duration.ofMinutes(1);
    private Duration stale = Duration.ofDays(1);
    private Duration timeout = Duration.ofSeconds(10);

    private Builder() {}

    public Builder url(String value) {
      url = value;
      return this;
    }

    public Builder token(String value) {
      token = value;
      return this;
    }

    /** Gives a token when one is needed. It gets true when the last one was refused. */
    public Builder tokenSource(Function<Boolean, String> value) {
      tokenSource = value;
      return this;
    }

    public Builder project(String value) {
      project = value;
      return this;
    }

    public Builder environment(String value) {
      environment = value;
      return this;
    }

    public Builder path(String value) {
      path = value;
      return this;
    }

    /** How old a value may get before it is read again. */
    public Builder refresh(Duration value) {
      refresh = value;
      return this;
    }

    /** How long the last values are used while the server cannot be reached. */
    public Builder stale(Duration value) {
      stale = value;
      return this;
    }

    public Builder timeout(Duration value) {
      timeout = value;
      return this;
    }

    public Hirz build() {
      return new Hirz(this);
    }
  }

  public String get(String name) {
    Held held = fresh();
    String value = held.values.get(name);
    if (value != null) {
      return value;
    }
    if (held.hidden.contains(name)) {
      throw new HirzException(403, "not_allowed", "You may see that " + name + " exists, but not its value.");
    }
    throw new HirzException(404, "not_found", "There is no secret " + name + " in " + environment + " " + path + ".");
  }

  public Map<String, String> all() {
    return Map.copyOf(fresh().values);
  }

  /** Writes in one commit. The new values are read back on the next use. */
  public void set(Map<String, String> values, String message) {
    List<Map<String, String>> secrets =
        values.entrySet().stream().map(e -> Map.of("name", e.getKey(), "value", e.getValue())).toList();
    write("secrets", Map.of("secrets", secrets, "message", message));
  }

  public void delete(Collection<String> names, String message) {
    write("secrets/delete", Map.of("names", names, "message", message));
  }

  /** Calls you with the changed names, never the values. Close the answer to stop it. */
  public synchronized AutoCloseable onChange(Consumer<List<String>> listener) {
    listeners.add(listener);
    if (watcher == null) {
      watcher =
          Executors.newSingleThreadScheduledExecutor(
              work -> {
                Thread thread = new Thread(work, "hirz");
                thread.setDaemon(true);
                return thread;
              });
      watcher.scheduleWithFixedDelay(this::look, 0, Math.max(refresh.toMillis(), 250), TimeUnit.MILLISECONDS);
    }
    return () -> {
      listeners.remove(listener);
      if (listeners.isEmpty()) {
        stop();
      }
    };
  }

  /** Any other route of the API, like {@code call("GET", "/v1/projects", null)}. */
  public Object call(String method, String route, Object body) {
    Map<String, String> headers = method.equals("GET") ? Map.of() : Map.of("idempotency-key", newKey());
    return JSON.fromJson(authorized(method, route, headers, body, 3).text, Object.class);
  }

  /** Forgets the values and stops looking for changes. */
  @Override
  public void close() {
    listeners.clear();
    stop();
    state = new State(null, 0);
  }

  /** What a log shows: where, and never a token or a value. */
  @Override
  public String toString() {
    return "Hirz(" + url + ", " + project + ", " + environment + ", " + path + ")";
  }

  private synchronized void stop() {
    if (watcher != null) {
      watcher.shutdown();
      watcher = null;
    }
  }

  private void look() {
    try {
      fresh();
    } catch (RuntimeException e) {
      // The next look may work, and whoever asks for a value sees the problem.
    }
  }

  private Held current() {
    State now = state;
    return now.held != null && System.nanoTime() - now.next < 0 ? now.held : null;
  }

  private Held keep(Held held, Duration until) {
    state = new State(held, System.nanoTime() + until.toNanos());
    return held;
  }

  private Held fresh() {
    Held held = current();
    if (held != null) {
      return held;
    }
    Held old;
    // Many callers at once cause one request: the others wait here and find it done.
    reading.lock();
    try {
      held = current();
      if (held != null) {
        return held;
      }
      old = state.held;
      held = read(old);
    } finally {
      reading.unlock();
    }
    if (old != null && old != held) {
      Set<String> names = new TreeSet<>(old.values.keySet());
      names.addAll(held.values.keySet());
      Map<String, String> now = held.values;
      List<String> changed = names.stream().filter(n -> !Objects.equals(old.values.get(n), now.get(n))).toList();
      if (!changed.isEmpty()) {
        listeners.forEach(listener -> listener.accept(changed));
      }
    }
    return held;
  }

  private Held read(Held old) {
    String query =
        "?environment=" + escape(environment) + "&path=" + escape(path) + "&reveal=true&resolve=true&personal=true";
    Map<String, String> headers = old == null ? Map.of() : Map.of("if-none-match", '"' + old.etag + '"');
    Answer answer;
    try {
      // With old values at hand there is no reason to keep the caller waiting.
      answer = authorized("GET", base() + "/secrets" + query, headers, null, old == null ? 3 : 1);
    } catch (HirzException e) {
      if (!e.mayPass()) {
        state = new State(null, 0);
      }
      if (old == null || !e.mayPass() || System.nanoTime() - old.readAt > stale.toNanos()) {
        throw e;
      }
      Duration soon = Duration.ofSeconds(5);
      return keep(old, refresh.compareTo(soon) < 0 ? refresh : soon);
    }
    long now = System.nanoTime();
    if (old != null && answer.status == 304) {
      return keep(new Held(old.values, old.hidden, old.etag, now), refresh);
    }
    Listed listed = JSON.fromJson(answer.text, Listed.class);
    Map<String, String> values = new HashMap<>();
    Set<String> hidden = new TreeSet<>();
    for (Item item : listed.items) {
      if (item.value == null) {
        hidden.add(item.name);
      } else {
        values.put(item.name, item.value);
      }
    }
    return keep(new Held(values, hidden, listed.etag, now), refresh);
  }

  private void write(String route, Map<String, Object> body) {
    Map<String, Object> all = new HashMap<>(body);
    all.put("environment", environment);
    all.put("path", path);
    // The same key on every try: a write that arrived twice happens once.
    authorized("POST", base() + "/" + route, Map.of("idempotency-key", newKey()), all, 3);
    state = new State(state.held, System.nanoTime());
  }

  private String base() {
    return "/v1/projects/" + escape(project);
  }

  private Answer authorized(String method, String route, Map<String, String> headers, Object body, int tries) {
    try {
      return send(method, route, headers, token.apply(false), body, tries);
    } catch (HirzException e) {
      if (e.status() != 401 || !renews) {
        throw e;
      }
      return send(method, route, headers, token.apply(true), body, tries);
    }
  }

  /** Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds. */
  private Answer send(String method, String route, Map<String, String> headers, String bearer, Object body, int tries) {
    HttpRequest.BodyPublisher sent =
        body == null
            ? HttpRequest.BodyPublishers.noBody()
            : HttpRequest.BodyPublishers.ofString(JSON.toJson(body), StandardCharsets.UTF_8);
    HttpRequest.Builder builder =
        HttpRequest.newBuilder(URI.create(url + route)).timeout(timeout).method(method, sent);
    headers.forEach(builder::header);
    HttpRequest request =
        builder
            .header("authorization", "Bearer " + bearer)
            .header("accept", "application/json")
            .header("content-type", "application/json")
            .header("user-agent", "hirz-sdk-java")
            .build();
    try {
      for (int attempt = 1; ; attempt++) {
        HirzException failure;
        double wait = 0.2 * (1 << (attempt - 1)) * ThreadLocalRandom.current().nextDouble(0.5, 1.5);
        try {
          HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
          int status = response.statusCode();
          if (status == 304 || status >= 200 && status < 300) {
            return new Answer(status, response.body());
          }
          failure = failure(status, response.body());
          if (!MAY_PASS.contains(status)) {
            throw failure;
          }
          wait = response.headers().firstValue("retry-after").map(Hirz::seconds).filter(s -> s > 0).orElse(wait);
        } catch (IOException e) {
          failure = HirzException.unreachable();
        }
        if (attempt == tries) {
          throw failure;
        }
        Thread.sleep((long) (Math.min(wait, 5) * 1000));
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new HirzException(0, "interrupted", "The thread was interrupted.");
    }
  }

  private static Double seconds(String text) {
    try {
      return Double.valueOf(text);
    } catch (NumberFormatException e) {
      return 0.0;
    }
  }

  private static HirzException failure(int status, String text) {
    try {
      FailureBody body = JSON.fromJson(text, FailureBody.class);
      if (body != null && body.error != null && body.error.code != null) {
        Failure it = body.error;
        return new HirzException(status, it.code, it.message, it.details, it.requestId);
      }
    } catch (JsonParseException e) {
      // Not from Hirz, but from something in front of it.
    }
    return new HirzException(status, "failed", "The server answered " + status + ".");
  }

  private static String newKey() {
    return UUID.randomUUID().toString();
  }

  private static String escape(String text) {
    return URLEncoder.encode(text, StandardCharsets.UTF_8).replace("+", "%20");
  }

  private static String need(String value, String what, String name) {
    String found = value != null && !value.isEmpty() ? value : System.getenv(name);
    if (found == null || found.isEmpty()) {
      throw new IllegalArgumentException("Hirz needs " + what + ": pass it, or set " + name + ".");
    }
    return found;
  }
}
