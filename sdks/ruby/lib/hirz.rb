# frozen_string_literal: true

require "json"
require "net/http"
require "securerandom"
require "set"
require "uri"

# Secrets of one Hirz environment, kept in memory and read again when they get old.
# Safe to share between threads. While the server is down the last values are used.
class Hirz
  VERSION = "0.0.0"
  LOCAL = ["localhost", "127.0.0.1", "[::1]"].freeze
  LOST = [SystemCallError, SocketError, IOError, Timeout::Error, OpenSSL::SSL::SSLError, Net::ProtocolError, Net::HTTPBadResponse].freeze
  private_constant :LOCAL, :LOST

  # +status+ is 0 when the server could not be reached. +code+ never changes its meaning.
  class Error < StandardError
    attr_reader :status, :code, :details, :request_id

    def initialize(status, code, message, details = {}, request_id = nil)
      super(message)
      @status, @code, @details, @request_id = status, code, details || {}, request_id
    end

    def may_pass? = status.zero? || status == 429 || status >= 500
  end

  Held = Struct.new(:values, :hidden, :etag, :read_at)
  private_constant :Held

  # +token+ is a text, or something that answers to +call(fresh)+; fresh is true when the last one was refused.
  def initialize(url: nil, token: nil, project: nil, environment: nil, path: nil, refresh_seconds: 60, stale_seconds: 86_400, timeout_seconds: 10)
    address = URI(need(url, "the address of the server", "HIRZ_URL"))
    raise ArgumentError, "The address of the server has to start with https://." unless address.is_a?(URI::HTTP) && address.host
    unless address.scheme == "https" || LOCAL.include?(address.host) || ENV["HIRZ_ALLOW_HTTP"] == "1"
      raise ArgumentError, "#{address.host} is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust."
    end
    @address = address
    @token = token.respond_to?(:call) ? token : need(token, "a token", "HIRZ_TOKEN")
    @project = need(project, "a project", "HIRZ_PROJECT")
    @environment = need(environment, "an environment", "HIRZ_ENVIRONMENT")
    @path = path || ENV["HIRZ_PATH"] || "/"
    @refresh, @stale, @timeout = refresh_seconds, stale_seconds, timeout_seconds
    @lock = Mutex.new
    @next = 0
    @listeners = []
  end

  def get(name)
    held = fresh
    name = name.to_s
    held.values.fetch(name) do
      raise Error.new(403, "not_allowed", "You may see that #{name} exists, but not its value.") if held.hidden.include?(name)
      raise Error.new(404, "not_found", "There is no secret #{name} in #{@environment} #{@path}.")
    end
  end
  alias [] get

  def all = fresh.values.dup

  # Writes in one commit. The new values are read back on the next use.
  def set(values, message: "")
    write("secrets", { secrets: values.map { |name, value| { name:, value: } }, message: })
  end

  def delete(*names, message: "") = write("secrets/delete", { names: names.flatten, message: })

  # Calls you with the changed names, never the values. Returns something to +call+ that stops it.
  def on_change(&listener)
    @listeners |= [listener]
    @watcher ||= Thread.new do
      loop do
        begin
          fresh
        rescue StandardError
          nil # the next look may work, and whoever asks for a value sees the problem
        end
        sleep [@refresh, 0.25].max
      end
    end
    lambda do
      @listeners -= [listener]
      stop if @listeners.empty?
    end
  end

  # Any other route of the API, like +call("GET", "/v1/projects")+.
  def call(method, path, body = nil)
    headers = method == "GET" ? {} : { "idempotency-key" => SecureRandom.uuid }
    authorized(method, path, headers, body, 3).last
  end

  # Forgets the values and stops looking for changes.
  def close
    @listeners = []
    stop
    @held = nil
  end

  def to_s = "Hirz(#{origin}, #{@project}, #{@environment}, #{@path})"
  alias inspect to_s
  def marshal_dump = raise(TypeError, "A Hirz client holds secrets and is not written to disk.")

  private

  def need(value, what, name)
    value = ENV[name] if value.nil? || value.empty?
    raise ArgumentError, "Hirz needs #{what}: pass it, or set #{name}." if value.nil? || value.empty?
    value
  end

  def origin = "#{@address.scheme}://#{@address.host}:#{@address.port}"
  def now = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  def base = "/v1/projects/#{URI.encode_uri_component(@project)}"

  def stop
    watcher, @watcher = @watcher, nil
    watcher&.kill unless watcher == Thread.current
  end

  def fresh
    held = @held
    return held if held && now < @next
    changed = []
    # Many callers at once cause one request: the others wait here and find it done.
    held = @lock.synchronize do
      next @held if @held && now < @next
      it, changed = read
      it
    end
    @listeners.each { |listener| listener.call(changed) } if changed.any?
    held
  end

  def read
    old = @held
    query = URI.encode_www_form(environment: @environment, path: @path, reveal: true, resolve: true, personal: true)
    headers = old ? { "if-none-match" => "\"#{old.etag}\"" } : {}
    begin
      # With old values at hand there is no reason to keep the caller waiting.
      status, answer = authorized("GET", "#{base}/secrets?#{query}", headers, nil, old ? 1 : 3)
    rescue Error => e
      @held = nil unless e.may_pass?
      raise if old.nil? || !e.may_pass? || now - old.read_at > @stale
      @next = now + [@refresh, 5].min
      return [old, []]
    end
    @next = now + @refresh
    if old && status == 304
      old.read_at = now
      return [old, []]
    end
    hidden, shown = answer["items"].partition { |item| item["value"].nil? }
    values = shown.to_h { |item| [item["name"], item["value"]] }
    @held = Held.new(values, hidden.to_set { |item| item["name"] }, answer["etag"], now)
    changed = old ? (old.values.keys | values.keys).reject { |name| old.values[name] == values[name] }.sort : []
    [@held, changed]
  end

  # The same key on every try: a write that arrived twice happens once.
  def write(route, body)
    authorized("POST", "#{base}/#{route}", { "idempotency-key" => SecureRandom.uuid }, { environment: @environment, path: @path, **body }, 3)
    @next = 0
    nil
  end

  def authorized(method, path, headers, body, tries)
    fresh = false
    begin
      token = @token.respond_to?(:call) ? @token.call(fresh) : @token
      send_request(method, path, { **headers, "authorization" => "Bearer #{token}" }, body, tries)
    rescue Error => e
      raise if e.status != 401 || fresh || !@token.respond_to?(:call)
      fresh = true
      retry
    end
  end

  # Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds.
  def send_request(method, path, headers, body, tries)
    (1..tries).each do |attempt|
      asked = 0
      begin
        response = once(method, path, headers, body)
        status = response.code.to_i
        return [status, nil] if status == 304
        return [status, JSON.parse(response.body)] if status.between?(200, 299)
        problem = failure(status, response.body)
        raise problem unless [429, 502, 503, 504].include?(status)
        asked = response["retry-after"].to_f
      rescue *LOST, JSON::ParserError
        problem = Error.new(0, "unreachable", "The server cannot be reached.")
      end
      raise problem if attempt == tries
      sleep(asked.positive? ? [asked, 5].min : 0.2 * 2**(attempt - 1) * (0.5 + rand))
    end
  end

  def once(method, path, headers, body)
    request = Net::HTTPGenericRequest.new(method, !body.nil?, true, path, {
      **headers, "accept" => "application/json", "user-agent" => "hirz-sdk-ruby", "content-type" => "application/json"
    })
    request.body = JSON.generate(body) if body
    Net::HTTP.start(@address.host, @address.port, use_ssl: @address.scheme == "https",
                    open_timeout: @timeout, read_timeout: @timeout, write_timeout: @timeout, max_retries: 0) { |http| http.request(request) }
  end

  def failure(status, text)
    error = JSON.parse(text).fetch("error")
    Error.new(status, error.fetch("code"), error.fetch("message"), error["details"], error["requestId"])
  rescue JSON::ParserError, KeyError, TypeError, NoMethodError
    Error.new(status, "failed", "The server answered #{status}.")
  end
end
