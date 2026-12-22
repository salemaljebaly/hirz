# frozen_string_literal: true

# Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line.
require_relative "lib/hirz"

$stdout.sync = true
client = nil
changes = []

$stdin.each_line do |line|
  it = JSON.parse(line)
  answer = begin
    case it["do"]
    when "open"
      client = Hirz.new(url: it["url"], token: it["token"], project: it["project"], environment: it["environment"], refresh_seconds: it["refreshSeconds"], stale_seconds: it["staleSeconds"])
      {}
    when "get" then { value: client.get(it["name"]) }
    when "many" then { values: Array.new(it["times"]) { Thread.new { client.get(it["name"]) } }.map(&:value) }
    when "all" then { values: client.all }
    when "set" then client.set(it["values"], message: it["message"]) || {}
    when "delete" then client.delete(it["names"]) || {}
    when "listen" then client.on_change { |names| changes << names } && {}
    when "changes" then { changes: }
    when "show" then { text: "#{client} #{client.inspect}" }
    when "call" then { answer: client.call(it["method"], it["path"], it["body"]) }
    when "close" then client.close || {}
    end
  rescue Hirz::Error => e
    { error: { status: e.status, code: e.code, message: e.message } }
  rescue ArgumentError => e
    { error: { status: 0, code: "wrong_use", message: e.message } }
  end
  puts JSON.generate(answer)
end
