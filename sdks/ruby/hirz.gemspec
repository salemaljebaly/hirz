# frozen_string_literal: true

require_relative "lib/hirz"

Gem::Specification.new do |spec|
  spec.name = "hirz"
  spec.version = Hirz::VERSION
  spec.summary = "Secrets of a Hirz environment in Ruby"
  spec.authors = ["The Hirz authors"]
  spec.license = "Apache-2.0"
  spec.required_ruby_version = ">= 3.2"
  spec.files = ["lib/hirz.rb"]
end
