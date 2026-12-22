package dev.hirz;

import java.util.Map;

/** What the server refused, or why it could not be reached. */
public final class HirzException extends RuntimeException {
  private static final long serialVersionUID = 1;
  private final int status;
  private final String code;
  private final transient Map<String, Object> details;
  private final String requestId;

  HirzException(int status, String code, String message, Map<String, Object> details, String requestId) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details == null ? Map.of() : details;
    this.requestId = requestId;
  }

  HirzException(int status, String code, String message) {
    this(status, code, message, null, null);
  }

  static HirzException unreachable() {
    return new HirzException(0, "unreachable", "The server cannot be reached.");
  }

  /** 0 when the server could not be reached. */
  public int status() {
    return status;
  }

  /** Never changes its meaning. */
  public String code() {
    return code;
  }

  public Map<String, Object> details() {
    return details;
  }

  /** Give it to whoever runs the server, to find this request in the logs. Null when there was none. */
  public String requestId() {
    return requestId;
  }

  boolean mayPass() {
    return status == 0 || status == 429 || status >= 500;
  }
}
