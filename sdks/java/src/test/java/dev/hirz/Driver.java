package dev.hirz;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;

/** Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line. */
public final class Driver {
  private record Command(
      String do_, String url, String token, String project, String environment, double refreshSeconds, double staleSeconds,
      String name, int times, Map<String, String> values, String message, List<String> names, String method, String path, Object body) {}

  private static Hirz client;
  private static final List<List<String>> changes = new CopyOnWriteArrayList<>();

  private static Duration seconds(double n) {
    return Duration.ofMillis((long) (n * 1000));
  }

  private static Object run(Command it) throws Exception {
    switch (it.do_) {
      case "open" ->
          client =
              Hirz.builder().url(it.url).token(it.token).project(it.project).environment(it.environment)
                  .refresh(seconds(it.refreshSeconds)).stale(seconds(it.staleSeconds)).build();
      case "get" -> {
        return Map.of("value", client.get(it.name));
      }
      case "many" -> {
        var pool = Executors.newFixedThreadPool(it.times);
        var tasks = IntStream.range(0, it.times).mapToObj(i -> pool.submit(() -> client.get(it.name))).toList();
        var values = new CopyOnWriteArrayList<String>();
        for (var task : tasks) {
          values.add(task.get());
        }
        pool.shutdown();
        return Map.of("values", values);
      }
      case "all" -> {
        return Map.of("values", client.all());
      }
      case "set" -> client.set(it.values, it.message);
      case "delete" -> client.delete(it.names, "");
      case "listen" -> client.onChange(changes::add);
      case "changes" -> {
        return Map.of("changes", changes);
      }
      case "show" -> {
        return Map.of("text", client.toString());
      }
      case "call" -> {
        return Map.of("answer", client.call(it.method, it.path, it.body));
      }
      default -> client.close();
    }
    return Map.of();
  }

  public static void main(String[] args) throws Exception {
    Gson json = new GsonBuilder().disableHtmlEscaping().create();
    var out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
    var in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    for (String line; (line = in.readLine()) != null; ) {
      Object answer;
      try {
        answer = run(json.fromJson(line.replaceFirst("\"do\":", "\"do_\":"), Command.class));
      } catch (HirzException e) {
        answer = Map.of("error", Map.of("status", e.status(), "code", e.code(), "message", e.getMessage()));
      } catch (IllegalArgumentException e) {
        answer = Map.of("error", Map.of("status", 0, "code", "wrong_use", "message", e.getMessage()));
      }
      out.println(json.toJson(answer));
    }
  }
}
